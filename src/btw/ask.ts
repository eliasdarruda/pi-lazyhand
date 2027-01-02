/** Asks the model a side question about the session, in a request the session itself never sees. */
import type { AssistantMessage, UserMessage } from "@earendil-works/pi-ai";
import { convertToLlm, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { findCheckpoint, type Item, insertHistory } from "../compaction/checkpoint.ts";
import { CHECKPOINT_HEADERS, canRead, isCodex, savedHandoff, withMarker } from "../compaction/index.ts";

/** A side question that was answered. */
export interface Exchange {
	question: string;
	answer: string;
	reply: AssistantMessage;
}

const INSTRUCTIONS = `This is a side question from the user. The main work carries on separately, so do not continue it here. Answer in one reply, briefly, from what is already in this conversation. You cannot use tools here: do not call any, and do not offer to look something up or do something. If the answer is not in the conversation, say so. A tool call marked "No result provided" is still running.`;

const asMessage = (question: string): UserMessage => ({
	role: "user",
	content: [{ type: "text", text: `${INSTRUCTIONS}\n\n<side-question>\n${question}\n</side-question>` }],
	timestamp: Date.now(),
});

export const answerOf = ({ content }: AssistantMessage): string =>
	content
		.map((part) => (part.type === "text" ? part.text : ""))
		.join("")
		.trim();

/**
 * Sends what the session would send next, with the question added at the end, so nearly all of it comes from the
 * prompt cache. A reply the main turn is still writing is not in the session yet, so the model does not see it.
 */
export async function ask(
	ctx: ExtensionContext,
	earlier: Exchange[],
	question: string,
	signal: AbortSignal,
	onText: (answer: string) => void = () => {},
): Promise<AssistantMessage> {
	const { model, modelRegistry, sessionManager, thinkingLevel } = ctx;
	if (!model) throw new Error("No model is selected.");
	const branch = sessionManager.getBranch();
	const checkpoint = findCheckpoint(branch);
	let { messages } = sessionManager.buildSessionProjection();
	if (checkpoint && canRead(model, checkpoint)) {
		messages = withMarker(ctx, messages, checkpoint);
	} else if (checkpoint) {
		const summary = savedHandoff(branch, checkpoint);
		if (!summary)
			throw new Error("This model has not seen the compacted conversation yet. Send it a message first.");
		messages = messages.map((message) =>
			message.role === "compactionSummary" ? { ...message, summary } : message,
		);
	}
	const sides = earlier.flatMap((exchange) => [asMessage(exchange.question), exchange.reply]);
	const stream = modelRegistry.streamSimple(
		model,
		{ messages: [...convertToLlm(messages), ...sides, asMessage(question)] },
		{
			signal,
			// The main turn may be using the session's websocket.
			transport: "sse",
			sessionId: sessionManager.getSessionId(),
			reasoning: thinkingLevel === "off" ? undefined : thinkingLevel,
			// Anthropic drops cached messages when this changes, so there only the instructions rule out tools.
			toolChoice: model.api.startsWith("openai") ? "none" : undefined,
			headers: isCodex(model) ? CHECKPOINT_HEADERS : undefined,
			onPayload: (payload) => {
				const input = checkpoint && insertHistory((payload as { input?: Item[] }).input ?? [], checkpoint);
				return input && { ...(payload as object), input };
			},
		},
	);
	for await (const event of stream) {
		if (event.type === "text_delta") onText(answerOf(event.partial));
	}
	const reply = await stream.result();
	if (reply.stopReason === "error" || reply.stopReason === "aborted") {
		throw new Error(reply.errorMessage ?? "The request failed.");
	}
	return reply;
}
