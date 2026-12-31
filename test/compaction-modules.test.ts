import { describe, expect, it } from "vitest";
import { type Item, keptUserMessages, trimNewestOutputs } from "../src/compaction/checkpoint.ts";

const user = (...content: Item[]): Item => ({ role: "user", content });
const text = (value: string): Item => ({ type: "input_text", text: value });
const image: Item = { type: "input_image", image_url: "data:image/png;base64,AAAA" };

describe("keptUserMessages", () => {
	it("keeps user messages and their images in order, and nothing else", () => {
		const first = user(text("first"), image);
		const answer = { type: "message", role: "assistant", content: [{ type: "output_text", text: "answer" }] };
		expect(
			keptUserMessages([{ role: "developer", content: "prompt" }, first, answer, user(text("last"))]),
		).toEqual([first, user(text("last"))]);
	});

	it("keeps 64k tokens, newest first, and cuts the middle out of the message that does not fit", () => {
		const long = `START${"a".repeat(300_000)}END`;
		const kept = keptUserMessages([user(text("oldest")), user(text(long)), user(text("newest"))]);
		expect(kept).toHaveLength(2);
		const cut = JSON.parse(JSON.stringify(kept))[0].content[0].text as string;
		expect(cut).toMatch(/^STARTa+…\d+ tokens truncated…a+END$/);
		expect(cut.length).toBeLessThan(256_100);
	});

	it("does not break characters when it cuts", () => {
		const [kept] = keptUserMessages([user(text("€".repeat(200_000)))]);
		expect(JSON.stringify(kept)).not.toContain("\uFFFD");
	});
});

it("trims only the newest tool outputs", () => {
	const output = (value: string): Item => ({ type: "function_call_output", call_id: value, output: value });
	const trimmed = trimNewestOutputs([output("old"), user(text("hi")), output("big"), output("bigger")]);
	expect(trimmed[0]?.output).toBe("old");
	expect(trimmed.slice(2).map((item) => String(item.output).slice(0, 9))).toEqual(["[Removed:", "[Removed:"]);
});
