/** OpenAI's encrypted compaction checkpoints: finding them in a session, and putting them in requests. No I/O. */
import { isDeepStrictEqual } from "node:util";
import type { ProjectedSessionEntry, SessionEntry } from "@earendil-works/pi-coding-agent";

const KIND = "barehand-codex-checkpoint";
/** User messages kept word for word next to the checkpoint, newest first, as Codex does. */
const KEPT_USER_CHARS = 64_000 * 4;

export type Item = Record<string, unknown>;

/** Saved in pi's compaction entry, beside the text summary. */
export interface CheckpointDetails {
	kind: typeof KIND;
	/** Only the model that made a checkpoint can read it. */
	model: string;
	/** What replaces the compacted conversation in a request. */
	history: Item[];
}
export interface Checkpoint {
	entryId: string;
	history: Item[];
}

const isItem = (value: unknown): value is Item =>
	typeof value === "object" && value !== null && !Array.isArray(value);

export function isCheckpointItem(value: unknown): value is Item {
	return isItem(value) && value.type === "compaction" && !!value.encrypted_content;
}

export function checkpointDetails(model: string, input: Item[], sealed: Item): CheckpointDetails {
	return { kind: KIND, model, history: [...recentUserMessages(input), sealed] };
}

/**
 * The checkpoint that stands for this branch's compacted history. Undefined if `model` cannot use the latest
 * one, or if the history it covers was edited since. The text summary serves in that case.
 */
export function findCheckpoint(branch: SessionEntry[], model: string): Checkpoint | undefined {
	const at = branch.findLastIndex((entry) => entry.type === "compaction");
	const entry = branch[at];
	if (entry?.type !== "compaction") return undefined;
	const details = entry.details as Partial<CheckpointDetails> | undefined;
	if (details?.kind !== KIND || details.model !== model || !Array.isArray(details.history)) return undefined;
	if (!isCheckpointItem(details.history.at(-1))) return undefined;
	const covered = new Set(branch.slice(0, at + 1).map(({ id }) => id));
	const edited = branch.slice(at + 1).some((e) => e.type === "context_edit" && covered.has(e.targetId));
	return edited ? undefined : { entryId: entry.id, history: details.history };
}

const markerOf = ({ entryId }: Checkpoint) => `[barehand checkpoint ${entryId}]`;

/**
 * Replaces the messages a checkpoint covers with a marker, which `insertHistory` finds again once pi has turned
 * the messages into a request. System messages stay: they hold the prompt and the tools.
 */
export function markCovered<T extends { role: string }>(
	messages: T[],
	checkpoint: Checkpoint,
	branch: SessionEntry[],
	projected: ProjectedSessionEntry[],
): (T | { role: "user"; content: string; timestamp: number })[] {
	const position = new Map(branch.map(({ id }, index) => [id, index]));
	const end = position.get(checkpoint.entryId) ?? -1;
	const covered: unknown[] = projected
		.filter(({ sourceEntry }) => (position.get(sourceEntry.id) ?? Number.POSITIVE_INFINITY) <= end)
		.flatMap((entry) => entry.messages);
	const marker = { role: "user" as const, content: markerOf(checkpoint), timestamp: 0 };
	const result: (T | typeof marker)[] = [];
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
	const at = input.findIndex((item) => item.role === "user" && textOf(item) === marker);
	return at < 0 ? undefined : input.toSpliced(at, 1, ...checkpoint.history);
}

function recentUserMessages(input: Item[]): Item[] {
	let left = KEPT_USER_CHARS;
	const kept: Item[] = [];
	for (const item of input.toReversed()) {
		const text = item.role === "user" ? textOf(item).slice(0, left) : "";
		if (!text.trim()) continue;
		kept.unshift({ role: "user", content: [{ type: "input_text", text }] });
		left -= text.length;
	}
	return kept;
}

function textOf({ content }: Item): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((part) => (isItem(part) && typeof part.text === "string" ? part.text : "")).join("");
}
