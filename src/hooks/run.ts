/** Runs hook commands and reads their answers: exit code 2, or JSON on stdout. */
import { spawn } from "node:child_process";
import type { Hook, HookEvent } from "./config.ts";

export interface Outcome {
	/** Why a hook refused, when it did. */
	blocked?: string;
	/** Why a hook wants the user to confirm. */
	ask?: string;
	/** A hook wants the agent to stop altogether. */
	stop?: string;
	/** For the model. */
	context: string[];
	/** For the user. */
	notices: string[];
	updatedInput?: Record<string, unknown>;
}

interface Result {
	code: number;
	stdout: string;
	stderr: string;
	timedOut: boolean;
}

export interface Where {
	cwd: string;
	env: NodeJS.ProcessEnv;
	signal?: AbortSignal;
}

function runHook(hook: Hook, input: string, { cwd, env, signal }: Where): Promise<Result> {
	return new Promise((resolve) => {
		const result: Result = { code: 1, stdout: "", stderr: "", timedOut: false };
		const output = hook.async ? "ignore" : "pipe";
		const child = spawn(hook.command, hook.args ?? [], {
			cwd,
			env,
			shell: hook.args ? false : "/bin/bash",
			detached: true, // its own process group, so that a timeout also ends what it started
			stdio: ["pipe", output, output],
		});
		const kill = () => {
			try {
				if (child.pid) process.kill(-child.pid, "SIGKILL");
			} catch {
				// It has already ended.
			}
		};
		const timer = setTimeout(() => {
			result.timedOut = true;
			kill();
		}, hook.timeoutMs);
		const done = () => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", kill);
			resolve(result);
		};
		child.stdout?.setEncoding("utf8").on("data", (text: string) => {
			result.stdout += text;
		});
		child.stderr?.setEncoding("utf8").on("data", (text: string) => {
			result.stderr += text;
		});
		child.on("error", (error) => {
			result.stderr += error.message;
			done();
		});
		child.on("close", done);
		child.on("exit", (code) => {
			result.code = code ?? 1;
			clearTimeout(timer);
			// Something it left running may still hold its output open.
			setTimeout(done, 500).unref();
		});
		child.stdin?.on("error", () => {}); // it may not read its input
		child.stdin?.end(input);
		if (hook.async) {
			timer.unref();
			child.unref();
			resolve({ ...result, code: 0 });
			return;
		}
		signal?.addEventListener("abort", kill, { once: true });
		if (signal?.aborted) kill();
	});
}

/** Hooks for the same event run at the same time. */
export async function runHooks(hooks: Hook[], payload: object, where: Where): Promise<Outcome> {
	const input = JSON.stringify(payload);
	const results = await Promise.all(hooks.map((hook) => runHook(hook, input, where)));
	const outcome: Outcome = { context: [], notices: [] };
	results.forEach((result, i) => {
		const hook = hooks[i] as Hook;
		if (!where.signal?.aborted) read(hook, result, outcome);
	});
	return outcome;
}

const AFTER_TOOL: HookEvent[] = ["PostToolUse", "PostToolUseFailure"];
const CAN_BLOCK: HookEvent[] = ["PreToolUse", "UserPromptSubmit", "Stop", "PreCompact"];
const STDOUT_IS_CONTEXT: HookEvent[] = ["SessionStart", "UserPromptSubmit"];

function read(hook: Hook, { code, stdout, stderr, timedOut }: Result, outcome: Outcome): void {
	const { event } = hook;
	const name = `${event} hook \`${hook.command.slice(0, 80)}\``;
	const text = stderr.trim();
	const object = (reason: string) => {
		if (AFTER_TOOL.includes(event))
			outcome.context.push(reason); // the tool has already run
		else if (CAN_BLOCK.includes(event)) outcome.blocked ??= reason;
		else outcome.notices.push(reason);
	};
	if (timedOut) {
		outcome.notices.push(`${name} timed out after ${hook.timeoutMs / 1000}s`);
		return;
	}
	if (code === 2) object(text || `${name} refused`);
	else if (code !== 0) outcome.notices.push(`${name} failed with exit code ${code}${text && `: ${text}`}`);
	if (code !== 0) return;

	const answer = parse(stdout);
	if (!answer) {
		if (stdout.trim() && STDOUT_IS_CONTEXT.includes(event)) outcome.context.push(stdout.trim());
		return;
	}
	const { decision, reason, systemMessage, stopReason, hookSpecificOutput: more } = answer;
	if (systemMessage) outcome.notices.push(systemMessage);
	if (answer.continue === false) outcome.stop ??= stopReason || `${name} stopped the agent`;
	if (decision === "block") object(reason || `${name} refused`);
	const why = more?.permissionDecisionReason;
	if (more?.permissionDecision === "deny") object(why || `${name} refused`);
	if (more?.permissionDecision === "ask") outcome.ask ??= why || `${name} asks you to confirm`;
	if (more?.additionalContext) outcome.context.push(more.additionalContext);
	if (more?.updatedInput) outcome.updatedInput = more.updatedInput;
}

interface Answer {
	continue?: boolean;
	stopReason?: string;
	systemMessage?: string;
	decision?: string;
	reason?: string;
	hookSpecificOutput?: {
		permissionDecision?: string;
		permissionDecisionReason?: string;
		additionalContext?: string;
		updatedInput?: Record<string, unknown>;
	};
}

function parse(stdout: string): Answer | undefined {
	if (!stdout.trim().startsWith("{")) return;
	try {
		return JSON.parse(stdout) as Answer;
	} catch {
		return;
	}
}
