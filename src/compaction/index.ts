/**
 * Compacts long sessions the way Codex does. OpenAI returns an encrypted checkpoint that only the same model can
 * read, so pi's text summary is written alongside it, for other models and for when the checkpoint fails.
 */
import {
	type CompactionResult,
	compact,
	convertToLlm,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
	type Checkpoint,
	checkpointDetails,
	findCheckpoint,
	type Item,
	insertHistory,
	isCheckpointItem,
	markCovered,
} from "./checkpoint.ts";

const FEATURE_HEADER = "x-codex-beta-features";
const FEATURE = "remote_compaction_v2";
const TIMEOUT_MS = 5 * 60_000;
const RETRY = { enabled: true, maxRetries: 3, baseDelayMs: 2_000 };

type Model = NonNullable<ExtensionContext["model"]>;
type Usage = NonNullable<CompactionResult["usage"]>;

export default function codexCompaction(pi: ExtensionAPI): void {
	pi.on("session_before_compact", async (event, ctx) => {
		const { model } = ctx;
		// OpenAI's compaction takes no instructions, so `/compact <instructions>` is left to pi.
		if (!isCodex(model) || event.customInstructions) return;
		const { signal } = event;
		const [summary, sealed] = await Promise.allSettled([
			compact(
				event.preparation,
				model,
				undefined,
				undefined,
				undefined,
				signal,
				ctx.thinkingLevel,
				(m, context, options) => ctx.modelRegistry.streamSimple(m, context, options),
				undefined,
				RETRY,
			),
			seal(ctx, model, AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)])),
		]);
		if (signal.aborted) return { cancel: true };
		// Without a summary there is nothing to fall back on. pi tries again by itself and reports the error.
		if (summary.status === "rejected") return;
		const compaction = summary.value;
		if (sealed.status === "rejected") {
			const reason = sealed.reason instanceof Error ? sealed.reason.message : String(sealed.reason);
			if (ctx.hasUI)
				ctx.ui.notify(`Used pi's text summary. OpenAI's compaction failed: ${reason}`, "warning");
			return { compaction };
		}
		const { usage, details } = sealed.value;
		return { compaction: { ...compaction, usage: addUsage(usage, compaction.usage), details } };
	});

	pi.on("context_with_system", (event, ctx) => {
		const checkpoint = currentCheckpoint(ctx);
		if (checkpoint) return { messages: withMarker(ctx, event.messages, checkpoint) };
	});

	pi.on("before_provider_request", ({ payload }, ctx) => {
		const checkpoint = currentCheckpoint(ctx);
		const { input } = payload as { input?: Item[] };
		const restored = checkpoint && Array.isArray(input) && insertHistory(input, checkpoint);
		if (restored) return { ...(payload as object), input: restored };
	});

	pi.on("before_provider_headers", ({ headers }, ctx) => {
		if (!isCodex(ctx.model)) return;
		const name = Object.keys(headers).find((key) => key.toLowerCase() === FEATURE_HEADER) ?? FEATURE_HEADER;
		const features = headers[name]?.split(",").map((feature) => feature.trim()) ?? [];
		headers[name] = [...new Set([...features, FEATURE])].join(",");
	});
}

function isCodex(model: Model | undefined): model is Model {
	return model?.provider === "openai-codex" && model.api === "openai-codex-responses";
}

function currentCheckpoint({ model, sessionManager }: ExtensionContext): Checkpoint | undefined {
	return isCodex(model) ? findCheckpoint(sessionManager.getBranch(), model.id) : undefined;
}

function withMarker<T extends { role: string }>(
	{ sessionManager }: ExtensionContext,
	messages: T[],
	checkpoint: Checkpoint,
) {
	const { entries } = sessionManager.buildSessionProjection();
	return markCovered(messages, checkpoint, sessionManager.getBranch(), entries);
}

/** Sends the request pi would send next, plus the compaction trigger, so it reuses the session's prompt cache. */
async function seal(ctx: ExtensionContext, model: Model, signal: AbortSignal) {
	const { sessionManager } = ctx;
	const checkpoint = currentCheckpoint(ctx);
	const { messages } = sessionManager.buildSessionProjection();
	const marked = checkpoint ? withMarker(ctx, messages, checkpoint) : messages;
	let sent: Item[] = [];
	const items: Item[] = [];
	const response = await ctx.modelRegistry
		.streamSimple(
			model,
			{ messages: convertToLlm(marked) },
			{
				signal,
				transport: "sse",
				sessionId: sessionManager.getSessionId(),
				reasoning: ctx.thinkingLevel === "off" ? undefined : ctx.thinkingLevel,
				headers: { [FEATURE_HEADER]: FEATURE },
				onPayload: (payload) => {
					// The space pi leaves for a reply can be less than compaction needs.
					const { max_output_tokens: _, ...body } = payload as Item & { input: Item[] };
					sent = (checkpoint && insertHistory(body.input, checkpoint)) ?? body.input;
					return { ...body, input: [...sent, { type: "compaction_trigger" }] };
				},
				onProviderStreamEvent: (data) => {
					const { type, item } = data as Item;
					if (type === "response.output_item.done" && isCheckpointItem(item)) items.push(item);
				},
			},
		)
		.result();
	const [sealed] = items;
	if (response.stopReason === "error" || response.stopReason === "aborted" || !sealed) {
		throw new Error(response.errorMessage ?? "no checkpoint in the response");
	}
	return { usage: response.usage, details: checkpointDetails(model.id, sent, sealed) };
}

function addUsage(a: Usage, b: Usage | undefined): Usage {
	if (!b) return a;
	return {
		input: a.input + b.input,
		output: a.output + b.output,
		cacheRead: a.cacheRead + b.cacheRead,
		cacheWrite: a.cacheWrite + b.cacheWrite,
		totalTokens: a.totalTokens + b.totalTokens,
		cost: {
			input: a.cost.input + b.cost.input,
			output: a.cost.output + b.cost.output,
			cacheRead: a.cost.cacheRead + b.cost.cacheRead,
			cacheWrite: a.cost.cacheWrite + b.cost.cacheWrite,
			total: a.cost.total + b.cost.total,
		},
	};
}
