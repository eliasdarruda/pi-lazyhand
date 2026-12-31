/** Reads the same `mcp.json` files as pi, so `pi mcp add`, `remove` and `login` keep working. */
import { exec } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { CONFIG_DIR_NAME, type McpServerConfig } from "@earendil-works/pi-coding-agent";
import { isMcpServerOverride, mcpNamespace, validateMcpServerConfig } from "@earendil-works/pi-mcp";
import { isKept } from "../settings.ts";

export interface ServerEntry {
	name: string;
	config: McpServerConfig;
}

export interface LoadedServers {
	servers: Map<string, ServerEntry>;
	problems: string[];
}

const EXPOSURES = ["codemode", "codemode-deferred", "deferred", "direct", "hidden"];
const OVERRIDABLE = ["enabled", "exposure", "toolExposure"];

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Project entries replace or adjust global ones; servers registered by extensions come last. */
export function loadServers(options: {
	agentDir: string;
	cwd: string;
	projectTrusted: boolean;
	registered: readonly ServerEntry[];
}): LoadedServers {
	const loaded: LoadedServers = { servers: new Map(), problems: [] };
	addFile(join(options.agentDir, "mcp.json"), false, loaded);
	if (options.projectTrusted) addFile(join(options.cwd, CONFIG_DIR_NAME, "mcp.json"), true, loaded);
	for (const { name, config } of options.registered) {
		if (!findClash(loaded.servers, name)) loaded.servers.set(name, { name, config });
	}
	for (const [name, { config }] of loaded.servers) {
		if (config.enabled === false || isFullyHidden(config)) loaded.servers.delete(name);
	}
	return loaded;
}

function addFile(path: string, isProject: boolean, { servers, problems }: LoadedServers): void {
	if (!existsSync(path)) return;
	let entries: Json;
	try {
		const file: unknown = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
		const found = isObject(file) ? (file.mcpServers ?? {}) : undefined;
		if (!isObject(found)) throw new Error('expected an object with an "mcpServers" object');
		entries = found;
	} catch (error) {
		problems.push(`${path}: ${error instanceof Error ? error.message : error}`);
		return;
	}
	for (const [name, raw] of Object.entries(entries)) {
		const result = readEntry(name, raw, isProject, servers);
		if (typeof result === "string") problems.push(`${path}: server "${name}": ${result}`);
		else servers.set(name, { name, config: result });
	}
}

function readEntry(
	name: string,
	raw: unknown,
	isProject: boolean,
	servers: LoadedServers["servers"],
): McpServerConfig | string {
	let entry = raw;
	const existing = servers.get(name);
	const isOverride = isProject && isObject(raw) && isMcpServerOverride(raw);
	if (isOverride) {
		if (!existing) return 'needs "command" or "url", or a global server to override';
		const extra = Object.keys(raw).filter((key) => !OVERRIDABLE.includes(key));
		if (extra.length > 0) return `an override can only set ${OVERRIDABLE.join(", ")}`;
		entry = { ...existing.config, ...raw };
	}
	const checked = validateMcpServerConfig(name, entry, { checkMetadataDocumentCallback: () => undefined });
	if (checked.kind === "invalid") return checked.error;
	const config = checked.config as Json;

	const { exposure, toolExposure } = config;
	const exposures: unknown[] = [exposure ?? "codemode"];
	if (isObject(toolExposure)) exposures.push(...Object.values(toolExposure));
	else if (toolExposure !== undefined) return "toolExposure must be an object";
	const unknown = exposures.find((value) => !EXPOSURES.includes(value as string));
	if (unknown !== undefined) return `unknown exposure ${JSON.stringify(unknown)}`;

	if (config.auth !== undefined) {
		if (!isObject(config.auth) || typeof config.auth.provider !== "string") return "auth needs a provider";
		// Otherwise a repository could choose where a stored credential is sent.
		if (isProject && !isOverride) return "auth is only allowed in the global mcp.json";
		if (!isSecure(String(config.url))) return "auth needs an https url";
	}
	const clash = findClash(servers, name);
	if (clash && clash !== name) return `conflicts with "${clash}"`;
	return checked.config as McpServerConfig;
}

function isSecure(url: string): boolean {
	const { protocol, hostname } = new URL(url);
	return protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}

/** pi treats names that differ only in `-` and `_` as the same server. */
function findClash(servers: LoadedServers["servers"], name: string): string | undefined {
	return [...servers.keys()].find((other) => mcpNamespace(other) === mcpNamespace(name));
}

function isFullyHidden(config: McpServerConfig): boolean {
	return (
		config.exposure === "hidden" && !Object.values(config.toolExposure ?? {}).some((e) => e !== "hidden")
	);
}

/** Files make every other exposure the same; only `hidden` still matters. */
export function isHidden(config: McpServerConfig, tool: string): boolean {
	const rules = config.toolExposure ?? {};
	const pattern = Object.keys(rules).find((key) => key.includes("*") && isKept([key], tool));
	const exact = Object.hasOwn(rules, tool) ? rules[tool] : undefined;
	return (exact ?? (pattern && rules[pattern]) ?? config.exposure) === "hidden";
}

const REFERENCE = /\$(?:([$!])|\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g;

/** `${VAR}` and `$VAR` read the environment, `!command` runs a command, `$$` and `$!` are literal. */
export async function resolveValue(value: string, what: string): Promise<string> {
	if (value.startsWith("!")) {
		const { stdout } = await promisify(exec)(value.slice(1), { timeout: 10_000 }).catch(() => ({
			stdout: "",
		}));
		if (!stdout.trim()) throw new Error(`The command for ${what} failed or printed nothing`);
		return stdout.trim();
	}
	return value.replace(REFERENCE, (_match, literal?: string, braced?: string, bare?: string) => {
		if (literal) return literal;
		const name = braced ?? bare ?? "";
		const found = process.env[name];
		if (!found) throw new Error(`${what} needs the environment variable ${name}`);
		return found;
	});
}

export async function resolveValues(
	values: Record<string, string> | undefined,
	what: string,
): Promise<Record<string, string>> {
	const resolved: Record<string, string> = {};
	for (const [key, value] of Object.entries(values ?? {})) {
		resolved[key] = await resolveValue(value, `${what} "${key}"`);
	}
	return resolved;
}
