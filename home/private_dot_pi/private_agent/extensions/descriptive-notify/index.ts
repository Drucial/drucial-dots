import type {
	ExtensionAPI,
	ExtensionContext,
	ExtensionUIDialogOptions,
} from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { appendFileSync } from "node:fs";

const ESC = "\x1b";
const BEL = "\x07";
const MAX_PREVIEW_GRAPHEMES = 200;

function writeToTerminal(data: string): void {
	try {
		appendFileSync("/dev/tty", data);
	} catch {
		process.stdout.write(data);
	}
}

function osc9(message: string): string {
	const sequence = `${ESC}]9;${message}${BEL}`;
	if (!process.env.TMUX) return sequence;
	return `${ESC}Ptmux;${sequence.replaceAll(ESC, ESC + ESC)}${ESC}\\`;
}

function normalize(text: string): string {
	return text
		.replace(/[\x00-\x1f\x7f-\x9f]/g, " ")
		.split(/\s+/)
		.filter(Boolean)
		.join(" ");
}

function graphemes(text: string): string[] {
	if (typeof Intl.Segmenter === "function") {
		return Array.from(
			new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text),
			(part) => part.segment,
		);
	}
	return Array.from(text);
}

function truncate(text: string, limit = MAX_PREVIEW_GRAPHEMES): string {
	const parts = graphemes(normalize(text));
	if (parts.length <= limit) return parts.join("");
	return `${parts.slice(0, Math.max(0, limit - 1)).join("")}…`;
}

function assistantText(message: AssistantMessage | undefined): string {
	if (!message) return "";
	return message.content
		.filter((block) => block.type === "text")
		.map((block) => block.text)
		.join("\n");
}

function completionMessage(response: string): string {
	return truncate(response) || "Ready for your response";
}

type PendingTool = {
	name: string;
	input: Record<string, unknown>;
};

function permissionSource(tool: PendingTool | undefined, title: string, detail: string): string {
	const text = `${title} ${detail}`.toLowerCase();
	const toolName = tool?.name.toLowerCase() ?? "";
	const nestedTool = typeof tool?.input.tool === "string" ? tool.input.tool.toLowerCase() : "";
	const server = typeof tool?.input.server === "string" ? tool.input.server.toLowerCase() : "";
	const code = typeof tool?.input.code === "string" ? tool.input.code.toLowerCase() : "";

	if (
		text.includes("linear") ||
		server.includes("linear") ||
		nestedTool.includes("linear") ||
		/issue|project|team|cycle|milestone|initiative|roadmap/.test(nestedTool) ||
		code.includes("tools.linear")
	) {
		return "Linear";
	}
	if (toolName === "bash" || /\b(?:bash|shell|command)\b/.test(text)) return "bash";
	if (toolName === "edit" || toolName === "write" || /\b(?:edit|write|patch|file|worktree)\b/.test(text)) {
		return "code";
	}
	if (toolName === "mcp" || toolName === "mcpscript" || text.includes("mcp")) return "MCP";
	if (toolName === "subagent" || text.includes("subagent")) return "subagent";
	if (toolName === "web_search" || toolName === "fetch_content" || text.includes("web")) return "web";
	if (toolName) return toolName.replaceAll("_", " ");
	if (/trust (?:this )?project/.test(text)) return "project trust";
	return "operation";
}

function permissionMessage(tool: PendingTool | undefined, title: string, detail: string): string {
	return truncate(`Pi requested ${permissionSource(tool, title, detail)} permission`);
}

function responseMessage(title: string): string {
	return truncate(title) || "Pi requested a response";
}

export default function descriptiveNotify(pi: ExtensionAPI): void {
	let finalResponse = "";
	let finalStopReason: AssistantMessage["stopReason"] | undefined;
	let agentEnded = false;
	let pendingTool: PendingTool | undefined;
	let uiRestores: Array<() => void> = [];
	const testTimers = new Set<ReturnType<typeof setTimeout>>();

	const notify = (message: string): void => {
		// Ghostty decides whether a notification should be shown while focused.
		writeToTerminal(osc9(truncate(message)));
	};

	const wrapDialogs = (ctx: ExtensionContext): void => {
		const ui = ctx.ui;
		const originalConfirm = ui.confirm;
		const originalSelect = ui.select;
		const originalInput = ui.input;
		const originalEditor = ui.editor;

		ui.confirm = (
			title: string,
			message: string,
			opts?: ExtensionUIDialogOptions,
		): Promise<boolean> => {
			notify(permissionMessage(pendingTool, title, message));
			return originalConfirm(title, message, opts);
		};
		ui.select = (
			title: string,
			options: string[],
			opts?: ExtensionUIDialogOptions,
		): Promise<string | undefined> => {
			notify(responseMessage(title));
			return originalSelect(title, options, opts);
		};
		ui.input = (
			title: string,
			placeholder?: string,
			opts?: ExtensionUIDialogOptions,
		): Promise<string | undefined> => {
			notify(responseMessage(title));
			return originalInput(title, placeholder, opts);
		};
		ui.editor = (title: string, prefill?: string): Promise<string | undefined> => {
			notify(responseMessage(title));
			return originalEditor(title, prefill);
		};

		uiRestores = [
			() => {
				ui.confirm = originalConfirm;
				ui.select = originalSelect;
				ui.input = originalInput;
				ui.editor = originalEditor;
			},
		];
	};

	const disable = (): void => {
		for (const timer of testTimers) clearTimeout(timer);
		testTimers.clear();
		for (const restore of uiRestores.splice(0)) restore();
	};

	pi.on("project_trust", () => {
		notify("Pi requested project trust permission");
		return { trusted: "undecided" };
	});

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode === "tui") wrapDialogs(ctx);
	});

	pi.on("session_shutdown", disable);

	pi.on("agent_start", () => {
		finalResponse = "";
		finalStopReason = undefined;
		agentEnded = false;
	});

	pi.on("tool_call", (event) => {
		pendingTool = { name: event.toolName, input: event.input };
	});

	pi.on("tool_execution_end", (event) => {
		if (pendingTool?.name === event.toolName) pendingTool = undefined;
	});

	pi.on("agent_end", (event) => {
		agentEnded = true;
		const lastAssistant = [...event.messages]
			.reverse()
			.find((message): message is AssistantMessage => message.role === "assistant");
		finalResponse = assistantText(lastAssistant);
		finalStopReason = lastAssistant?.stopReason;
	});

	pi.on("agent_settled", (_event, ctx) => {
		if (ctx.mode !== "tui" || !agentEnded || finalStopReason === "aborted") return;

		if (finalStopReason === "error" && !normalize(finalResponse)) {
			notify("Agent stopped with an error");
			return;
		}
		notify(completionMessage(finalResponse));
	});

	pi.registerCommand("notify-test", {
		description: "Send a delayed OSC 9 notification so you can switch away. Usage: /notify-test [seconds]",
		handler: async (args, ctx) => {
			const rawDelay = args.trim();
			const delaySeconds = rawDelay === "" ? 3 : Number(rawDelay);
			if (!Number.isFinite(delaySeconds) || delaySeconds < 0 || delaySeconds > 60) {
				ctx.ui.notify("Delay must be between 0 and 60 seconds.", "error");
				return;
			}

			const timer = setTimeout(() => {
				testTimers.delete(timer);
				writeToTerminal(osc9("Notifications are working"));
			}, delaySeconds * 1000);
			testTimers.add(timer);
			ctx.ui.notify(
				`Test notification scheduled in ${delaySeconds}s. Switch away from Ghostty now.`,
				"info",
			);
		},
	});

	pi.registerCommand("notify-question-test", {
		description: "Open a delayed response prompt. Usage: /notify-question-test [seconds]",
		handler: async (args, ctx) => {
			const rawDelay = args.trim();
			const delaySeconds = rawDelay === "" ? 3 : Number(rawDelay);
			if (!Number.isFinite(delaySeconds) || delaySeconds < 0 || delaySeconds > 60) {
				ctx.ui.notify("Delay must be between 0 and 60 seconds.", "error");
				return;
			}

			ctx.ui.notify(
				`Test question opens in ${delaySeconds}s. Switch away from Ghostty now.`,
				"info",
			);
			await new Promise<void>((resolve) => {
				const timer = setTimeout(() => {
					testTimers.delete(timer);
					resolve();
				}, delaySeconds * 1000);
				testTimers.add(timer);
			});

			const answer = await ctx.ui.input(
				"Test question: What should Pi work on next?",
				"Type any answer",
			);
			ctx.ui.notify(answer ? `Received: ${answer}` : "Test question dismissed.", "info");
		},
	});

	pi.registerCommand("notify-status", {
		description: "Show the descriptive notification protocol and focus owner.",
		handler: async (_args, ctx) => {
			ctx.ui.notify("OSC 9 · focus managed by Ghostty", "info");
		},
	});
}
