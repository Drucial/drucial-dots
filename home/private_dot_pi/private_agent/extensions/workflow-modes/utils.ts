export type WorkflowMode = "manual" | "plan" | "auto";
export type ToolRisk = "read-only" | "mutating" | "high-risk";

const READ_ONLY_TOOLS = new Set([
	"read",
	"grep",
	"find",
	"ls",
	"web_search",
	"source_check",
	"fetch_content",
	"get_search_content",
	"subagent_wait",
]);

const READ_ONLY_NAME = /^(read|get|list|search|find|grep|query|fetch|lookup|inspect|describe|status|view|show|check|wait|ask|question)(?:_|-|$)/i;
const HIGH_RISK_NAME = /(?:^|_|-)(delete|remove|destroy|purge|erase|archive|force|reset|drop|revoke)(?:_|-|$)/i;
const MUTATING_NAME = /(?:^|_|-)(create|add|save|update|edit|write|set|assign|unassign|merge|close|reopen|request|cancel|commit|push|deploy|publish|send|install|apply|resolve|unresolve|react)(?:_|-|$)/i;

const SENSITIVE_PATH = /(?:^|[\\/])(?:\.env(?:\.|$)|\.git(?:[\\/]|$)|\.ssh(?:[\\/]|$)|auth\.json$|credentials?(?:\.|$)|secrets?(?:\.|$)|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.|$)|\.npmrc$|\.pypirc$)/i;

const HIGH_RISK_BASH = [
	/(?:^|[;&|\s])(rm|rmdir|unlink|shred)(?:\s|$)/i,
	/\bdd\b[^\n]*\bof\s*=/i,
	/\bmkfs(?:\.|\s)/i,
	/\b(sudo|su)\b/i,
	/\b(chmod|chown|chgrp)\b/i,
	/\bgit\s+(?:-[^\s]+\s+)*(?:push\b[^\n]*(?:--force|-f\b)|reset\s+--hard\b|clean\b[^\n]*-[^\s]*f|branch\s+-[dD]\b)/i,
	/\b(kill|pkill|killall|reboot|shutdown)\b/i,
	/\b(systemctl|service)\b[^\n]*(?:start|stop|restart|enable|disable)/i,
	/\b(terraform\s+destroy|kubectl\s+delete|docker\s+system\s+prune)\b/i,
	/\b(drop\s+(?:database|schema|table)|truncate\s+table)\b/i,
	/\b(npm|pnpm|yarn)\s+publish\b/i,
];

const READ_ONLY_FORBIDDEN_BASH = [
	/[`]/,
	/\$\(/,
	/(^|[^<])>(?!>)/,
	/>>/,
	/\bfind\b[^\n]*(?:-delete|-exec|-execdir|-ok|-okdir|-fprint|-fprintf|-fls)\b/i,
	/\bsed\b[^\n]*(?:-i\b|--in-place\b)/i,
	/\bgit\s+(?:-[^\s]+\s+)*(?:add|commit|push|pull|merge|rebase|reset|checkout|switch|restore|stash|cherry-pick|revert|apply|am|tag\s+\S|branch\s+-(?:d|D|m|M|c|C)|remote\s+(?:add|remove|rename|set-head|set-branches|set-url)|config\s+(?!--get\b))/i,
	/\bgh\s+(?:pr\s+(?:create|edit|close|reopen|merge|review|comment)|issue\s+(?:create|edit|close|reopen|comment|delete|transfer|pin|unpin)|run\s+(?:cancel|delete|rerun|watch)|workflow\s+(?:enable|disable|run))\b/i,
	/\bcurl\b/i,
	/\bwget\b/i,
];

const READ_ONLY_COMMANDS = [
	/^(?:cd|pwd|ls|eza|tree|cat|head|tail|less|more|grep|rg|fd|wc|sort|uniq|diff|file|stat|du|df|which|whereis|type|env|printenv|uname|whoami|id|date|cal|uptime|ps|free|jq|bat|test|true|false)\b/i,
	/^find\b/i,
	/^printf\b/i,
	/^echo\b/i,
	/^sed\s+-n\b/i,
	/^git\s+(?:status|log|diff|show|branch|remote|ls-files|ls-tree|rev-parse|name-rev|describe|config\s+--get)\b/i,
	/^gh\s+(?:status|repo\s+view|pr\s+(?:list|view|diff|checks|status)|issue\s+(?:list|view)|run\s+(?:list|view)|workflow\s+(?:list|view))\b/i,
	/^go\s+(?:env|version|list|doc)\b/i,
	/^(?:node|python|python3|ruby|go|rustc|cargo|java|javac)\s+--?version\b/i,
	/^(?:npm|pnpm|yarn)\s+(?:list|ls|view|info|search|outdated|audit|why)\b/i,
];

function stringValue(value: unknown): string {
	return typeof value === "string" ? value : "";
}

function stripEnvironmentAssignments(command: string): string {
	return command.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|[^\s]+)\s+)+/, "");
}

// Mask only a literal first pattern, never a flag value, shell expansion or nested script.
// If any shell syntax remains outside this small grammar, scan the original command.
function withoutSearchPatterns(command: string): string {
	const search = /(^|&&|\|\||[;|])([ \t]*(?:rg|grep)(?:[ \t]+-[inwFxHEs]+)*[ \t]+)(?:'(?!-)[^'\n]*'|"(?!-)[^"$`\\\n]*")(?=[ \t;|&]|$)/g;
	const masked = command.replace(search, "$1$2PATTERN");
	if (masked === command || masked.includes("--pre") || /[^a-zA-Z0-9_./:@%+,= \t;|&-]/.test(masked)) return command;
	return masked;
}

/**
 * Conservative by design. Unknown shell forms are treated as mutating instead
 * of trying to parse the full shell grammar.
 */
export function isReadOnlyBash(command: string): boolean {
	if (!command.trim()) return true;
	command = withoutSearchPatterns(command);
	if (HIGH_RISK_BASH.some((pattern) => pattern.test(command))) return false;
	if (READ_ONLY_FORBIDDEN_BASH.some((pattern) => pattern.test(command))) return false;

	const segments = command
		.split(/\s*(?:&&|\|\||;|\||\n)\s*/)
		.map((part) => stripEnvironmentAssignments(part.trim()))
		.filter(Boolean);

	return segments.length > 0 && segments.every((segment) => READ_ONLY_COMMANDS.some((pattern) => pattern.test(segment)));
}

export function isHighRiskBash(command: string): boolean {
	command = withoutSearchPatterns(command);
	if (HIGH_RISK_BASH.some((pattern) => pattern.test(command))) return true;

	const appearsToWrite = /\b(write|edit|cp|mv|touch|tee|install|push|commit|apply|patch)\b|(^|[^<])>(?!>)/i.test(command);
	return appearsToWrite && SENSITIVE_PATH.test(command);
}

export function isSensitivePath(path: string): boolean {
	return SENSITIVE_PATH.test(path);
}

function classifyNamedTool(name: string): ToolRisk {
	if (HIGH_RISK_NAME.test(name)) return "high-risk";
	if (MUTATING_NAME.test(name)) return "mutating";
	if (READ_ONLY_NAME.test(name)) return "read-only";
	return "mutating";
}

export function classifyToolCall(toolName: string, input: Record<string, unknown>): ToolRisk {
	if (toolName === "multi_tool_use.parallel") {
		const nestedCalls = Array.isArray(input.tool_uses) ? input.tool_uses : [];
		let risk: ToolRisk = "read-only";
		for (const nested of nestedCalls) {
			if (!nested || typeof nested !== "object") {
				risk = "mutating";
				continue;
			}
			const call = nested as { recipient_name?: unknown; parameters?: unknown };
			const qualifiedName = stringValue(call.recipient_name);
			const nestedName = qualifiedName.split(".").pop() || qualifiedName;
			const nestedInput = call.parameters && typeof call.parameters === "object"
				? call.parameters as Record<string, unknown>
				: {};
			const nestedRisk = classifyToolCall(nestedName, nestedInput);
			if (nestedRisk === "high-risk") return "high-risk";
			if (nestedRisk === "mutating") risk = "mutating";
		}
		return risk;
	}

	if (READ_ONLY_TOOLS.has(toolName)) return "read-only";

	if (toolName === "edit" || toolName === "write") {
		return isSensitivePath(stringValue(input.path)) ? "high-risk" : "mutating";
	}

	if (toolName === "bash") {
		const command = stringValue(input.command);
		if (isReadOnlyBash(command)) return "read-only";
		return isHighRiskBash(command) ? "high-risk" : "mutating";
	}

	if (toolName === "mcpScript") {
		const code = stringValue(input.code);
		return HIGH_RISK_NAME.test(code) || isHighRiskBash(code) ? "high-risk" : "mutating";
	}

	if (toolName === "mcp") {
		const action = stringValue(input.action);
		if (action && /^(ui-messages|status)$/i.test(action)) return "read-only";
		if (action) return "mutating";

		const nestedTool = stringValue(input.tool);
		if (nestedTool) return classifyNamedTool(nestedTool);

		// Server listing, search, describe, and instructions have no nested tool.
		if (input.search !== undefined || input.describe !== undefined || input.instructions !== undefined || input.server !== undefined) {
			return "read-only";
		}
		return "read-only";
	}

	return classifyNamedTool(toolName);
}

export function describeToolCall(toolName: string, input: Record<string, unknown>): string {
	if (toolName === "multi_tool_use.parallel") {
		const nestedCalls = Array.isArray(input.tool_uses) ? input.tool_uses : [];
		const names = nestedCalls
			.map((nested) => nested && typeof nested === "object"
				? stringValue((nested as { recipient_name?: unknown }).recipient_name)
				: "")
			.filter(Boolean);
		return names.length > 0 ? `parallel tools: ${names.join(", ")}` : "parallel tool batch";
	}
	if (toolName === "bash") return stringValue(input.command) || "shell command";
	if (toolName === "edit" || toolName === "write") return `${toolName} ${stringValue(input.path) || "file"}`;
	if (toolName === "mcp") return stringValue(input.tool) || stringValue(input.action) || "MCP operation";
	if (toolName === "mcpScript") return "MCP script";

	try {
		const serialized = JSON.stringify(input);
		return serialized && serialized !== "{}" ? `${toolName} ${serialized}` : toolName;
	} catch {
		return toolName;
	}
}

export function parseWorkflowMode(value: string): WorkflowMode | undefined {
	const normalized = value.trim().toLowerCase();
	if (normalized === "manual" || normalized === "plan" || normalized === "auto") return normalized;
	return undefined;
}
