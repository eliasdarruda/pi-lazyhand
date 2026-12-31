/** The status line the model gets after each turn. */
import type { Remaining } from "./ledger.ts";
import { formatCost, formatTokens, type Spend } from "./usage.ts";

export interface MeterReading {
	turns: number;
	/** `tokens` is null right after a compaction. */
	context?: { tokens: number | null; contextWindow: number };
	total: Spend;
	own: Spend;
	nestedRuns: number;
	left: Remaining;
	elapsedMs: number;
	depth: number;
}

export function meterLine(reading: MeterReading): string {
	const { total, own, left, context, nestedRuns } = reading;
	const used = context?.tokens == null ? "?" : formatTokens(context.tokens);
	const prompt = total.input + total.cacheRead + total.cacheWrite;
	const cached = prompt === 0 ? 0 : Math.round((100 * total.cacheRead) / prompt);

	const parts = [
		`turn ${reading.turns}`,
		`context ${used}/${context ? formatTokens(context.contextWindow) : "?"}`,
		`${formatTokens(total.tokens)} tokens, ${cached}% cached`,
		formatCost(total),
	];
	if (nestedRuns > 0) {
		parts.push(`${nestedRuns} nested run${nestedRuns === 1 ? "" : "s"}, own share ${formatCost(own)}`);
	}
	if (left.usd !== undefined) {
		parts.push(left.usd === "unknown" ? "dollars left unknown" : `$${left.usd.toFixed(2)} left`);
	}
	if (left.tokens !== undefined) parts.push(`${formatTokens(left.tokens)} tokens left`);
	parts.push(formatElapsed(reading.elapsedMs));
	if (reading.depth > 0) parts.push(`depth ${reading.depth}`);
	return `[meter] ${parts.join(" · ")}`;
}

function formatElapsed(ms: number): string {
	const seconds = Math.round(ms / 1000);
	if (seconds < 60) return `${seconds}s`;
	return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
}
