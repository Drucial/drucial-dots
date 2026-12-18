import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
	classifyToolCall,
	describeToolCall,
	parseWorkflowMode,
	type ToolRisk,
	type WorkflowMode,
} from "./utils.ts";

interface PlanArtifact {
	path: string;
	revision: number;
	awaitingApproval: boolean;
}

interface WorkflowState {
	mode: WorkflowMode;
	plan?: PlanArtifact;
	toolsBeforePlan?: string[];
}

interface CleanHandoff {
	path: string;
	markdown: string;
	plan: PlanArtifact;
	parentSession?: string;
}

const STATE_ENTRY_TYPE = "workflow-access-mode";
const SUBMIT_PLAN_TOOL = "submit_plan";
const MODE_ORDER: WorkflowMode[] = ["manual", "plan", "auto"];
const PLAN_DISABLED_TOOLS = new Set(["edit", "write"]);
const PLAN_SUBAGENTS = new Set(["gpt-pro", "oracle", "researcher", "reviewer", "scout"]);

const PLAN_INSTRUCTIONS = `# PLAN mode

You are in an enforced read-only planning mode. Investigate and design; do not implement.

## Safety boundary
- Do not edit source files, write configuration, install packages, commit, push, or invoke mutating tools.
- The extension blocks mutations even if a tool remains visible.
- The only permitted write is the final plan through submit_plan. The extension chooses and writes its path.
- You may use read-only shell commands, searches, web research, and read-only advisory subagents.
- Use only scout, researcher, reviewer, oracle, or gpt-pro subagents. Do not use worker, developer, coder, implementer, or delegate agents.

## Workflow
1. Understand the request and inspect the relevant repository instructions, code, tests, and existing patterns.
2. Research the implementation path. Trace existing symbols and reuse established utilities instead of inventing parallel machinery.
3. Design the change. For nontrivial work, ask at least one read-only reviewer or oracle to challenge the proposed approach.
4. Review the design against the user's request. Ask only material clarification questions. If an answer is needed, ask it in prose and end the turn without submitting a plan.
5. When the plan is ready, call submit_plan as the final and only tool call. Pass the complete Markdown document without an outer code fence. Do not ask for approval in prose; the tool owns presentation and approval.

## Final plan
- Begin with \`# Plan\`.
- Include a short \`## Context\` explaining the problem and intended outcome.
- Give one recommended implementation, with concrete file paths, symbols, data flow, and existing helpers to reuse.
- Include verification and material risks or edge cases.
- Keep it detailed enough to execute and concise enough to scan.
- Do not include discarded alternatives unless the user asked for them.`;

function unique(values: string[]): string[] {
	return [...new Set(values)];
}

function isPlanSubagentCall(input: Record<string, unknown>): boolean {
	if (typeof input.workflowScript === "string") return false;
	if (typeof input.action === "string") return /^(list|status)$/.test(input.action);
	if (input.worktree === true || input.isolation === "worktree") return false;
	if (typeof input.gate === "string" || typeof input.output === "string") return false;
	if (input.share === true || input.mission !== undefined || input.missionUpdate !== undefined) return false;
	return typeof input.agent === "string" && PLAN_SUBAGENTS.has(input.agent);
}

function fencedPlan(path: string, markdown: string): string {
	const separator = markdown.endsWith("\n") ? "" : "\n";
	return `Plan written to ${path}\n\n\`\`\`md\n${markdown}${separator}\`\`\``;
}

function restoredState(ctx: ExtensionContext): WorkflowState {
	const branch = ctx.sessionManager.getBranch();
	for (let index = branch.length - 1; index >= 0; index -= 1) {
		const entry = branch[index];
		if (entry.type !== "custom" || entry.customType !== STATE_ENTRY_TYPE) continue;
		const data = entry.data as Partial<WorkflowState> | undefined;
		const mode = data?.mode === "auto" || data?.mode === "plan" ? data.mode : "manual";
		const plan = data?.plan && typeof data.plan.path === "string"
			? {
				path: data.plan.path,
				revision: Number.isInteger(data.plan.revision) ? data.plan.revision : 1,
				awaitingApproval: data.plan.awaitingApproval === true,
			}
			: undefined;
		const toolsBeforePlan = Array.isArray(data?.toolsBeforePlan)
			? data.toolsBeforePlan.filter((name): name is string => typeof name === "string")
			: undefined;
		return { mode, plan, toolsBeforePlan };
	}
	return { mode: "auto" };
}

export default function workflowModes(pi: ExtensionAPI): void {
	let state: WorkflowState = { mode: "auto" };
	let normalTools: string[] | undefined;
	let approvalInFlight = false;
	let lastOfferedPlan: string | undefined;
	const cleanHandoffs = new Map<string, CleanHandoff>();

	pi.registerFlag("workflow-mode", {
		description: "Initial workflow mode: manual, plan, or auto",
		type: "string",
	});
	pi.registerFlag("plan", {
		description: "Start in PLAN mode",
		type: "boolean",
		default: false,
	});

	function persistState(): void {
		pi.appendEntry<WorkflowState>(STATE_ENTRY_TYPE, state);
	}

	function updateStatus(ctx: ExtensionContext): void {
		let label: string;
		if (state.mode === "auto") label = ctx.ui.theme.fg("success", "AUTO");
		else if (state.mode === "plan") {
			label = state.plan?.awaitingApproval
				? ctx.ui.theme.fg("syntaxVariable", "PLAN READY")
				: ctx.ui.theme.fg("syntaxVariable", "PLAN");
		} else label = ctx.ui.theme.fg("accent", "MANUAL");
		ctx.ui.setStatus("workflow-mode", label);
	}

	function currentNormalTools(): string[] {
		return pi.getActiveTools().filter((name) => name !== SUBMIT_PLAN_TOOL);
	}

	function applyToolMode(): void {
		if (state.mode === "plan") {
			const base = state.toolsBeforePlan ?? normalTools ?? currentNormalTools();
			normalTools = [...base];
			pi.setActiveTools(unique([
				...base.filter((name) => !PLAN_DISABLED_TOOLS.has(name) && name !== SUBMIT_PLAN_TOOL),
				SUBMIT_PLAN_TOOL,
			]));
			return;
		}

		const base = state.toolsBeforePlan ?? normalTools ?? currentNormalTools();
		normalTools = base.filter((name) => name !== SUBMIT_PLAN_TOOL);
		pi.setActiveTools(normalTools);
	}

	function setMode(ctx: ExtensionContext, mode: WorkflowMode, notify = true): void {
		const previousMode = state.mode;
		if (previousMode === mode) {
			updateStatus(ctx);
			return;
		}

		if (mode === "plan") {
			normalTools = currentNormalTools();
			state = {
				...state,
				mode,
				plan: state.plan ? { ...state.plan, awaitingApproval: false } : undefined,
				toolsBeforePlan: [...normalTools],
			};
			applyToolMode();
		} else if (previousMode === "plan") {
			const restore = state.toolsBeforePlan ?? normalTools ?? currentNormalTools();
			normalTools = restore.filter((name) => name !== SUBMIT_PLAN_TOOL);
			state = {
				...state,
				mode,
				plan: state.plan ? { ...state.plan, awaitingApproval: false } : undefined,
				toolsBeforePlan: undefined,
			};
			applyToolMode();
		} else {
			normalTools = currentNormalTools();
			state = {
				...state,
				mode,
				plan: state.plan ? { ...state.plan, awaitingApproval: false } : undefined,
				toolsBeforePlan: undefined,
			};
		}

		persistState();
		updateStatus(ctx);
		if (!notify) return;

		const message = mode === "manual"
			? "MANUAL mode. Mutating operations require approval."
			: mode === "plan"
				? "PLAN mode. Investigation is read-only; submit_plan is the only write path."
				: "AUTO mode. Routine operations run automatically; high-risk operations still require approval.";
		ctx.ui.notify(message, "info");
	}

	function cycleMode(ctx: ExtensionContext): void {
		const index = MODE_ORDER.indexOf(state.mode);
		setMode(ctx, MODE_ORDER[(index + 1) % MODE_ORDER.length] ?? "manual");
	}

	async function confirmOperation(
		ctx: ExtensionContext,
		risk: ToolRisk,
		toolName: string,
		input: Record<string, unknown>,
	): Promise<boolean> {
		if (!ctx.hasUI) return false;
		const operation = describeToolCall(toolName, input);
		const clipped = operation.length > 700 ? `${operation.slice(0, 697)}...` : operation;
		return ctx.ui.confirm(risk === "high-risk" ? "Approve high-risk operation?" : "Approve operation?", clipped);
	}

	async function readCurrentPlan(ctx: ExtensionContext): Promise<{ path: string; markdown: string; plan: PlanArtifact } | undefined> {
		const plan = state.plan;
		if (!plan) return undefined;
		try {
			return { path: plan.path, markdown: await readFile(plan.path, "utf8"), plan };
		} catch (error) {
			ctx.ui.notify(`Could not read plan file: ${error instanceof Error ? error.message : String(error)}`, "error");
			return undefined;
		}
	}

	async function offerPlanApproval(ctx: ExtensionContext, force = false): Promise<void> {
		if (!ctx.hasUI || state.mode !== "plan" || !state.plan?.awaitingApproval || approvalInFlight) return;
		if (!force && lastOfferedPlan === state.plan.path) return;

		approvalInFlight = true;
		lastOfferedPlan = state.plan.path;
		try {
			while (state.mode === "plan" && state.plan?.awaitingApproval) {
				const choice = await ctx.ui.select("Plan ready", [
					"Accept and enter AUTO",
					"Accept, clear context, and enter AUTO",
					"Refine",
				]);
				if (!choice) return;

				if (choice === "Refine") {
					const refinement = await ctx.ui.editor("Refine the plan", "");
					if (!refinement?.trim()) continue;
					const planPath = state.plan.path;
					state = { ...state, plan: { ...state.plan, awaitingApproval: false } };
					persistState();
					updateStatus(ctx);
					pi.sendUserMessage(
						`Refine the plan at ${planPath} using these notes:\n\n${refinement.trim()}\n\nDo not implement. Submit the complete revised plan when it is ready.`,
					);
					return;
				}

				const current = await readCurrentPlan(ctx);
				if (!current) return;
				state = { ...state, plan: { ...current.plan, awaitingApproval: false } };

				if (choice === "Accept and enter AUTO") {
					setMode(ctx, "auto", false);
					pi.sendUserMessage(
						`The plan at ${current.path} is approved. Enter implementation now and follow the approved plan.`,
					);
					return;
				}

				setMode(ctx, "auto", false);
				const token = randomUUID();
				cleanHandoffs.set(token, {
					...current,
					parentSession: ctx.sessionManager.getSessionFile(),
				});
				pi.sendUserMessage(`/workflow-plan-clear ${token}`, { expandPromptTemplates: true });
				return;
			}
		} finally {
			approvalInFlight = false;
		}
	}

	pi.registerTool({
		name: SUBMIT_PLAN_TOOL,
		label: "Submit Plan",
		description: "Write and present the complete final Markdown plan for approval. Available only in PLAN mode. Pass Markdown without an outer code fence.",
		promptSnippet: "Write and present the final Markdown plan for approval in PLAN mode",
		promptGuidelines: [
			"Use submit_plan only when the complete plan is ready for approval; pass Markdown without an outer code fence and make it the final tool call.",
		],
		parameters: Type.Object({
			markdown: Type.String({ minLength: 1, description: "Complete plan document beginning with # Plan, without an outer code fence" }),
		}),
		async execute(toolCallId, params, _signal, _onUpdate, ctx) {
			if (state.mode !== "plan") throw new Error("submit_plan is available only in PLAN mode");
			if (!params.markdown.trim()) throw new Error("The plan cannot be empty");
			if (/^\s*```/.test(params.markdown)) throw new Error("Pass the Markdown without an outer code fence");

			const revision = (state.plan?.revision ?? 0) + 1;
			const directory = join(homedir(), ".pi", "agent", "plans", ctx.sessionManager.getSessionId());
			const path = join(directory, `${String(revision).padStart(2, "0")}-${toolCallId.replace(/[^a-zA-Z0-9_-]/g, "").slice(-16)}.md`);
			await mkdir(directory, { recursive: true });
			await writeFile(path, params.markdown, "utf8");

			state = {
				...state,
				plan: { path, revision, awaitingApproval: true },
			};
			lastOfferedPlan = undefined;
			persistState();
			updateStatus(ctx);

			return {
				content: [{ type: "text", text: fencedPlan(path, params.markdown) }],
				details: { path, revision },
				terminate: true,
			};
		},
	});

	pi.registerShortcut("shift+tab", {
		description: "Cycle workflow mode (manual, plan, auto)",
		handler: async (ctx) => cycleMode(ctx),
	});

	pi.registerCommand("mode", {
		description: "Show or select workflow mode: manual, plan, or auto",
		getArgumentCompletions: (prefix) =>
			MODE_ORDER.filter((candidate) => candidate.startsWith(prefix.trim().toLowerCase())).map((candidate) => ({
				value: candidate,
				label: candidate,
			})),
		handler: async (args, ctx) => {
			if (!args.trim()) {
				const selected = await ctx.ui.select("Workflow mode", MODE_ORDER);
				if (selected) setMode(ctx, selected as WorkflowMode);
				return;
			}
			const requested = parseWorkflowMode(args);
			if (!requested) {
				ctx.ui.notify(`Unknown mode "${args.trim()}". Use manual, plan, or auto.`, "error");
				return;
			}
			setMode(ctx, requested);
		},
	});

	pi.registerCommand("manual", {
		description: "Switch to manual approval mode",
		handler: async (_args, ctx) => setMode(ctx, "manual"),
	});
	pi.registerCommand("plan", {
		description: "Enter read-only planning mode",
		handler: async (_args, ctx) => setMode(ctx, "plan"),
	});
	pi.registerCommand("auto", {
		description: "Switch to automatic mode with high-risk approval",
		handler: async (_args, ctx) => setMode(ctx, "auto"),
	});
	pi.registerCommand("plan-review", {
		description: "Reopen approval for the current submitted plan",
		handler: async (_args, ctx) => offerPlanApproval(ctx, true),
	});

	pi.registerCommand("workflow-plan-clear", {
		description: "Internal clean-context plan handoff",
		handler: async (args, ctx) => {
			const token = args.trim();
			const handoff = cleanHandoffs.get(token);
			if (!handoff) {
				ctx.ui.notify("The clean plan handoff expired. Reopen the plan with /plan-review.", "error");
				return;
			}
			cleanHandoffs.delete(token);
			await ctx.waitForIdle();
			const result = await ctx.newSession({
				parentSession: handoff.parentSession,
				setup: async (sessionManager) => {
					sessionManager.appendCustomEntry(STATE_ENTRY_TYPE, {
						mode: "auto",
						plan: { ...handoff.plan, awaitingApproval: false },
					} satisfies WorkflowState);
				},
				withSession: async (newContext) => {
					await newContext.sendUserMessage(
						`Implement this approved plan. The plan file is ${handoff.path}.\n\n\`\`\`md\n${handoff.markdown}${handoff.markdown.endsWith("\n") ? "" : "\n"}\`\`\``,
					);
				},
			});
			if (result.cancelled) {
				setMode(ctx, "plan", false);
				state = { ...state, plan: { ...handoff.plan, awaitingApproval: true } };
				lastOfferedPlan = undefined;
				persistState();
				updateStatus(ctx);
				ctx.ui.notify("Clean-context handoff cancelled. The plan is still awaiting approval.", "warning");
			}
		},
	});

	pi.on("before_agent_start", async (event) => {
		if (state.mode !== "plan") return;
		const existingPlan = state.plan
			? `\n\nAn earlier plan revision exists at ${state.plan.path}. Read it when the new request refines the same task. Replace it with a complete new submission rather than a patch.`
			: "";
		return { systemPrompt: `${event.systemPrompt}\n\n${PLAN_INSTRUCTIONS}${existingPlan}` };
	});

	pi.on("tool_call", async (event, ctx) => {
		const input = event.input as Record<string, unknown>;

		if (state.mode === "plan") {
			if (event.toolName === SUBMIT_PLAN_TOOL) return;
			if (event.toolName === "subagent" && isPlanSubagentCall(input)) return;
			if (event.toolName === "subagent_wait") return;

			const risk = classifyToolCall(event.toolName, input);
			if (risk === "read-only") return;
			return {
				block: true,
				reason: `PLAN mode blocked ${describeToolCall(event.toolName, input)}. Investigate with read-only tools or submit the final plan with ${SUBMIT_PLAN_TOOL}.`,
			};
		}

		const risk = classifyToolCall(event.toolName, input);
		if (risk === "read-only") return;
		if (state.mode === "auto" && risk !== "high-risk") return;

		const approved = await confirmOperation(ctx, risk, event.toolName, input);
		if (!approved) {
			return {
				block: true,
				reason: ctx.hasUI
					? "Operation declined by user."
					: `Operation blocked in ${state.mode} mode because no approval UI is available.`,
			};
		}
	});

	pi.on("agent_settled", async (_event, ctx) => {
		await offerPlanApproval(ctx);
	});

	pi.on("session_tree", async (_event, ctx) => {
		const previousNormalTools = state.mode === "plan"
			? state.toolsBeforePlan ?? normalTools
			: currentNormalTools();
		state = restoredState(ctx);
		if (state.mode === "plan") normalTools = state.toolsBeforePlan ?? previousNormalTools ?? currentNormalTools();
		else normalTools = previousNormalTools ?? currentNormalTools();
		lastOfferedPlan = undefined;
		applyToolMode();
		updateStatus(ctx);
	});

	pi.on("session_start", async (_event, ctx) => {
		state = restoredState(ctx);
		normalTools = state.toolsBeforePlan ?? currentNormalTools();

		const flag = pi.getFlag("workflow-mode");
		const requested = typeof flag === "string" ? parseWorkflowMode(flag) : undefined;
		if (pi.getFlag("plan") === true) state = { ...state, mode: "plan", toolsBeforePlan: [...normalTools] };
		else if (requested) state = { ...state, mode: requested, toolsBeforePlan: requested === "plan" ? [...normalTools] : undefined };

		applyToolMode();
		updateStatus(ctx);
	});
}
