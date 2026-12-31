/** Settings come from the environment, so nested pi runs receive them without extra plumbing. */
import type { ModelRef } from "./usage.ts";

export const ENV = {
	tools: "BAREHAND_TOOLS",
	depth: "BAREHAND_DEPTH",
	maxDepth: "BAREHAND_MAX_DEPTH",
	usd: "BAREHAND_BUDGET_USD",
	tokens: "BAREHAND_BUDGET_TOKENS",
	enforce: "BAREHAND_ENFORCE",
	priceAs: "BAREHAND_PRICE_AS",
} as const;

/** pi's own tools for what the shell already does. */
export const FILE_TOOLS: readonly string[] = ["read", "edit", "write", "grep", "find", "ls"];

export interface ToolChoice {
	/** Name patterns of tools to keep. */
	names: readonly string[];
	/** Keep nothing else. Otherwise every tool stays except pi's file tools. */
	only: boolean;
}

export interface Settings {
	tools: ToolChoice;
	depth: number;
	maxDepth?: number;
	usd?: number;
	tokens?: number;
	/** Refuse tool calls once a budget is spent, instead of only reporting it. */
	enforce: boolean;
	priceAs?: ModelRef;
	/** Values that could not be read. Tool calls are refused until they are fixed. */
	problems: string[];
}

export function readSettings(env: Record<string, string | undefined>): Settings {
	const problems: string[] = [];

	function amount(name: string, whole = false): number | undefined {
		const raw = env[name]?.trim();
		if (!raw) return undefined;
		const value = Number(raw);
		if (Number.isFinite(value) && value >= 0 && (!whole || Number.isInteger(value))) return value;
		problems.push(`${name}="${raw}" is not a ${whole ? "whole " : ""}number of 0 or more`);
		return undefined;
	}

	function model(name: string): ModelRef | undefined {
		const raw = env[name]?.trim();
		if (!raw) return undefined;
		const match = /^([^/]+)\/(.+)$/.exec(raw);
		if (match?.[1] && match[2]) return { provider: match[1], id: match[2] };
		problems.push(`${name}="${raw}" is not provider/model`);
		return undefined;
	}

	function flag(name: string): boolean {
		const raw = env[name]?.trim();
		if (!raw || raw === "0") return false;
		if (raw !== "1") problems.push(`${name}="${raw}" is not 0 or 1`);
		return true;
	}

	return {
		tools: readTools(env[ENV.tools]),
		depth: amount(ENV.depth, true) ?? 0,
		maxDepth: amount(ENV.maxDepth, true),
		usd: amount(ENV.usd),
		tokens: amount(ENV.tokens, true),
		enforce: flag(ENV.enforce),
		priceAs: model(ENV.priceAs),
		problems,
	};
}

/** `+a,+b` adds to the default; anything else replaces it. */
function readTools(raw = ""): ToolChoice {
	const entries = raw
		.split(",")
		.map((entry) => entry.trim())
		.filter((entry) => entry.replace(/^\+/, "") !== "");
	return {
		names: entries.map((entry) => entry.replace(/^\+/, "")),
		only: entries.some((entry) => !entry.startsWith("+")),
	};
}

/** Whole-name match; `*` stands for any run of characters. */
export function isKept(patterns: readonly string[], tool: string): boolean {
	return patterns.some((pattern) => {
		const source = pattern.replace(/[\\^$.+?()[\]{}|]/g, "\\$&").replaceAll("*", ".*");
		return new RegExp(`^${source}$`).test(tool);
	});
}
