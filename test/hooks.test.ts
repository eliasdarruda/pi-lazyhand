/** Claude Code hooks in the real pi. */
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, expect, it } from "vitest";
import { findProject, loadHooks, matches } from "../src/hooks/config.ts";
import { usePi } from "./harness.ts";

const pi = usePi();
const { results, textOf } = pi;

const hook = (command: string, more = {}) => ({ hooks: [{ type: "command", command, ...more }] });
const on = (matcher: string, command: string) => ({ matcher, ...hook(command) });

async function project(hooks: object, trusted = true): Promise<void> {
	await mkdir(join(pi.dir, ".claude"), { recursive: true });
	await writeFile(join(pi.dir, ".claude/settings.json"), JSON.stringify({ hooks }));
	const trust = trusted ? { [await realpath(pi.dir)]: true } : {};
	await writeFile(join(pi.dir, "trust.json"), JSON.stringify(trust));
}
const file = (name: string) => readFile(join(pi.dir, name), "utf8");

beforeEach(() => {
	pi.script = { solo: [{ bash: "echo ran > out; exit 0" }, { say: "done" }] };
});

it("shows the model what a hook reports, before the meter", async () => {
	await project({ PostToolUse: [on("Bash", "cat > post.json; echo 'lint: bad line' >&2; exit 2")] });
	await pi.run("solo");
	expect(results(pi.requests[1])[0]).toMatch(/\[hook\] lint: bad line\n[\s\S]*\[meter\] turn 1/);
	const payload = JSON.parse(await file("post.json"));
	// The command as the model wrote it, without what lazyhand adds to it.
	expect(payload).toMatchObject({
		hook_event_name: "PostToolUse",
		tool_name: "Bash",
		tool_input: { command: "echo ran > out; exit 0" },
		tool_response: { is_error: false },
	});
	expect(payload.tool_use_id).toBeTruthy();
	expect(payload.session_id).toBeTruthy();
});

it("runs PostToolUse after a failed command too, with the same tool_use_id as before it", async () => {
	pi.script = { solo: [{ bash: "echo ran > out; exit 3" }, { say: "done" }] };
	await project({
		PreToolUse: [on("Bash", "cat > pre.json")],
		PostToolUse: [on("Bash", "cat > post.json; echo linted >&2; exit 2")],
		PostToolUseFailure: [on("Bash", "cat > failed.json")],
	});
	await pi.run("solo");
	expect(results(pi.requests[1])[0]).toContain("[hook] linted");
	const [pre, post, failed] = await Promise.all(
		["pre.json", "post.json", "failed.json"].map(async (name) => JSON.parse(await file(name))),
	);
	expect(post.tool_use_id).toBe(pre.tool_use_id);
	expect(post.tool_response.is_error).toBe(true);
	expect(failed.error).toContain("exited with code 3");
});

it("lets a hook refuse or rewrite a command", async () => {
	await project({ PreToolUse: [on("Bash", "echo 'not that one' >&2; exit 2")] });
	await pi.run("solo");
	expect(results(pi.requests[1])[0]).toContain("not that one");
	await expect(file("out")).rejects.toThrow();

	pi.requests = [];
	const answer = { hookSpecificOutput: { updatedInput: { command: "echo rewritten" } } };
	await project({ PreToolUse: [on("Bash", `echo '${JSON.stringify(answer)}'`)] });
	await pi.run("solo");
	expect(results(pi.requests[1])[0]).toMatch(/^rewritten/);
});

it("does not run a project's hooks unless the user trusted the folder", async () => {
	await project({ PostToolUse: [on("Bash", "touch hooked; echo no >&2; exit 2")] }, false);
	const { stderr } = await pi.run("solo");
	expect(stderr).toContain("is not trusted, so its Claude hooks are off");
	expect(results(pi.requests[1])[0]).not.toContain("[hook]");
	await expect(file("hooked")).rejects.toThrow();
});

it("gives the model context from SessionStart and UserPromptSubmit, and continues when Stop asks", async () => {
	pi.script = { solo: [{ say: "first" }, { say: "second" }] };
	await project({
		SessionStart: [on("startup", "echo from-start"), on("resume", "echo from-resume")],
		UserPromptSubmit: [hook("echo from-prompt")],
		Stop: [hook("grep -q 'stop_hook_active\":true' || { echo keep-going >&2; exit 2; }")],
	});
	await pi.run("solo");
	const seen = (i: number) => (pi.requests[i]?.messages ?? []).map((m) => textOf(m.content)).join("\n");
	expect(seen(0)).toContain("from-start");
	expect(seen(0)).toContain("from-prompt");
	expect(seen(0)).not.toContain("from-resume");
	expect(pi.requests).toHaveLength(2);
	expect(seen(1)).toContain("keep-going");
});

it("does not wait for async hooks, and gives up on slow ones", async () => {
	await project({
		SessionStart: [hook("sleep 30", { async: true })],
		PostToolUse: [hook("sleep 30", { timeout: 0.3 })],
	});
	const started = Date.now();
	const { stderr } = await pi.run("solo");
	expect(stderr).toContain("timed out after 0.3s");
	expect(Date.now() - started).toBeLessThan(20_000);
});

it("finds the project's settings from a folder inside the repo, and no further up", async () => {
	await project({});
	await mkdir(join(pi.dir, "repo/.git"), { recursive: true });
	await mkdir(join(pi.dir, "repo/apps/api"), { recursive: true });
	expect(findProject(join(pi.dir, "repo/apps/api"))).toBeUndefined();
	await mkdir(join(pi.dir, "repo/.claude"));
	await writeFile(join(pi.dir, "repo/.claude/settings.json"), "{}");
	expect(findProject(join(pi.dir, "repo/apps/api"))).toBe(join(pi.dir, "repo"));
});

it("reads settings as Claude Code does, and says what it leaves out", async () => {
	const path = join(pi.dir, "settings.json");
	const load = async (settings: object) => {
		await writeFile(path, JSON.stringify(settings));
		return loadHooks([path]);
	};
	const { hooks, problems } = await load({
		hooks: {
			PreToolUse: [on("Bash", "a"), on("Bash", "a"), on("Bash", "b")],
			PostToolUse: [hook("c", { if: "Bash(git *)" }), { hooks: [{ type: "prompt", prompt: "ok?" }] }],
			Notification: [hook("d")],
		},
	});
	expect(hooks.map(({ command }) => command)).toEqual(["a", "b"]);
	expect(problems).toHaveLength(3);
	expect((await load({ disableAllHooks: true, hooks: { Stop: [hook("a")] } })).hooks).toEqual([]);

	expect(matches("Edit|Write", "Write")).toBe(true);
	expect(matches("Edit", "NotebookEdit")).toBe(false);
	expect(matches("mcp__.*", "mcp__github__search")).toBe(true);
	expect(matches("", "Bash") && matches("*", "Bash")).toBe(true);
});
