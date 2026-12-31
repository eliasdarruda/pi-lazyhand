/** OpenAI's encrypted compaction checkpoints, handled as Codex does (codex-rs/core/src/compact_remote_v2.rs). No I/O. */
import { isDeepStrictEqual } from "node:util";
import type { ProjectedSessionEntry, SessionEntry } from "@earendil-works/pi-coding-agent";

const KIND = "lazyhand-codex-checkpoint";
/** User messages kept word for word before the checkpoint, newest first. */
const KEPT_USER_TOKENS = 64_000;
const BYTES_PER_TOKEN = 4;
const IMAGE_TOKENS = 1_844;

/** Models that read each other's checkpoints: those with `comp_hash` 3000 in codex-rs/models-manager/models.json. */
const SHARING_MODELS = new Set([
	"gpt-5.6-luna",
	"gpt-5.6-sol",
	"gpt-5.6-terra",
	"gpt-6-astra",
	"gpt-6-luna",
	"gpt-6-sol",
	"gpt-6.1-sol",
	"gpt-6.1-terra",
	"gpt-6.2-astra",
	"gpt-6.2-sol",
	"gpt-6.3-astra",
]);

export type Item = Record<string, unknown>;

/** Saved in pi's compaction entry. */
export interface CheckpointDetails {
	kind: typeof KIND;
	/** The model that made it. */
	model: string;
	/** What replaces the compacted conversation in a request. */
	history: Item[];
}
export interface Checkpoint {
	entryId: string;
	model: string;
	history: Item[];
}

const isItem = (value: unknown): value is Item =>
	typeof value === "object" && value !== null && !Array.isArray(value);

export function isCheckpointItem(value: unknown): value is Item {
	return isItem(value) && value.type === "compaction" && !!value.encrypted_content;
}

export function checkpointDetails(model: string, input: Item[], sealed: Item): CheckpointDetails {
	return { kind: KIND, model, history: [...keptUserMessages(input), sealed] };
}

/** The checkpoint that stands for this branch's compacted history, if its latest compaction made one. */
export function findCheckpoint(branch: SessionEntry[]): Checkpoint | undefined {
	const entry = branch.findLast((e) => e.type === "compaction");
	const details = entry?.details as Partial<CheckpointDetails> | undefined;
	if (!entry || details?.kind !== KIND || !details.model || !Array.isArray(details.history)) return undefined;
	return { entryId: entry.id, model: details.model, history: details.history };
}

export function canShare(one: string, other: string): boolean {
	return one === other || (SHARING_MODELS.has(one) && SHARING_MODELS.has(other));
}

const markerOf = ({ entryId }: Checkpoint) => `[lazyhand checkpoint ${entryId}]`;
type Marker = { role: "user"; content: string; timestamp: number };
export const isMarker = (message: { role: string }, checkpoint: Checkpoint): boolean =>
	message.role === "user" && (message as Marker).content === markerOf(checkpoint);

/**
 * Replaces the messages a checkpoint covers with a marker, which `insertHistory` finds again once pi has turned
 * the messages into a request. System messages stay: they hold the prompt and the tools.
 */
export function markCovered<T extends { role: string }>(
	messages: T[],
	checkpoint: Checkpoint,
	branch: SessionEntry[],
	projected: ProjectedSessionEntry[],
): (T | Marker)[] {
	const position = new Map(branch.map(({ id }, index) => [id, index]));
	const end = position.get(checkpoint.entryId) ?? -1;
	const covered: unknown[] = projected
		.filter(({ sourceEntry }) => (position.get(sourceEntry.id) ?? Number.POSITIVE_INFINITY) <= end)
		.flatMap((entry) => entry.messages);
	const marker: Marker = { role: "user", content: markerOf(checkpoint), timestamp: 0 };
	const result: (T | Marker)[] = [];
	for (const message of messages) {
		// Compared by content, not time: a message queued during compaction is older but not covered.
		const match =
			message.role === "system" ? -1 : covered.findIndex((other) => isDeepStrictEqual(other, message));
		if (match < 0) {
			result.push(message);
			continue;
		}
		covered.splice(match, 1);
		if (!result.includes(marker)) result.push(marker);
	}
	return result;
}

/** Puts the checkpoint where the marker is. Returns undefined if there is no marker. */
export function insertHistory(input: Item[], checkpoint: Checkpoint): Item[] | undefined {
	const marker = markerOf(checkpoint);
	const at = input.findIndex(({ role, content }) => role === "user" && partsOf(content)[0]?.text === marker);
	return at < 0 ? undefined : input.toSpliced(at, 1, ...checkpoint.history);
}

/** After an overflow, the newest tool output is what did not fit. */
export function trimNewestOutputs(input: Item[]): Item[] {
	const from = input.findLastIndex((item) => item.type !== "function_call_output") + 1;
	const output =
		"[Removed: this output did not fit in the context window. Run the command again if you need it.]";
	return input.map((item, index) => (index < from ? item : { ...item, output }));
}

export function keptUserMessages(input: Item[]): Item[] {
	let left = KEPT_USER_TOKENS;
	const kept: Item[] = [];
	for (const item of input.toReversed()) {
		if (left <= 0) break;
		if (item.role !== "user") continue;
		const content: Item[] = [];
		// Within a message too, what comes last stays longest.
		for (const part of partsOf(item.content).toReversed()) {
			const text = typeof part.text === "string" ? part.text : undefined;
			const tokens = text === undefined ? IMAGE_TOKENS : tokensIn(text);
			if (tokens <= left) content.unshift(part);
			else if (text !== undefined && left > 0) content.unshift({ ...part, text: cutMiddle(text, left) });
			left -= tokens;
		}
		if (content.length > 0) kept.unshift({ role: "user", content });
	}
	return kept;
}

const tokensIn = (text: string) => Math.ceil(Buffer.byteLength(text) / BYTES_PER_TOKEN);

function cutMiddle(text: string, tokens: number): string {
	const bytes = Buffer.from(text);
	const half = Math.floor((tokens * BYTES_PER_TOKEN) / 2);
	// A character cut in half decodes to U+FFFD.
	const head = bytes
		.subarray(0, half)
		.toString()
		.replace(/\uFFFD+$/, "");
	const tail = bytes
		.subarray(bytes.length - half)
		.toString()
		.replace(/^\uFFFD+/, "");
	return `${head}…${tokensIn(text) - tokens} tokens truncated…${tail}`;
}

function partsOf(content: unknown): Item[] {
	if (typeof content === "string") return [{ type: "input_text", text: content }];
	return Array.isArray(content) ? content.filter(isItem) : [];
}
