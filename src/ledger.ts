/** What this process and its nested runs have spent, and what that leaves of the budget. */
import { type Report, supersedes } from "./report.ts";
import type { Settings } from "./settings.ts";
import { addSpend, COUNTERS, noSpend, type Spend } from "./usage.ts";

/** Plain data: it outlives /reload, which replaces the code that works on it. */
export interface Ledger {
	turns: number;
	own: Spend;
	nested: Map<string, Report>;
}

export function newLedger(): Ledger {
	return { turns: 0, own: noSpend(), nested: new Map() };
}

export function totalSpend(ledger: Ledger): Spend {
	return addSpend(ledger.own, ...ledger.nested.values());
}

/** File a nested run's report. Returns what it adds to that run's last one, or undefined if it is not newer. */
export function fileReport(ledger: Ledger, report: Report): Spend | undefined {
	const previous = ledger.nested.get(report.run);
	if (previous && !supersedes(report, previous)) return undefined;
	ledger.nested.set(report.run, report);
	const added = { ...noSpend(), confidence: report.confidence };
	for (const key of COUNTERS) added[key] = Math.max(0, report[key] - (previous?.[key] ?? 0));
	return added;
}

/** A limit's remainder: undefined when no limit is set, "unknown" when the cost cannot be worked out. */
export interface Remaining {
	usd?: number | "unknown";
	tokens?: number;
}

export function remaining(settings: Settings, spend: Spend): Remaining {
	const left: Remaining = {};
	if (settings.usd !== undefined) {
		left.usd = spend.confidence === "unknown" ? "unknown" : Math.max(0, settings.usd - spend.cost);
	}
	if (settings.tokens !== undefined) left.tokens = Math.max(0, settings.tokens - spend.tokens);
	return left;
}

/** Why tool calls must be refused right now, if they must. */
export function refusal(settings: Settings, spend: Spend): string | undefined {
	if (settings.problems.length > 0) return `Barehand settings are invalid: ${settings.problems.join("; ")}.`;
	if (settings.maxDepth !== undefined && settings.depth > settings.maxDepth) {
		return `This run is nested ${settings.depth} deep and the limit is ${settings.maxDepth}.`;
	}
	if (!settings.enforce) return undefined;
	const left = remaining(settings, spend);
	if (left.tokens === 0) return "The token budget is spent.";
	if (left.usd === 0) return "The dollar budget is spent.";
	if (left.usd === "unknown") {
		return "The dollar budget cannot be enforced because this model's cost is unknown. Set BAREHAND_PRICE_AS=provider/model to estimate it, or use BAREHAND_BUDGET_TOKENS.";
	}
	return undefined;
}
