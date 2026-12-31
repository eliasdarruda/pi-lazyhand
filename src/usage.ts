/** Token and dollar arithmetic. No pi state. */
import { type AssistantMessage, calculateCost } from "@earendil-works/pi-ai";

/** How far a dollar figure can be trusted, best first. A sum is only as good as its worst part. */
const CONFIDENCE = ["known", "estimated", "unknown"] as const;
export type Confidence = (typeof CONFIDENCE)[number];

export const COUNTERS = ["input", "output", "cacheRead", "cacheWrite", "tokens", "cost"] as const;
export type Counter = (typeof COUNTERS)[number];

/** `cost` is in dollars; `tokens` is the provider's reported total. */
export type Spend = Record<Counter, number> & { confidence: Confidence };

export function isConfidence(value: unknown): value is Confidence {
	return CONFIDENCE.some((c) => c === value);
}

export function noSpend(): Spend {
	return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0, cost: 0, confidence: "known" };
}

export function addSpend(...parts: Spend[]): Spend {
	const total = noSpend();
	for (const part of parts) {
		for (const key of COUNTERS) total[key] += part[key];
		if (CONFIDENCE.indexOf(part.confidence) > CONFIDENCE.indexOf(total.confidence)) {
			total.confidence = part.confidence;
		}
	}
	return total;
}

export interface ModelRef {
	provider: string;
	id: string;
}
type Model = Parameters<typeof calculateCost>[0];
export type FindModel = (provider: string, id: string) => Model | undefined;

/**
 * Spend for one assistant message. Prefers the provider's own cost, then catalog rates, then the rates of
 * `priceAs` as an estimate (for subscriptions, whose models have no rates).
 */
export function spendOf(
	message: Pick<AssistantMessage, "usage" | "provider" | "model">,
	find: FindModel,
	priceAs?: ModelRef,
): Spend {
	const { usage } = message;
	const spend: Spend = {
		input: usage.input,
		output: usage.output,
		cacheRead: usage.cacheRead,
		cacheWrite: usage.cacheWrite,
		tokens: usage.totalTokens,
		cost: usage.cost.total,
		confidence: "known",
	};
	if (spend.cost > 0 || spend.tokens === 0) return spend;

	// calculateCost writes to the usage it is given, so hand it a copy.
	const priced = (model: Model) => calculateCost(model, { ...usage, cost: { ...usage.cost } }).total;
	const own = find(message.provider, message.model);
	if (own && (own.cost.input > 0 || own.cost.output > 0)) return { ...spend, cost: priced(own) };
	const reference = priceAs && find(priceAs.provider, priceAs.id);
	if (reference) return { ...spend, cost: priced(reference), confidence: "estimated" };
	return { ...spend, confidence: "unknown" };
}

export function formatTokens(n: number): string {
	if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
	if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
	return String(n);
}

export function formatCost({ cost, confidence }: Pick<Spend, "cost" | "confidence">): string {
	if (confidence === "unknown") return "cost unknown";
	// Short runs cost well under a cent, which would read as free.
	const digits = cost > 0 && cost < 0.095 ? 4 : 2;
	return `${confidence === "estimated" ? "~" : ""}$${cost.toFixed(digits)}`;
}
