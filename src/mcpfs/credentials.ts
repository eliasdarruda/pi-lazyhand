/**
 * The OAuth sign-ins that `pi mcp login` saves in `mcp-auth.json`. File format, keys and locks match pi's own
 * store, because pi and this extension may refresh the same token at the same time.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mcpNamespace } from "@earendil-works/pi-mcp";
import {
	type McpOAuthServerStore,
	type McpOAuthState,
	McpRefreshLockBusyError,
} from "@earendil-works/pi-mcp/oauth";
import lockfile from "proper-lockfile";

type States = Record<string, McpOAuthState>;

const REFRESH_LOCK = {
	realpath: false,
	stale: 20_000,
	retries: { retries: 250, factor: 1, minTimeout: 100, maxTimeout: 100 },
	// The default throws from a timer, which would crash pi. At worst two refreshes overlap.
	onCompromised: () => {},
};

export function credentialStore(agentDir: string, server: string, url: string): McpOAuthServerStore {
	const path = join(agentDir, "mcp-auth.json");
	const key = `${mcpNamespace(server)}|${new URL(url)}`;

	function read(): States {
		const text = existsSync(path) ? readFileSync(path, "utf8").trim() : "";
		return text ? (JSON.parse(text) as States) : {};
	}

	return {
		load: () => read()[key],
		save: async (state) => {
			mkdirSync(agentDir, { recursive: true, mode: 0o700 });
			if (!existsSync(path)) writeFileSync(path, "{}", { mode: 0o600 });
			const release = await lockfile.lock(path, {
				retries: { retries: 50, minTimeout: 20, maxTimeout: 100 },
			});
			try {
				writeFileSync(path, `${JSON.stringify({ ...read(), [key]: state }, null, 2)}\n`, { mode: 0o600 });
			} finally {
				await release();
			}
		},
		withRefreshLock: async (refresh) => {
			mkdirSync(agentDir, { recursive: true, mode: 0o700 });
			const id = createHash("sha256").update(key).digest("hex").slice(0, 16);
			const release = await lockfile
				.lock(join(agentDir, `mcp-auth-refresh-${id}`), REFRESH_LOCK)
				.catch((error: NodeJS.ErrnoException) => {
					throw error.code === "ELOCKED" ? new McpRefreshLockBusyError() : error;
				});
			try {
				return await refresh();
			} finally {
				await release().catch(() => {});
			}
		},
	};
}
