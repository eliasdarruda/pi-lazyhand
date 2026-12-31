/** Reads Claude Code's hook settings, and matches them to tools. */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const EVENTS = [
	"SessionStart",
	"UserPromptSubmit",
	"PreToolUse",
	"PostToolUse",
	"PostToolUseFailure",
	"Stop",
	"PreCompact",
	"PostCompact",
	"SessionEnd",
] as const;
export type HookEvent = (typeof EVENTS)[number];

export interface Hook {
	event: HookEvent;
	matcher: string;
	command: string;
	/** With arguments, the command is started directly instead of through a shell. */
	args?: string[];
	async: boolean;
	timeoutMs: number;
	source: string;
}

export interface Loaded {
	hooks: Hook[];
	problems: string[];
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const listOf = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isObject) : []);

/** The folder whose `.claude` applies: the nearest one that has settings, up to the root of the git repo. */
export function findProject(cwd: string): string | undefined {
	const found = (dir: string) =>
		dir !== homedir() && // ~/.claude is the user's own, not a project's
		["settings.json", "settings.local.json"].some((name) => existsSync(join(dir, ".claude", name)));
	let nearest: string | undefined;
	for (let dir = cwd; ; dir = dirname(dir)) {
		if (!nearest && found(dir)) nearest = dir;
		if (existsSync(join(dir, ".git"))) return nearest;
		// Outside a repo, only the current folder counts.
		if (dirname(dir) === dir) return found(cwd) ? cwd : undefined;
	}
}

export const userSettings = (): string =>
	join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "settings.json");

/** `files` go from least to most specific, and hooks from all of them run. */
export function loadHooks(files: string[]): Loaded {
	const hooks: Hook[] = [];
	const problems: string[] = [];
	const seen = new Set<string>();
	let disabled = false;
	for (const source of new Set(files)) {
		if (!existsSync(source)) continue;
		let settings: unknown;
		try {
			settings = JSON.parse(readFileSync(source, "utf8"));
		} catch (error) {
			problems.push(`cannot read ${source}: ${(error as Error).message}`);
			continue;
		}
		if (!isObject(settings)) continue;
		if (typeof settings.disableAllHooks === "boolean") disabled = settings.disableAllHooks;
		if (!isObject(settings.hooks)) continue;
		for (const [name, groups] of Object.entries(settings.hooks)) {
			const event = EVENTS.find((known) => known === name);
			if (!event) {
				problems.push(`${name} hooks do not run in pi (${source})`);
				continue;
			}
			for (const group of listOf(groups)) {
				const matcher = typeof group.matcher === "string" ? group.matcher.trim() : "";
				for (const raw of listOf(group.hooks)) {
					const { type = "command", command, args, timeout } = raw;
					if (type !== "command" || typeof command !== "string") {
						problems.push(`${event} hooks of type "${type}" do not run in pi (${source})`);
						continue;
					}
					if (raw.if !== undefined) {
						// Running it without its condition would run it at the wrong times.
						problems.push(`${event} hooks with an "if" do not run in pi (${source})`);
						continue;
					}
					const key = JSON.stringify([event, matcher, command, args]);
					if (seen.has(key)) continue; // Claude Code runs identical hooks once
					seen.add(key);
					hooks.push({
						event,
						matcher,
						command,
						args: Array.isArray(args) ? args.map(String) : undefined,
						async: raw.async === true,
						timeoutMs: 1000 * (typeof timeout === "number" && timeout > 0 ? timeout : defaultTimeout(event)),
						source,
					});
				}
			}
		}
	}
	return { hooks: disabled ? [] : hooks, problems };
}

function defaultTimeout(event: HookEvent): number {
	if (event === "SessionEnd") return 1.5; // quitting should not wait
	return event === "UserPromptSubmit" ? 30 : 600;
}

/** Names are matched whole. Anything with other characters is a regular expression, as in Claude Code. */
export function matches(matcher: string, value: string | undefined): boolean {
	if (matcher === "" || matcher === "*" || value === undefined) return true;
	if (/^[\w\s,|-]+$/.test(matcher)) return matcher.split(/[|,]/).some((name) => name.trim() === value);
	try {
		return new RegExp(matcher).test(value);
	} catch {
		return false;
	}
}
