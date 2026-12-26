import { execFile } from "node:child_process";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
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

const USAGE_TTL = 5 * 60_000;
const run = promisify(execFile);

async function codexUsage() {
	const dir = join(homedir(), "Library", "Caches", "pi-statusline");
	const cache = join(dir, "codex.txt");
	const lock = cache + ".lock";
	await mkdir(dir, { recursive: true, mode: 0o700 });

	// Only one Pi session fetches usage. Recover if it exited mid-fetch.
	const readFresh = async () => {
		const info = await stat(cache).catch(() => null);
		if (!info || Date.now() - info.mtimeMs >= USAGE_TTL) return;
		const value = await readFile(cache, "utf8");
		if (/^(?:(?:5h|7d) \d+%(?: · )?){0,2}$/.test(value)) return value;
	};
	const cached = await readFresh();
	if (cached !== undefined) return cached;
	const pending = await stat(lock).catch(() => null);
	if (pending && Date.now() - pending.mtimeMs > 30_000) await unlink(lock);
	await writeFile(lock, "", { flag: "wx", mode: 0o600 });
	try {
		const latest = await readFresh();
		if (latest !== undefined) {
			await unlink(lock);
			return latest;
		}
		let limits = "";
		try {
			const { stdout } = await run("codexbar", [
				"usage", "--provider", "codex", "--source", "oauth", "--json-only", "--json", "--no-credits",
			], { timeout: 10_000 });
			const usage = JSON.parse(stdout)[0]?.usage;
			limits = [usage?.primary, usage?.secondary].map(window => {
				if (!Number.isFinite(window?.usedPercent)) return "";
				const label = window.windowMinutes === 300 ? "5h" : window.windowMinutes === 10080 ? "7d" : "";
				return label && `${label} ${Math.round(window.usedPercent)}%`;
			}).filter(Boolean).join(" · ");
		} catch {
			// Cache failures too so a missing CLI or expired login doesn't cause a retry storm.
		}
		await writeFile(lock, limits);
		await rename(lock, cache);
		return limits;
	} catch (error) {
		await unlink(lock).catch(() => {});
		throw error;
	}
}

export default function statusline(pi: ExtensionAPI) {
	let limits = "";
	let requestRender: (() => void) | undefined;
	let triggerGitRefresh: (() => void) | undefined;
	let refreshUsage: (() => void) | undefined;

	pi.on("after_provider_response", event => {
		const next = rateLimits(event.headers);
		if (next !== limits) {
			limits = next;
			requestRender?.();
		}
	});

	pi.on("model_select", () => {
		limits = "";
		refreshUsage?.();
	});
	pi.on("agent_start", () => {
		triggerGitRefresh?.();
		refreshUsage?.();
	});
	pi.on("turn_end", () => refreshUsage?.());
	pi.on("agent_settled", () => triggerGitRefresh?.());

	pi.on("session_start", (_, ctx) => {
		limits = "";
		if (ctx.mode !== "tui" || !ctx.hasUI) return;
		ctx.ui.setFooter((tui, theme, footerData) => {
			requestRender = () => tui.requestRender();

			let disposed = false;
			let codexLimits = "";
			let nextCheck = 0;
			refreshUsage = () => {
				if (process.platform !== "darwin" || ctx.model?.provider !== "openai-codex" || Date.now() < nextCheck) return;
				nextCheck = Infinity;
				void codexUsage().then(value => {
					nextCheck = Date.now() + 30_000;
					if (!disposed && value !== codexLimits) {
						codexLimits = value;
						tui.requestRender();
					}
				}).catch(() => { nextCheck = Date.now() + 5000; });
			};
			refreshUsage();

			let inFlight = false;
			let pending = false;
			let rootCwd = "";
			let cachedRoot: string | null = null;
			let cachedLeft = formatRepoPromptline(ctx.cwd, null, null);

			const refreshGit = async () => {
				if (disposed) return;
				if (inFlight) {
					pending = true;
					return;
				}
				inFlight = true;
				do {
					pending = false;
					const cwd = ctx.cwd;
					if (cwd !== rootCwd || !cachedRoot) {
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
				} while (pending && !disposed);
				inFlight = false;
			};

			triggerGitRefresh = () => void refreshGit();
			triggerGitRefresh();
			const unsubscribe = footerData.onBranchChange(triggerGitRefresh);
			let lastLeaf: string | null | undefined;
			let lastModel: typeof ctx.model;
			let usage: ReturnType<typeof ctx.getContextUsage>;
			let title = "";
			return {
				dispose() {
					disposed = true;
					unsubscribe();
					requestRender = undefined;
					triggerGitRefresh = undefined;
					refreshUsage = undefined;
				},
				invalidate() {},
				render(width: number) {
					const leaf = ctx.sessionManager.getLeafId();
					if (leaf !== lastLeaf || lastModel !== ctx.model) {
						lastLeaf = leaf;
						lastModel = ctx.model;
						usage = ctx.getContextUsage();
						title = ctx.sessionManager.getSessionName() || "";
					}
					const model = ctx.model?.name || ctx.model?.id || "no-model";
					const effort = ctx.thinkingLevel || "off";
					const effortLabel = effort[0].toUpperCase() + effort.slice(1);
					const left = cachedLeft;
					const modeValue = footerData.getExtensionStatuses().get("workflow-mode") ?? "AUTO";
					const modeText = modeValue.replace(/\x1b\[[0-9;]*m/g, "").trim().toLowerCase();
					const modeLabel = modeText[0].toUpperCase() + modeText.slice(1);
					const modeColor = modeText.startsWith("plan") ? 93 : modeText === "manual" ? 95 : 92;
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
					const bar = ctx.model?.provider === "openai-codex" ? codexLimits : "";
					const rightDetails = [context, bar || limits || exposedLimits].filter(Boolean).join(" · ");
					const secondRight = theme.fg("dim", rightDetails);
					const available = width - visibleWidth(secondRight) - 1;
					const label = available >= visibleWidth(mode) ? truncateToWidth(secondLeft, available) : mode;
					const secondPad = " ".repeat(Math.max(1, width - visibleWidth(label) - visibleWidth(secondRight)));
					return [
						truncateToWidth(left + firstPad + right, width),
						truncateToWidth(label + secondPad + secondRight, width),
					];
				},
			};
		});
	});
}
