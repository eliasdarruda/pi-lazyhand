/** The panel that shows side questions. Keys are the same as in Claude Code. */
import { copyToClipboard, getMarkdownTheme, type Theme } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	type KeyId,
	Markdown,
	matchesKey,
	type TUI,
	truncateToWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

/** What the panel shows: an answered question, or the one being asked. */
export interface Card {
	question: string;
	answer: string;
	state: "asking" | "answered" | "failed";
}

const LISTED = 5;
const KEYS = {
	close: ["space", "enter", "escape", "ctrl+c"],
	up: ["up"],
	down: ["down"],
	older: ["shift+left", "[", "shift+tab"],
	newer: ["shift+right", "]", "tab"],
	copy: ["c"],
	clear: ["x"],
} satisfies Record<string, KeyId[]>;

export class BtwOverlay implements Component {
	private readonly tui: TUI;
	private readonly theme: Theme;
	private readonly cards: Card[];
	private readonly close: () => void;
	private readonly onClear: () => void;
	private shown: number;
	private top = 0;
	private lastTop = 0;
	private note = "";

	/** `cards` is oldest first. The owner changes it and asks for a render. */
	constructor(tui: TUI, theme: Theme, cards: Card[], close: () => void, onClear: () => void) {
		this.tui = tui;
		this.theme = theme;
		this.cards = cards;
		this.close = close;
		this.onClear = onClear;
		this.shown = cards.length - 1;
	}

	invalidate(): void {}

	handleInput(data: string): void {
		const pressed = (keys: KeyId[]) => keys.some((key) => matchesKey(data, key));
		this.note = "";
		if (pressed(KEYS.close)) this.close();
		else if (pressed(KEYS.up)) this.top = Math.max(0, this.top - 1);
		else if (pressed(KEYS.down)) this.top = Math.min(this.lastTop, this.top + 1);
		else if (pressed(KEYS.older)) this.show(this.shown - 1);
		else if (pressed(KEYS.newer)) this.show(this.shown + 1);
		else if (pressed(KEYS.copy)) this.copy();
		else if (pressed(KEYS.clear)) {
			this.onClear();
			this.show(this.cards.length - 1);
		}
		this.tui.requestRender();
	}

	private show(index: number): void {
		this.shown = Math.max(0, Math.min(this.cards.length - 1, index));
		this.top = 0;
	}

	private copy(): void {
		const card = this.cards[this.shown];
		if (card?.state !== "answered") return;
		copyToClipboard(card.answer).then(
			() => this.say("copied"),
			() => this.say("could not copy"),
		);
	}

	private say(note: string): void {
		this.note = note;
		this.tui.requestRender();
	}

	render(width: number): string[] {
		const { theme, cards } = this;
		const card = cards[this.shown];
		if (!card) return [];
		const dim = (text: string) => theme.fg("dim", text);
		const rule = theme.fg("accent", "─".repeat(width));
		const oneLine = (text: string) => truncateToWidth(text.replace(/\s+/g, " "), width - 2);

		const earlier = cards.slice(0, this.shown);
		const listed = earlier.slice(-LISTED).map(({ question }) => dim(` ${oneLine(`/btw ${question}`)}`));
		if (earlier.length > LISTED) listed.unshift(dim(` ${earlier.length - LISTED} older`));
		const question = wrapTextWithAnsi(`${theme.fg("accent", "/btw")} ${card.question}`, width - 2).slice(
			0,
			4,
		);
		const head = [rule, ...listed, ...question.map((line) => ` ${line}`), ""];

		const body = this.body(card, width);
		// Leaves some of the conversation in view.
		const room = Math.max(3, Math.floor(this.tui.terminal.rows * 0.7) - head.length - 3);
		this.lastTop = Math.max(0, body.length - room);
		this.top = Math.min(this.top, this.lastTop);
		const visible = body.slice(this.top, this.top + room);

		const hints = [
			card.state === "asking" ? "esc cancel" : "esc close",
			this.lastTop > 0 && `↑↓ scroll ${this.top + visible.length}/${body.length}`,
			cards.length > 1 && `[ ] ${this.shown + 1} of ${cards.length}`,
			card.state === "answered" && "c copy",
			cards.length > 1 && "x clear",
			this.note,
		].filter(Boolean);
		return [...head, ...visible, "", dim(` ${oneLine(hints.join(" · "))}`), rule];
	}

	private body({ answer, state }: Card, width: number): readonly string[] {
		if (state === "failed") {
			return wrapTextWithAnsi(this.theme.fg("error", answer), width - 2).map((line) => ` ${line}`);
		}
		if (!answer) return [this.theme.fg("muted", " Answering…")];
		return new Markdown(answer, 1, 0, getMarkdownTheme()).render(width);
	}
}
