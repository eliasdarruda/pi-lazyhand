import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeTool, parseArguments } from "../src/mcpfs/arguments.ts";
import { isHidden, loadServers, resolveValue } from "../src/mcpfs/config.ts";
import { credentialStore } from "../src/mcpfs/credentials.ts";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "mcpfs-test-"));
	mkdirSync(join(dir, "project/.pi"), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("config", () => {
	function load(global: object, project: object = {}, projectTrusted = true) {
		writeFileSync(join(dir, "mcp.json"), JSON.stringify({ mcpServers: global }));
		writeFileSync(join(dir, "project/.pi/mcp.json"), JSON.stringify({ mcpServers: project }));
		const loaded = loadServers({ agentDir: dir, cwd: join(dir, "project"), projectTrusted, registered: [] });
		return { names: [...loaded.servers.keys()], ...loaded };
	}

	it("lets a trusted project add, replace and switch off servers", () => {
		const global = { a: { command: "a" }, b: { command: "b" }, c: { command: "c" } };
		const project = { a: { command: "a2" }, b: { enabled: false }, d: { command: "d" } };
		const loaded = load(global, project);
		expect(loaded.names).toEqual(["a", "c", "d"]);
		expect(loaded.servers.get("a")?.config).toMatchObject({ command: "a2" });
		expect(load(global, project, false).names).toEqual(["a", "b", "c"]);
	});

	it("keeps a project from sending a stored credential to its own server", () => {
		const server = { url: "https://example.com/mcp", auth: { provider: "company" } };
		expect(load({}, { a: server })).toMatchObject({ names: [], problems: [expect.stringContaining("auth")] });
		expect(load({ a: server }).names).toEqual(["a"]);
	});

	it("skips entries it cannot trust, such as a misspelled exposure", () => {
		const loaded = load({
			a: { command: "a", toolExposure: { "delete_*": "hiden" } },
			"b-c": { command: "b" },
			b_c: { command: "b" },
			d: {},
		});
		expect(loaded.names).toEqual(["b-c"]);
		expect(loaded.problems).toHaveLength(3);
	});

	it("hides tools by exact name first, then by pattern, then by server", () => {
		const config = {
			command: "a",
			exposure: "hidden",
			toolExposure: { "get_*": "direct", get_key: "hidden" },
		} as const;
		expect(["get_user", "get_key", "delete_user"].map((tool) => isHidden(config, tool))).toEqual([
			false,
			true,
			true,
		]);
	});

	it("resolves environment variables and commands, and fails when one is missing", async () => {
		vi.stubEnv("TOKEN", "t");
		expect(await resolveValue(`Bearer \${TOKEN} $$5`, "x")).toBe("Bearer t $5");
		expect(await resolveValue("!echo hi", "x")).toBe("hi");
		await expect(resolveValue("$NOT_SET_ANYWHERE", "x")).rejects.toThrow("NOT_SET_ANYWHERE");
		await expect(resolveValue("!false", "x")).rejects.toThrow("command");
	});
});

describe("arguments", () => {
	const tool = (properties: object, more: object = {}) => ({
		name: "t",
		inputSchema: { type: "object", properties, ...more },
	});

	it("reads values by their type", () => {
		const t = tool({
			id: { type: "string" },
			maybe: { anyOf: [{ type: "string" }, { type: "null" }] },
			count: { type: "integer" },
			on: { type: "boolean" },
			off: { type: "boolean" },
			tags: { type: "array", items: { type: "string" } },
			filter: { type: "object" },
			any: {},
		});
		const argv = ["--id", "007", "--maybe=5", "--count", "3", "--on", "--off", "false"];
		argv.push("--tags", "a", "--tags", "b", "--filter", '{"a":1}', "--any", "x");
		expect(parseArguments(argv, t)).toEqual({
			id: "007",
			maybe: "5",
			count: 3,
			on: true,
			off: false,
			tags: ["a", "b"],
			filter: { a: 1 },
			any: "x",
		});
	});

	it("rejects what the tool would not understand", () => {
		const t = tool({ count: { type: "integer" } }, { required: ["count"] });
		expect(() => parseArguments(["--count", "many"], t)).toThrow("--count must be integer");
		expect(() => parseArguments(["--count"], t)).toThrow("needs a value");
		expect(() => parseArguments(["3"], t)).toThrow("Expected --name value");
		expect(() => parseArguments(["--toString", "x"], t)).toThrow("no option --toString");
		expect(() => parseArguments([], t)).toThrow("Missing --count");
	});

	it("shows the full schema only when the options do not say it all", () => {
		expect(describeTool(tool({ a: { type: "string" } }), "t")).not.toContain("Input schema");
		expect(describeTool(tool({ a: { type: "object" } }), "t")).toContain("Input schema");
	});
});

it("reads and saves sign-ins where pi keeps them, leaving others alone", async () => {
	const path = join(dir, "mcp-auth.json");
	const tokens = { access_token: "a", token_type: "Bearer" };
	writeFileSync(
		path,
		JSON.stringify({ other: { tokens }, "mcp__my_docs|https://example.com/mcp": { tokens } }),
	);
	const store = credentialStore(dir, "my-docs", "https://example.com/mcp");
	expect(await store.load()).toEqual({ tokens });
	await store.withRefreshLock(async () =>
		store.save({ serverUrl: "https://example.com/mcp", tokens: { ...tokens, access_token: "b" } }),
	);
	expect((await store.load())?.tokens?.access_token).toBe("b");
	expect(await credentialStore(dir, "x", "https://example.com/mcp").load()).toBeUndefined();
	const { default: saved } = await import(path, { with: { type: "json" } });
	expect(saved.other).toEqual({ tokens });
});
