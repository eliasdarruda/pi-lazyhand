/** Settings come from the environment, so nested pi runs receive them without extra plumbing. */
import type { ModelRef } from "./usage.ts";

export const ENV = {
	tools: "BAREHAND_TOOLS",
	depth: "BAREHAND_DEPTH",
	maxDepth: "BAREHAND_MAX_DEPTH",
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
	priceAs?: ModelRef;
	/** Values that could not be read. Tool calls are refused until they are fixed. */
	problems: string[];
}

export function readSettings(env: Record<string, string | undefined>): Settings {
	const problems: string[] = [];

	function count(name: string): number | undefined {
		const raw = env[name]?.trim();
		if (!raw) return undefined;
		const value = Number(raw);
		if (Number.isInteger(value) && value >= 0) return value;
		problems.push(`${name}="${raw}" is not a whole number of 0 or more`);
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

	return {
		tools: readTools(env[ENV.tools]),
		depth: count(ENV.depth) ?? 0,
		maxDepth: count(ENV.maxDepth),
		priceAs: model(ENV.priceAs),
		problems,
	};
}

/** Why tool calls must be refused, if they must. */
export function refusal({ problems, depth, maxDepth }: Settings): string | undefined {
	if (problems.length > 0) return `Barehand settings are invalid: ${problems.join("; ")}.`;
	if (maxDepth !== undefined && depth > maxDepth) {
		return `This run is nested ${depth} deep and the limit is ${maxDepth}.`;
	}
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
