import { execFileSync } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

function clean(value: string) {
	return value.replace(/[\r\n\t]/g, " ").replace(/ +/g, " ").trim();
}

function ansi(code: number, value: string) {
	return `\x1b[${code}m${value}\x1b[0m`;
}

function git(cwd: string, args: string[]) {
	try {
		return execFileSync("git", ["-C", cwd, "--no-optional-locks", ...args], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
			timeout: 100,
		}).trim();
	} catch {
		return "";
	}
}

function formatTokens(value: number) {
	if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
	if (value >= 1_000) return `${Math.round(value / 1_000)}k`;
	return String(Math.round(value));
}

function repoPromptline(cwd: string) {
	const root = git(cwd, ["rev-parse", "--show-toplevel"]);
	const name = root ? root.split("/").pop() || cwd.split("/").pop() || cwd : cwd.split("/").pop() || cwd;
	const branch = git(cwd, ["branch", "--show-current"]) || git(cwd, ["rev-parse", "--short", "HEAD"]);
	if (!root) return ansi(94, `\x1b[1m${name}\x1b[22m`);

	const status = git(cwd, ["status", "--porcelain=2", "--branch"]);
	let staged = 0;
	let modified = 0;
	let untracked = 0;
	let deleted = 0;
	let conflicted = 0;
	let ahead = 0;
	let behind = 0;
	for (const line of status.split("\n")) {
		if (line.startsWith("# branch.ab ")) {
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
		ansi(92, ""),
		ansi(34, branch),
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

export default function statusline(pi: ExtensionAPI) {
	let limits = "";
	let requestRender: (() => void) | undefined;
	pi.on("after_provider_response", event => {
		limits = rateLimits(event.headers);
		requestRender?.();
	});

	pi.on("session_start", (_, ctx) => {
		if (ctx.mode !== "tui" || !ctx.hasUI) return;
		ctx.ui.setFooter((tui, theme, footerData) => {
			requestRender = () => tui.requestRender();
			const unsubscribe = footerData.onBranchChange(() => tui.requestRender());
			return {
				dispose() {
					unsubscribe();
					requestRender = undefined;
				},
				invalidate() {},
				render(width: number) {
					const usage = ctx.getContextUsage();
					const model = ctx.model?.name || ctx.model?.id || "no-model";
					const effort = ctx.thinkingLevel || "off";
					const effortLabel = effort[0].toUpperCase() + effort.slice(1);
					const left = repoPromptline(ctx.cwd);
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
