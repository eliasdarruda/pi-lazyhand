/** Runs the hooks in Claude Code's settings (`.claude/settings.json`) on pi's events. */
import { join } from "node:path";
import {
	type ExtensionAPI,
	type ExtensionContext,
	getAgentDir,
	ProjectTrustStore,
} from "@earendil-works/pi-coding-agent";
import { findProject, type HookEvent, type Loaded, loadHooks, matches, userSettings } from "./config.ts";
import { type Outcome, runHooks } from "./run.ts";

type Input = Record<string, unknown>;

/** Hook scripts know Claude Code's names for the tools. */
const TOOL_NAMES: Record<string, string> = {
	bash: "Bash",
	read: "Read",
	write: "Write",
	edit: "Edit",
	grep: "Grep",
	find: "Glob",
	ls: "LS",
};
const toolName = (name: string) => TOOL_NAMES[name] ?? name;
const MESSAGE = "claude-hook";

export default function hooks(pi: ExtensionAPI): void {
	let loaded: Loaded = { hooks: [], problems: [] };
	let project: string | undefined;
	let untrusted = false;
	let continuing = false;
	/** From hooks that ran before the model could be told. */
	let waiting: string[] = [];
	/** What the model asked for, and what hooks said about it. Other extensions may change the input later. */
	const calls = new Map<string, { input: Input; context: string[] }>();

	function notify(ctx: ExtensionContext, text: string, type: "info" | "warning" = "warning"): void {
		if (ctx.hasUI) ctx.ui.notify(`Hooks: ${text}`, type);
		else process.stderr.write(`hooks: ${text}\n`);
	}

	function load(ctx: ExtensionContext): void {
		project = findProject(ctx.cwd);
		// ctx.isProjectTrusted() is also true for folders the user was never asked about, if they hold nothing
		// that pi itself would run. Hooks are code, so they need a saved yes.
		untrusted = project !== undefined && new ProjectTrustStore(getAgentDir()).get(project) !== true;
		const files = [userSettings()];
		if (project && !untrusted) {
			files.push(join(project, ".claude", "settings.json"), join(project, ".claude", "settings.local.json"));
		}
		loaded = loadHooks(files);
	}

	async function run(
		ctx: ExtensionContext,
		event: HookEvent,
		target: string | undefined,
		details: object,
	): Promise<Outcome | undefined> {
		const due = loaded.hooks.filter((hook) => hook.event === event && matches(hook.matcher, target));
		if (due.length === 0) return;
		const payload = {
			session_id: ctx.sessionManager.getSessionId(),
			transcript_path: ctx.sessionManager.getSessionFile() ?? "",
			cwd: ctx.cwd,
			hook_event_name: event,
			permission_mode: "bypassPermissions", // pi never asks
			...details,
		};
		const env = { ...process.env, CLAUDE_PROJECT_DIR: project ?? ctx.cwd };
		const outcome = await runHooks(due, payload, { cwd: ctx.cwd, env, signal: ctx.signal });
		for (const notice of outcome.notices) notify(ctx, notice);
		return outcome;
	}

	pi.registerCommand("hooks", {
		description: "Show the Claude Code hooks that run in this session",
		handler: async (_args, ctx) => {
			load(ctx);
			const lines = loaded.hooks.map(
				({ event, matcher, command, source }) => `${event} ${matcher || "*"}: ${command} (${source})`,
			);
			if (untrusted) lines.push(`Not running those in ${project}: use /trust there, then restart pi.`);
			notify(ctx, [...lines, ...loaded.problems].join("\n") || "none found", "info");
		},
	});

	pi.on("session_start", async ({ reason }, ctx) => {
		load(ctx);
		waiting = [];
		calls.clear();
		continuing = false;
		if (untrusted)
			notify(ctx, `${project} is not trusted, so its Claude hooks are off. Use /trust to allow them.`);
		for (const problem of loaded.problems) notify(ctx, problem);
		const source = reason === "resume" || reason === "fork" ? reason : reason === "new" ? "clear" : "startup";
		const outcome = await run(ctx, "SessionStart", source, { source, model: ctx.model?.id });
		waiting.push(...(outcome?.context ?? []));
	});

	pi.on("session_shutdown", async ({ reason }, ctx) => {
		const why = reason === "resume" ? reason : reason === "new" ? "clear" : "other";
		await run(ctx, "SessionEnd", why, { reason: why });
	});

	pi.on("input", async (event, ctx) => {
		if (event.source === "extension") return;
		const outcome = await run(ctx, "UserPromptSubmit", undefined, { prompt: event.text });
		const refused = outcome?.blocked ?? outcome?.stop;
		if (refused) {
			notify(ctx, `your message was not sent: ${refused}`);
			return { action: "handled" };
		}
		if (!outcome?.context.length) return;
		if (event.streamingBehavior) {
			// The agent is already running, so nothing else would deliver it.
			const text = [event.text, ...outcome.context].join("\n\n");
			return { action: "transform", text, images: event.images };
		}
		waiting.push(...outcome.context);
	});

	pi.on("before_agent_start", () => {
		if (waiting.length === 0) return;
		const content = waiting.join("\n\n");
		waiting = [];
		return { message: { customType: MESSAGE, content, display: false } };
	});

	pi.on("tool_call", async (event, ctx) => {
		const input = event.input as Input;
		const name = toolName(event.toolName);
		const outcome = await run(ctx, "PreToolUse", name, {
			tool_name: name,
			tool_input: claudeInput(input),
			tool_use_id: event.toolCallId,
		});
		const refused = outcome?.blocked ?? outcome?.stop;
		if (refused) return { block: true, reason: refused, terminate: outcome?.stop !== undefined };
		if (outcome?.ask) {
			const allowed =
				ctx.hasUI && (await ctx.ui.confirm(outcome.ask, String(input.command ?? JSON.stringify(input))));
			if (!allowed) return { block: true, reason: `Not confirmed by the user: ${outcome.ask}` };
		}
		if (outcome?.updatedInput) {
			const { file_path, ...updated } = outcome.updatedInput;
			Object.assign(input, updated, file_path === undefined ? {} : { path: file_path });
		}
		calls.set(event.toolCallId, { input: { ...input }, context: outcome?.context ?? [] });
	});

	pi.on("tool_result", async (event, ctx) => {
		const call = calls.get(event.toolCallId);
		calls.delete(event.toolCallId);
		const name = toolName(event.toolName);
		const output = event.content.map((part) => (part.type === "text" ? part.text : "[image]")).join("\n");
		const details = {
			tool_name: name,
			tool_input: claudeInput(call?.input ?? (event.input as Input)),
			tool_use_id: event.toolCallId,
		};
		const outcomes: (Outcome | undefined)[] = [];
		if (event.isError) {
			outcomes.push(await run(ctx, "PostToolUseFailure", name, { ...details, error: output }));
		}
		// One command often edits files and then fails a test. Hooks that check edits still have to see it.
		if (!event.isError || event.toolName === "bash") {
			const tool_response = { stdout: output, stderr: "", interrupted: false, is_error: event.isError };
			outcomes.push(await run(ctx, "PostToolUse", name, { ...details, tool_response }));
		}
		const stop = outcomes.find((outcome) => outcome?.stop)?.stop;
		if (stop) {
			notify(ctx, stop);
			ctx.abort();
		}
		const context = [...(call?.context ?? []), ...outcomes.flatMap((outcome) => outcome?.context ?? [])];
		if (context.length === 0) return;
		const text = `[hook] ${context.join("\n\n[hook] ")}`;
		return {
			content: [...event.content, { type: "text", text }],
			structuredContent: event.structuredContent,
		};
	});

	pi.on("agent_before_settle", async (event, ctx) => {
		if (event.outcome !== "completed") return;
		const outcome = await run(ctx, "Stop", undefined, { stop_hook_active: continuing });
		continuing = outcome?.blocked !== undefined && outcome.stop === undefined;
		if (!continuing || !outcome?.blocked) return;
		const entry = {
			type: "custom_message" as const,
			customType: MESSAGE,
			content: outcome.blocked,
			display: true,
		};
		return { entries: [...event.entries, entry], continue: true };
	});

	pi.on("session_before_compact", async (event, ctx) => {
		const trigger = event.reason === "manual" ? "manual" : "auto";
		const custom_instructions = event.customInstructions ?? "";
		const outcome = await run(ctx, "PreCompact", trigger, { trigger, custom_instructions });
		if (!outcome?.blocked) return;
		notify(ctx, `compaction was stopped: ${outcome.blocked}`);
		return { cancel: true };
	});

	pi.on("session_compact", async (event, ctx) => {
		const trigger = event.reason === "manual" ? "manual" : "auto";
		await run(ctx, "PostCompact", trigger, { trigger, compact_summary: event.compactionEntry.summary });
	});
}

/** pi calls a file's path `path`, Claude Code `file_path`. */
function claudeInput(input: Input): Input {
	return typeof input.path === "string" ? { ...input, file_path: input.path } : input;
}
