/** What this process and its nested runs have spent. */
import { type Report, supersedes } from "./report.ts";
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
