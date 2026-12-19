import { execFile } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

function clean(value: string) {
	return value.replace(/[\r\n\t]/g, " ").replace(/ +/g, " ").trim();
}

function ansi(code: number, value: string) {
	return `\x1b[${code}m${value}\x1b[0m`;
}

function gitAsync(cwd: string, args: string[]): Promise<string | null> {
	return new Promise(resolve => {
		execFile(
			"git",
			["-C", cwd, "--no-optional-locks", ...args],
			{ encoding: "utf8", timeout: 1000, maxBuffer: 4 * 1024 * 1024 },
			(err, stdout) => {
				if (err) resolve(null);
				else resolve(stdout.trim());
			},
		);
	});
}

function formatTokens(value: number) {
	if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
	if (value >= 1_000) return `${Math.round(value / 1_000)}k`;
	return String(Math.round(value));
}

function formatRepoPromptline(cwd: string, root: string | null, status: string | null) {
	const fallbackName = cwd.split("/").pop() || cwd;
	const name = root ? root.split("/").pop() || fallbackName : fallbackName;
	if (!root || status == null) return ansi(94, `\x1b[1m${name}\x1b[22m`);

	let branch = "";
	let oid = "";
	let staged = 0;
	let modified = 0;
	let untracked = 0;
	let deleted = 0;
	let conflicted = 0;
	let ahead = 0;
	let behind = 0;
	for (const line of status.split("\n")) {
		if (line.startsWith("# branch.head ")) {
			branch = line.slice("# branch.head ".length).trim();
		} else if (line.startsWith("# branch.oid ")) {
			oid = line.slice("# branch.oid ".length).trim();
		} else if (line.startsWith("# branch.ab ")) {
			const [, a, b] = line.match(/^# branch\.ab \+?(\d+) -?(\d+)/) || [];
			ahead = Number(a || 0);
			behind = Number(b || 0);
		} else if (line.startsWith("1 ")) {
			const xy = line.slice(2, 4);
			if (xy[0] !== ".") staged++;
			if (xy[1] === "M") modified++;
			if (xy[1] === "D") deleted++;
		} else if (line.startsWith("2 ")) {
			staged++;
		} else if (line.startsWith("u ")) {
			conflicted++;
		} else if (line.startsWith("? ")) {
			untracked++;
		}
	}
	if (branch === "(detached)") {
		branch = oid && oid !== "(initial)" ? oid.slice(0, 7) : "";
	}
	const changes = [
		ahead && ansi(34, `⇡${ahead}`),
		behind && ansi(31, `⇣${behind}`),
		staged && ansi(96, `+${staged}`),
		modified && ansi(33, `~${modified}`),
		untracked && ansi(93, `?${untracked}`),
		deleted && ansi(31, `-${deleted}`),
		conflicted && ansi(95, `≠${conflicted}`),
	].filter(Boolean).join(" ");
	return [
		ansi(94, `\x1b[1m${name}\x1b[22m`),
		branch && ansi(92, ""),
		branch && ansi(34, branch),
		changes,
	].filter(Boolean).join(" ");
}

function formatReset(value: string | undefined) {
	if (!value) return "";
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return "";
	return `↻${date.toLocaleDateString(undefined, { weekday: "short" })} ${date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
}

function rateLimits(headers: Record<string, string>) {
	const normalized = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
	const windows = [
		["5h", "anthropic-ratelimit-unified-5h-utilization", "anthropic-ratelimit-unified-5h-reset"],
		["7d", "anthropic-ratelimit-unified-7d-utilization", "anthropic-ratelimit-unified-7d-reset"],
	] as const;
	const known = windows.map(([label, usageKey, resetKey]) => {
		const raw = normalized[usageKey];
		if (raw == null || !Number.isFinite(Number(raw))) return "";
		const percent = Number(raw) <= 1 ? Number(raw) * 100 : Number(raw);
		return `${label} ${Math.round(percent)}% ${formatReset(normalized[resetKey])}`.trim();
	}).filter(Boolean);
	if (known.length) return known.join(" · ");

	const codex = [
		["5h", "x-codex-primary-used-percent", "x-codex-primary-reset-at"],
		["7d", "x-codex-secondary-used-percent", "x-codex-secondary-reset-at"],
	] as const;
	const codexWindows = codex.map(([label, usageKey, resetKey]) => {
		const raw = normalized[usageKey];
		if (raw == null || !Number.isFinite(Number(raw))) return "";
		return `${label} ${Math.round(Number(raw))}% ${formatReset(normalized[resetKey])}`.trim();
	}).filter(Boolean);
	if (codexWindows.length) return codexWindows.join(" · ");

	const limit = Number(normalized["x-ratelimit-limit-requests"]);
	const remaining = Number(normalized["x-ratelimit-remaining-requests"]);
	if (Number.isFinite(limit) && limit > 0 && Number.isFinite(remaining)) {
		return `rate ${Math.round((1 - remaining / limit) * 100)}%`;
	}
	return "";
}

const GIT_REFRESH_MS = 3000;

export default function statusline(pi: ExtensionAPI) {
	let limits = "";
	let requestRender: (() => void) | undefined;
	let triggerGitRefresh: ((force?: boolean) => void) | undefined;

	pi.on("after_provider_response", event => {
		limits = rateLimits(event.headers);
		requestRender?.();
	});

	pi.on("turn_end", () => {
		triggerGitRefresh?.(true);
	});

	pi.on("session_start", (_, ctx) => {
		if (ctx.mode !== "tui" || !ctx.hasUI) return;
		ctx.ui.setFooter((tui, theme, footerData) => {
			requestRender = () => tui.requestRender();

			let disposed = false;
			let inFlight = false;
			let lastRefreshAt = 0;
			let rootCwd = "";
			let cachedRoot: string | null = null;
			let cachedLeft = formatRepoPromptline(ctx.cwd, null, null);

			const refreshGit = (force = false) => {
				if (disposed || inFlight) return;
				const cwd = ctx.cwd;
				const now = Date.now();
				if (!force && cwd === rootCwd && now - lastRefreshAt < GIT_REFRESH_MS) return;

				inFlight = true;
				void (async () => {
					try {
						if (cwd !== rootCwd) {
							cachedRoot = await gitAsync(cwd, ["rev-parse", "--show-toplevel"]);
							rootCwd = cwd;
						}
						const status = cachedRoot
							? await gitAsync(cwd, ["status", "--porcelain=2", "--branch"])
							: null;
						const nextLeft = formatRepoPromptline(cwd, cachedRoot, status);
						if (!disposed && nextLeft !== cachedLeft) {
							cachedLeft = nextLeft;
							tui.requestRender();
						}
					} finally {
						inFlight = false;
						lastRefreshAt = Date.now();
					}
				})();
			};

			triggerGitRefresh = refreshGit;
			refreshGit(true);
			const unsubscribe = footerData.onBranchChange(() => {
				refreshGit(true);
				tui.requestRender();
			});
			return {
				dispose() {
					disposed = true;
					unsubscribe();
					requestRender = undefined;
					triggerGitRefresh = undefined;
				},
				invalidate() {},
				render(width: number) {
					refreshGit(false);
					const usage = ctx.getContextUsage();
					const model = ctx.model?.name || ctx.model?.id || "no-model";
					const effort = ctx.thinkingLevel || "off";
					const effortLabel = effort[0].toUpperCase() + effort.slice(1);
					const left = cachedLeft;
					const modeValue = [...footerData.getExtensionStatuses().entries()]
						.find(([key]) => key === "workflow-mode")?.[1] ?? "AUTO";
					const modeText = modeValue.replace(/\x1b\[[0-9;]*m/g, "").trim().toLowerCase();
					const modeLabel = modeText[0].toUpperCase() + modeText.slice(1);
					const modeColor = modeText.startsWith("plan") ? 93 : modeText === "manual" ? 95 : 92;
					const title = ctx.sessionManager.getSessionName() || "";
					const right = theme.fg("dim", `${model} · ${effortLabel}`);
					const firstPad = " ".repeat(Math.max(1, width - visibleWidth(left) - visibleWidth(right)));

					let context = "ctx ?";
					if (usage) {
						const depth = usage.tokens == null ? "?" : formatTokens(usage.tokens);
						context = `ctx ${depth}/${formatTokens(usage.contextWindow)}`;
					}
					const exposedLimits = [...footerData.getExtensionStatuses().values()]
						.map(clean)
						.filter(value => /(?:5h|7d|five.?hour|week|weekly)/i.test(value))
						.join(" · ");
					const mode = ansi(modeColor, modeLabel);
					const secondLeft = title
						? `${mode} ${theme.fg("dim", "·")} ${theme.fg("dim", title)}`
						: mode;
					const rightDetails = [context, limits || exposedLimits].filter(Boolean).join(" · ");
					const secondRight = theme.fg("dim", rightDetails);
					const secondPad = " ".repeat(Math.max(1, width - visibleWidth(secondLeft) - visibleWidth(secondRight)));
					return [
						truncateToWidth(left + firstPad + right, width),
						truncateToWidth(secondLeft + secondPad + secondRight, width),
					];
				},
			};
		});
	});
}
