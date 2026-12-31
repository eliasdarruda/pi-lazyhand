/** Slow cases, in their own file because files run in parallel. */
import { expect, it } from "vitest";
import { usePi } from "./harness.ts";

const pi = usePi();
const { command, prompted, results } = pi;

it("still counts a nested run that is killed by a timeout", async () => {
	pi.script = {
		parent: [{ bash: command("nested"), timeout: 8 }, { say: "all done" }],
		nested: [{ bash: "sleep 60" }],
	};
	await pi.run("parent");
	expect(results(prompted("parent")[1])[0]).toContain(
		"[nested run] 1 turn · 1.0k tokens · $0.10 · did not finish",
	);
});

it("does not count requests the provider turned away as turns", async () => {
	pi.script = { solo: [{ bash: "echo out" }, { say: "done" }] };
	pi.overloaded = 1;
	await pi.run("solo");
	expect(pi.overloaded).toBe(0);
	expect(results(pi.requests[1])[0]).toContain("[meter] turn 1 ·");
});
