/** MCP servers as files, in the real pi with a real local server. */
import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { beforeEach, expect, it } from "vitest";
import { usePi } from "./harness.ts";

const pi = usePi();
const { results, textOf } = pi;

const log = () =>
	existsSync(join(pi.dir, "log")) ? readFileSync(join(pi.dir, "log"), "utf8").trim().split("\n") : [];

/** Run commands as one bash call per command, and return what the model saw for each. */
async function bash(
	commands: (string | { bash: string; timeout: number })[],
	env: Record<string, string> = {},
) {
	pi.requests = [];
	pi.script = { task: [...commands.map((c) => (typeof c === "string" ? { bash: c } : c)), { say: "done" }] };
	await pi.run("task", env);
	return results(pi.requests.at(-1)).map((result) => result.replace(/\n\[meter\] .*$/, ""));
}

beforeEach(async () => {
	const mcpServers = {
		math: {
			command: process.execPath,
			args: [resolve("test/mcp-server.js")],
			env: { LOG: `\${TEST_DIR}/log` },
			toolExposure: { sec: "direct", "sec*": "hidden" },
		},
		broken: { command: "/no/such/program", description: "Never starts" },
		off: { command: "/no/such/program", enabled: false },
	};
	await writeFile(join(pi.dir, "mcp.json"), JSON.stringify({ mcpServers }));
	process.env.TEST_DIR = pi.dir;
});

it("lists servers in the prompt without starting them or declaring their tools", async () => {
	const [listing] = await bash(["ls $MCPFS $MCPFS/math"]);
	const system = textOf(pi.requests[0]?.messages[0]?.content);
	expect(system).toContain("- broken: Never starts");
	expect(system).toContain("$MCPFS/search <words>");
	expect(system).not.toContain("- off");
	expect(pi.requests[0]?.tools?.map((t) => t.function.name)).toEqual(["bash"]);
	expect(listing).toContain("connect");
	expect(listing).not.toContain("tools");
	expect(log()).toEqual([]);
});

it("starts a server once on first use, and remembers its tools for later sessions", async () => {
	const first = await bash([
		"$MCPFS/math/connect",
		"$MCPFS/math/tools/add --n 1 --n 2.5 --label total",
		"$MCPFS/math/tools/add '{\"n\":[4]}'",
	]);
	expect(first[0]).toContain("$MCPFS/math/tools/add  Add numbers.");
	expect(first[0]).not.toContain("secret");
	expect(first[1]).toMatch(/^total=3\.5\n/);
	expect(first[2]).toMatch(/^sum=4\n/);
	expect(pi.requests[0]?.tools?.map((t) => t.function.name)).toEqual(["bash"]);
	expect(log()).toEqual(["start", "call add", "call add"]);

	const [listing, help, file] = await bash([
		"ls $MCPFS/math/tools",
		"$MCPFS/math/tools/add --help",
		"cat $MCPFS/math/tools/add",
	]);
	expect(listing?.trim().split("\n")).toEqual(["%2E.%2F..%2Fescape", "add", "fail", "picture", "slow"]);
	expect(help).toContain("--n <number, repeatable> (required)  Numbers to add");
	expect(file).toContain("# $(touch pwned)");
	expect(log()).toHaveLength(3); // reading about tools started nothing
	expect(existsSync(join(pi.dir, "pwned"))).toBe(false);
});

it("searches servers it has not seen yet, and says which it could not", async () => {
	const [found] = await bash(["$MCPFS/search add numbers"]);
	expect(found).toContain("$MCPFS/math/tools/add  Add numbers.");
	expect(found).not.toContain("tools/fail");
	expect(found).toContain("Not searched: broken:");
});

it("reports mistakes and failures with a non-zero exit", async () => {
	const run = "$MCPFS/math/tools";
	const [, unknown, missing, failed, hostile] = await bash([
		"$MCPFS/math/connect >/dev/null",
		`${run}/add --x 1`,
		`${run}/add; echo "exit $?"`,
		`${run}/fail`,
		`${run}/%2E.%2F..%2Fescape`,
	]);
	expect(unknown).toContain("There is no option --x");
	expect(missing).toMatch(/Missing --n[\s\S]*Usage:[\s\S]*exit 1/);
	expect(failed).toContain("it broke");
	expect(failed).toContain("exited with code 1");
	expect(hostile?.trim()).toBe("ok");
	expect(log()).toEqual(["start", "call fail", "call ../../escape"]);
});

it("pipes, reads JSON from stdin, saves images, and serves resources", async () => {
	const [, piped, image, list, read] = await bash([
		"$MCPFS/math/connect >/dev/null",
		"echo '{\"n\":[1,2]}' | $MCPFS/math/tools/add - | tr a-z A-Z",
		"cat \"$($MCPFS/math/tools/picture | sed 's/Image saved to //')\"",
		"$MCPFS/math/resources",
		"$MCPFS/math/resources note://one",
	]);
	expect(piped?.trim()).toBe("SUM=3");
	expect(image?.trim()).toBe("hi");
	expect(list?.trim()).toBe("note://one  A note");
	expect(read?.trim()).toBe("note text");
});

it("cancels a call whose command times out, and cleans up afterwards", async () => {
	const [, root, , after] = await bash([
		"$MCPFS/math/connect >/dev/null",
		"echo $MCPFS",
		{ bash: "$MCPFS/math/tools/slow", timeout: 1 },
		"sleep 0.3; $MCPFS/math/tools/add --n 1",
	]);
	expect(after?.trim()).toBe("sum=1");
	expect(log()).toEqual(["start", "cancelled", "call add"]);
	expect(existsSync(root?.trim() ?? "")).toBe(false);
});
