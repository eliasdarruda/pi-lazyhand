/** The extension in the real pi. */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { usePi } from "./harness.ts";

const pi = usePi();
const { command, prompted, results, textOf } = pi;

it("gives the model bash, our prompt and a meter", async () => {
	pi.script = { solo: [{ bash: "echo out" }, { say: "done" }] };
	await pi.run("solo");
	expect(pi.requests[0]?.tools?.map((t) => t.function.name)).toEqual(["bash"]);
	expect(textOf(pi.requests[0]?.messages[0]?.content)).toContain("Available tools: bash.");
	expect(results(pi.requests[1])[0]).toMatch(
		/^out\n[\s\S]*\[meter\] turn 1 · .*1\.0k tokens, 0% cached · \$0\.10/,
	);
});

it("adds a nested run's usage to its parent", async () => {
	pi.script = {
		parent: [{ bash: command("nested") }, { say: "all done" }],
		nested: [{ bash: "echo depth=$LAZYHAND_DEPTH" }, { say: "pong" }],
	};
	const { stdout, stderr } = await pi.run("parent");

	expect(prompted("nested")[0]?.tools?.map((t) => t.function.name)).toEqual(["bash"]);
	expect(results(prompted("nested")[1])[0]).toContain("depth=2");
	const seen = results(prompted("parent")[1])[0];
	expect(seen).toContain("pong");
	expect(seen).toContain("[nested run] 2 turns · 2.0k tokens · $0.20");
	expect(seen).toContain("$0.30 · 1 nested run, own share $0.10");
	expect(seen).not.toContain("[lazyhand:report]");
	expect(stdout.trim()).toBe("all done"); // a run nobody nested keeps its output clean
	expect(stderr).not.toContain("[lazyhand:report]");
});

it("refuses tool calls when a limit is mistyped", async () => {
	pi.script = { solo: [{ bash: "echo ran" }, { say: "stopped" }] };
	const { stderr } = await pi.run("solo", { LAZYHAND_MAX_DEPTH: "two" });
	expect(results(pi.requests[1])[0]).toContain('LAZYHAND_MAX_DEPTH="two" is not a whole number');
	expect(stderr).toContain("LAZYHAND_MAX_DEPTH");
});

it("gives way to tools and a prompt the user chose", async () => {
	pi.script = { solo: [{ say: "done" }] };
	await pi.run("solo", {}, "--tools read,grep");
	await pi.run("solo", {}, "--system-prompt custom-words");
	await pi.run("solo", { LAZYHAND_TOOLS: "+read" });
	const [chosen, custom, added] = pi.requests.map((request) => ({
		tools: request.tools?.map((t) => t.function.name),
		system: textOf(request.messages[0]?.content),
	}));
	expect(chosen?.tools).toEqual(["read", "grep"]);
	expect(chosen?.system).not.toContain("Use the shell");
	expect(custom?.tools).toEqual(["bash"]);
	expect(custom?.system).toContain("custom-words");
	expect(custom?.system).not.toContain("Use the shell");
	expect(added?.tools).toEqual(["read", "bash"]);
});

it("keeps tools that other extensions add", async () => {
	await writeFile(
		join(pi.dir, "other.ts"),
		`export default (pi) => pi.registerTool({ name: "todo", label: "Todo", description: "d",
			parameters: { type: "object", properties: {} }, execute: async () => ({ content: [] }) });`,
	);
	pi.script = { solo: [{ say: "done" }] };
	await pi.run("solo", {}, "-e ./other.ts");
	expect(pi.requests[0]?.tools?.map((t) => t.function.name)).toEqual(["bash", "todo"]);
});
