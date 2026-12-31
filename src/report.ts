/**
 * How a nested pi run tells its parent what it spent: one line of output, which the parent's bash tool
 * captures. Totals in a report include everything the run's own children reported.
 */
import { COUNTERS, formatCost, formatTokens, isConfidence, type Spend } from "./usage.ts";

const TAG = "[lazyhand:report]";
const LINE = /^\[lazyhand:report\] (\{.*\})[ \t\r]*(?:\n|$)/gm;

export interface Report extends Spend {
	/** One per process. */
	run: string;
	depth: number;
	turns: number;
	/** False when the run had not (yet) given a final answer. */
	done: boolean;
	provider: string;
	model: string;
}

export function encodeReport(report: Report): string {
	return `${TAG} ${JSON.stringify(report)}`;
}

function isReport(value: unknown): value is Report {
	if (typeof value !== "object" || value === null) return false;
	const r = value as Record<string, unknown>;
	const isAmount = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0;
	return (
		typeof r.run === "string" &&
		r.run !== "" &&
		typeof r.provider === "string" &&
		typeof r.model === "string" &&
		typeof r.done === "boolean" &&
		isConfidence(r.confidence) &&
		[r.depth, r.turns, ...COUNTERS.map((key) => r[key])].every(isAmount)
	);
}

/** Turns and tokens only grow within a run, so they order its reports; `done` breaks a tie. */
export function supersedes(next: Report, previous: Report): boolean {
	if (next.turns !== previous.turns) return next.turns > previous.turns;
	if (next.tokens !== previous.tokens) return next.tokens > previous.tokens;
	return next.done && !previous.done;
}

/**
 * Take report lines out of command output, keeping the latest per run. Lines that are not valid reports, or
 * that came from `ownRun`, stay in the text.
 */
export function takeReports(output: string, ownRun: string): { text: string; reports: Report[] } {
	const latest = new Map<string, Report>();
	const text = output.replace(LINE, (line, json: string) => {
		let value: unknown;
		try {
			value = JSON.parse(json);
		} catch {
			return line;
		}
		if (!isReport(value) || value.run === ownRun) return line;
		const previous = latest.get(value.run);
		if (!previous || supersedes(value, previous)) latest.set(value.run, value);
		return "";
	});
	return { text: latest.size > 0 ? text.trimEnd() : output, reports: [...latest.values()] };
}

/** What the model sees in place of a run's report lines. */
export function describeReport(report: Report): string {
	const turns = `${report.turns} turn${report.turns === 1 ? "" : "s"}`;
	const ending = report.done ? "" : " · did not finish";
	return `[nested run] ${turns} · ${formatTokens(report.tokens)} tokens · ${formatCost(report)}${ending}`;
}
