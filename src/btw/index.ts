/**
 * `/btw <question>`, as in Claude Code: a side question about the session, answered without tools while the main
 * work goes on. Neither the question nor the answer enters the conversation.
 */
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { answerOf, ask, type Exchange } from "./ask.ts";
import { BtwOverlay, type Card } from "./overlay.ts";

const REMEMBERED = 20;
const NO_ANSWER = "The model did not answer. This may need tools, so ask it in the conversation instead.";

export default function btw(pi: ExtensionAPI): void {
	/** Oldest first. Kept until pi exits or moves to another session, and sent along with the next question. */
	const exchanges: Exchange[] = [];

	pi.registerCommand("btw", {
		description: "Ask a side question without adding to the conversation",
		handler: async (args, ctx) => {
			const question = args.trim();
			if (!question && exchanges.length === 0) {
				if (ctx.hasUI) ctx.ui.notify("Usage: /btw <question>", "info");
			} else if (ctx.mode === "tui") {
				await show(ctx, question);
			} else if (ctx.hasUI) {
				await notify(ctx, question);
			} else {
				process.stderr.write("/btw needs an interactive session.\n");
			}
		},
	});

	async function answer(
		ctx: ExtensionCommandContext,
		question: string,
		signal: AbortSignal,
		onText?: (text: string) => void,
	): Promise<string> {
		const reply = await ask(ctx, exchanges, question, signal, onText);
		record(reply);
		const text = answerOf(reply);
		if (!text) throw new Error(NO_ANSWER);
		exchanges.push({ question, answer: text, reply });
		exchanges.splice(0, exchanges.length - REMEMBERED);
		return text;
	}

	/** Counts in pi's footer and /session. */
	function record({ provider, model, usage }: AssistantMessage): void {
		pi.appendUsage({ kind: "lazyhand-btw", provider, model, usage });
	}

	async function show(ctx: ExtensionCommandContext, question: string): Promise<void> {
		const cards: Card[] = exchanges.map((e) => ({
			question: e.question,
			answer: e.answer,
			state: "answered",
		}));
		const stop = new AbortController();
		await ctx.ui.custom<void>(
			(tui, theme, _keybindings, done) => {
				if (question) {
					const card: Card = { question, answer: "", state: "asking" };
					cards.push(card);
					const update = (change: Partial<Card>) => {
						Object.assign(card, change);
						tui.requestRender();
					};
					answer(ctx, question, stop.signal, (text) => update({ answer: text })).then(
						(text) => update({ answer: text, state: "answered" }),
						(error) => update({ answer: messageOf(error), state: "failed" }),
					);
				}
				return new BtwOverlay(tui, theme, cards, done, () => {
					cards.splice(0, cards.length - 1);
					// The newest card may be unanswered, and then it is not among the exchanges.
					const isKept = cards[0]?.state === "answered";
					exchanges.splice(0, exchanges.length - (isKept ? 1 : 0));
				});
			},
			{ overlay: true, overlayOptions: { anchor: "bottom-center", width: "100%" } },
		);
		stop.abort();
	}

	/** For programs that drive pi over RPC, which have no panel. */
	async function notify(ctx: ExtensionCommandContext, question: string): Promise<void> {
		try {
			const text = question
				? await answer(ctx, question, new AbortController().signal)
				: (exchanges.at(-1)?.answer ?? "");
			ctx.ui.notify(text, "info");
		} catch (error) {
			ctx.ui.notify(messageOf(error), "error");
		}
	}
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
