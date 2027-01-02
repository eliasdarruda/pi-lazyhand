/**
 * Compacts long sessions as Codex does: OpenAI returns an encrypted checkpoint, which replaces the conversation in
 * later requests. Only OpenAI's models can read it, so a model that cannot is given a handoff summary, written
 * from the checkpoint when it is first needed.
 */
import {
	convertToLlm,
	type ExtensionAPI,
	type ExtensionContext,
	type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import {
	type Checkpoint,
	canShare,
	checkpointDetails,
	findCheckpoint,
	type Item,
	insertHistory,
	isCheckpointItem,
	isMarker,
	markCovered,
	trimNewestOutputs,
} from "./checkpoint.ts";

const PROVIDER = "openai-codex";
const FEATURE_HEADER = "x-codex-beta-features";
const FEATURE = "remote_compaction_v2";
export const CHECKPOINT_HEADERS = { [FEATURE_HEADER]: FEATURE };
const TIMEOUT_MS = 5 * 60_000;
const HANDOFF = "lazyhand-codex-handoff";
const SEALED =
	"Compacted by OpenAI into an encrypted checkpoint, which stands in for the earlier conversation.";
const HANDOFF_PROMPT = `Another model is taking over and cannot see this conversation. Write its handoff, without calling tools: the user's goals and constraints, decisions and why they were made, what is done and how it was checked, the current state, and what is left. Keep exact paths, names, commands, numbers and errors.`;

type Model = NonNullable<ExtensionContext["model"]>;

export default function codexCompaction(pi: ExtensionAPI): void {
	pi.on("session_before_compact", async (event, ctx) => {
		const { preparation, signal } = event;
		const warn = (message: string) => ctx.hasUI && ctx.ui.notify(message, "warning");
		const checkpoint = findCheckpoint(ctx.sessionManager.getBranch());
		const model = sealingModel(ctx, checkpoint);
		// OpenAI's compaction takes no instructions, so `/compact <instructions>` is left to pi.
		if (model && !event.customInstructions) {
			try {
				const { usage, details } = await seal(ctx, model, checkpoint, event.reason === "overflow", signal);
				const { firstKeptEntryId, tokensBefore } = preparation;
				return { compaction: { summary: SEALED, firstKeptEntryId, tokensBefore, usage, details } };
			} catch (error) {
				if (signal.aborted) return { cancel: true };
				warn(`OpenAI's compaction failed, so pi is writing a summary instead: ${messageOf(error)}`);
			}
		}
		// pi builds its summary on the last one, which has to be readable.
		if (!checkpoint) return;
		try {
			preparation.previousSummary = await handoff(pi, ctx, checkpoint, signal);
		} catch (error) {
			if (!signal.aborted) warn(`Not compacted, so nothing is lost: ${messageOf(error)}`);
			return { cancel: true };
		}
	});

	pi.on("context_with_system", async (event, ctx) => {
		const checkpoint = findCheckpoint(ctx.sessionManager.getBranch());
		if (!checkpoint) return;
		if (canRead(ctx.model, checkpoint)) {
			return { messages: withMarker(ctx, event.messages, checkpoint) };
		}
		try {
			const summary = await handoff(pi, ctx, checkpoint, ctx.signal);
			return {
				messages: event.messages.map((message) =>
					message.role === "compactionSummary" ? { ...message, summary } : message,
				),
			};
		} catch (error) {
			// Without the handoff the model would carry on as if the conversation had just begun.
			if (ctx.hasUI && !ctx.signal?.aborted) {
				const reason = messageOf(error);
				ctx.ui.notify(`Stopped: this model cannot read OpenAI's checkpoint, and ${reason}`, "error");
			}
			ctx.abort();
		}
	});

	pi.on("before_provider_request", ({ payload }, ctx) => {
		const checkpoint = findCheckpoint(ctx.sessionManager.getBranch());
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

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function isCodex(model: Model | undefined): model is Model {
	return model?.provider === PROVIDER && model.api === "openai-codex-responses";
}

export function canRead(model: Model | undefined, checkpoint: Checkpoint): boolean {
	return isCodex(model) && canShare(model.id, checkpoint.model);
}

/**
 * The model to compact with: the current one, or after a switch to a smaller window the one before it, since the
 * conversation may no longer fit. Undefined if OpenAI cannot compact this session for the current model.
 */
function sealingModel(ctx: ExtensionContext, checkpoint: Checkpoint | undefined): Model | undefined {
	const { model, modelRegistry, sessionManager } = ctx;
	if (!isCodex(model) || (checkpoint && !canShare(model.id, checkpoint.model))) return undefined;
	const last = sessionManager
		.getBranch()
		.map((entry) =>
			entry.type === "message" && entry.message.role === "assistant" ? entry.message : undefined,
		)
		.findLast((message) => message?.stopReason === "stop" || message?.stopReason === "toolUse");
	const previous = last && modelRegistry.find(last.provider, last.model);
	const isLarger = isCodex(previous) && previous.contextWindow > model.contextWindow;
	return isLarger && canShare(previous.id, model.id) ? previous : model;
}

export function withMarker<T extends { role: string }>(
	{ sessionManager }: ExtensionContext,
	messages: T[],
	checkpoint: Checkpoint,
) {
	const { entries } = sessionManager.buildSessionProjection();
	return markCovered(messages, checkpoint, sessionManager.getBranch(), entries);
}

/** Sends the request pi would send next, plus the compaction trigger, so it reuses the session's prompt cache. */
async function seal(
	ctx: ExtensionContext,
	model: Model,
	checkpoint: Checkpoint | undefined,
	overflowed: boolean,
	signal: AbortSignal,
) {
	const { messages } = ctx.sessionManager.buildSessionProjection();
	const marked = checkpoint ? withMarker(ctx, messages, checkpoint) : messages;
	let sent: Item[] = [];
	const items: Item[] = [];
	const { usage } = await ask(ctx, model, convertToLlm(marked), checkpoint, signal, {
		edit: (input) => {
			sent = overflowed ? trimNewestOutputs(input) : input;
			return [...sent, { type: "compaction_trigger" }];
		},
		onEvent: ({ type, item }) => {
			if (type === "response.output_item.done" && isCheckpointItem(item)) items.push(item);
		},
	});
	const [sealed] = items;
	if (!sealed || items.length > 1) throw new Error(`expected one checkpoint, got ${items.length}`);
	return { usage, details: checkpointDetails(model.id, sent, sealed) };
}

/** What a checkpoint holds, as text. Written once by the model that made it, then kept in the session. */
async function handoff(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	checkpoint: Checkpoint,
	signal: AbortSignal | undefined,
): Promise<string> {
	const { modelRegistry, sessionManager } = ctx;
	const saved = savedHandoff(sessionManager.getBranch(), checkpoint);
	if (saved) return saved;
	const model = modelRegistry.find(PROVIDER, checkpoint.model);
	if (!model) throw new Error(`${checkpoint.model} is not available to summarize it.`);
	const { messages } = sessionManager.buildSessionProjection();
	const head = withMarker(ctx, messages, checkpoint).filter(
		(message) => message.role === "system" || isMarker(message, checkpoint),
	);
	const request = { role: "user", content: [{ type: "input_text", text: HANDOFF_PROMPT }] };
	const response = await ask(ctx, model, convertToLlm(head), checkpoint, signal, {
		edit: (input) => [...input, request],
	});
	const summary = response.content.map((part) => (part.type === "text" ? part.text : "")).join("");
	if (!summary.trim()) throw new Error(`${checkpoint.model} did not write a summary of it.`);
	pi.appendEntry(HANDOFF, { entryId: checkpoint.entryId, summary });
	pi.appendUsage({ kind: HANDOFF, provider: model.provider, model: model.id, usage: response.usage });
	return summary;
}

export function savedHandoff(branch: SessionEntry[], checkpoint: Checkpoint): string | undefined {
	for (const entry of branch) {
		if (entry.type !== "custom" || entry.customType !== HANDOFF) continue;
		const { entryId, summary } = entry.data as { entryId: string; summary: string };
		if (entryId === checkpoint.entryId) return summary;
	}
	return undefined;
}

/** One extra request in this session, through pi's own Codex client. */
async function ask(
	{ modelRegistry, sessionManager, thinkingLevel }: ExtensionContext,
	model: Model,
	messages: ReturnType<typeof convertToLlm>,
	checkpoint: Checkpoint | undefined,
	signal: AbortSignal | undefined,
	{ edit, onEvent }: { edit: (input: Item[]) => Item[]; onEvent?: (event: Item) => void },
) {
	const timeout = AbortSignal.timeout(TIMEOUT_MS);
	const response = await modelRegistry
		.streamSimple(
			model,
			{ messages },
			{
				signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
				transport: "sse",
				sessionId: sessionManager.getSessionId(),
				reasoning: thinkingLevel === "off" ? undefined : thinkingLevel,
				headers: CHECKPOINT_HEADERS,
				onPayload: (payload) => {
					// The space pi leaves for a reply can be less than compaction needs.
					const { max_output_tokens: _, ...body } = payload as Item & { input: Item[] };
					return {
						...body,
						input: edit((checkpoint && insertHistory(body.input, checkpoint)) ?? body.input),
					};
				},
				onProviderStreamEvent: (event) => onEvent?.(event as Item),
			},
		)
		.result();
	if (response.stopReason === "error" || response.stopReason === "aborted") {
		throw new Error(response.errorMessage ?? "the request failed");
	}
	return response;
}
