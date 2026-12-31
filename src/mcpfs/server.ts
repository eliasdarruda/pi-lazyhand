/** One MCP server. It is started by the first request that needs it, and what it offers is cached on disk. */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { VERSION } from "@earendil-works/pi-coding-agent";
import {
	type AuthProvider,
	McpAuthRequiredError,
	McpClient,
	McpInitializeRejectedError,
	McpSessionExpiredError,
	type McpTransport,
	STATELESS_PROTOCOL_VERSION,
	StdioTransport,
	StreamableHttpTransport,
	type Tool,
} from "@earendil-works/pi-mcp";
import { createMcpAuthProvider, McpOAuthAuthorizationRequiredError } from "@earendil-works/pi-mcp/oauth";
import { isHidden, resolveValue, resolveValues, type ServerEntry } from "./config.ts";
import { credentialStore } from "./credentials.ts";

/** What a server offers, as of the last time it was connected. */
export interface Catalog {
	tools: Tool[];
	instructions?: string;
	hasResources: boolean;
}

export interface ServerOptions {
	agentDir: string;
	cwd: string;
	/** Token of a provider the user signed into with /login, for servers configured with `auth`. */
	providerToken: (provider: string) => Promise<string | undefined>;
	onCatalog: (server: Server) => void;
}

/** pi's published OAuth identity. Tokens from a sign-in that used it can only be refreshed with it. */
const PI_CLIENT_DOCUMENTS = {
	baseUrl: "https://pi.dev/oauth",
	listsRedirectUrl: (redirectUrl: string) => {
		const { protocol, hostname, pathname } = new URL(redirectUrl);
		return protocol === "http:" && ["localhost", "127.0.0.1"].includes(hostname) && pathname === "/callback";
	},
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const expandHome = (path: string) =>
	path === "~" || path.startsWith("~/") ? homedir() + path.slice(1) : path;

export class Server {
	readonly name: string;
	readonly entry: ServerEntry;
	catalog: Catalog | undefined;
	/** Why the last attempt to connect failed. */
	failure: string | undefined;
	private readonly options: ServerOptions;
	private readonly cachePath: string;
	private auth: (AuthProvider & { settled?: () => Promise<void> }) | undefined;
	private client: McpClient | undefined;
	private opening: Promise<McpClient> | undefined;
	private readonly clients = new Set<McpClient>();
	private closed = false;

	constructor(entry: ServerEntry, options: ServerOptions) {
		this.name = entry.name;
		this.entry = entry;
		this.options = options;
		// A changed config or, for a local server, another directory may offer other tools.
		const identity = JSON.stringify([entry, "url" in entry.config ? "" : options.cwd]);
		const id = createHash("sha256").update(identity).digest("hex").slice(0, 24);
		this.cachePath = join(options.agentDir, "mcpfs", `${id}.json`);
		try {
			this.catalog = JSON.parse(readFileSync(this.cachePath, "utf8")) as Catalog;
		} catch {
			// Not connected before, or an unreadable cache: the next connection writes it.
		}
	}

	get isRunning(): boolean {
		return this.client?.connectionState === "connected";
	}

	get tools(): Tool[] {
		return (this.catalog?.tools ?? []).filter((tool) => !isHidden(this.entry.config, tool.name));
	}

	/** Run a request, starting or restarting the server if needed. */
	async use<T>(request: (client: McpClient) => Promise<T>): Promise<T> {
		for (let attempt = 1; ; attempt++) {
			const client = await this.connect();
			try {
				return await request(client);
			} catch (error) {
				// An unknown session means the request did not run, so it is safe to send it again.
				if (error instanceof McpSessionExpiredError && attempt === 1) {
					if (this.client === client) this.client = undefined;
					continue;
				}
				throw this.explain(error);
			}
		}
	}

	connect(): Promise<McpClient> {
		if (this.closed) return Promise.reject(new Error(`MCP server "${this.name}" is shut down`));
		if (this.client && this.isRunning) return Promise.resolve(this.client);
		this.opening ??= this.open()
			.catch((error) => {
				const explained = this.explain(error);
				this.failure = explained.message;
				throw explained;
			})
			.finally(() => {
				this.opening = undefined;
			});
		return this.opening;
	}

	async close(): Promise<void> {
		this.closed = true;
		await Promise.all([...this.clients].map((client) => client.close().catch(() => {})));
		await this.opening?.catch(() => {});
		// Exiting while a refreshed token is being saved would lose the sign-in.
		await this.auth?.settled?.();
	}

	private async open(): Promise<McpClient> {
		const { config } = this.entry;
		try {
			return await this.start(config.protocol);
		} catch (error) {
			// Some local servers exit when they reject the older handshake, so they need a new process.
			const retry = error instanceof McpInitializeRejectedError && !config.protocol && !("url" in config);
			if (!retry || this.closed) throw error;
			return this.start(STATELESS_PROTOCOL_VERSION);
		}
	}

	private async start(protocol: "auto" | typeof STATELESS_PROTOCOL_VERSION = "auto"): Promise<McpClient> {
		const { cwd } = this.options;
		const client = new McpClient({
			name: "pi",
			version: VERSION,
			protocol,
			requestTimeoutMs: (this.entry.config.timeout ?? 60) * 1000,
			roots: [{ uri: pathToFileURL(cwd).href, name: basename(cwd) }],
		});
		const transport = await this.transport();
		if (this.closed) throw new Error("shut down while connecting");
		this.clients.add(client);
		client.onClose(() => this.clients.delete(client));
		try {
			await client.connect(transport);
			await this.refresh(client);
		} catch (error) {
			await client.close().catch(() => {});
			const stderr = transport instanceof StdioTransport ? transport.stderr.trim().slice(-2000) : "";
			throw stderr ? new Error(`${message(error)}\n${stderr}`, { cause: error }) : error;
		}
		client.onNotification("notifications/tools/list_changed", () => {
			this.refresh(client).catch(() => {}); // the previous list stays in use
		});
		this.client = client;
		this.failure = undefined;
		return client;
	}

	private async transport(): Promise<McpTransport> {
		const { config, name } = this.entry;
		if ("url" in config) {
			this.auth ??= await this.authProvider();
			const headers = await resolveValues(config.headers, `MCP server "${name}" header`);
			return new StreamableHttpTransport({ url: config.url, headers, authProvider: this.auth });
		}
		return new StdioTransport({
			command: expandHome(config.command),
			args: config.args?.map(expandHome),
			cwd: resolve(this.options.cwd, expandHome(config.cwd ?? ".")),
			env: await resolveValues(config.env, `MCP server "${name}" env`),
			stderr: "pipe",
		});
	}

	private async authProvider(): Promise<typeof this.auth> {
		const { config, name } = this.entry;
		if (!("url" in config)) return undefined;
		const { auth, oauth, headers, url } = config;
		if (auth) return { token: () => this.options.providerToken(auth.provider) };
		if (Object.keys(headers ?? {}).some((header) => header.toLowerCase() === "authorization"))
			return undefined;
		const clientSecret =
			oauth?.clientSecret && (await resolveValue(oauth.clientSecret, `MCP server "${name}" clientSecret`));
		const settings = {
			...oauth,
			clientSecret: clientSecret || undefined,
			authServerMetadataUrl: oauth?.authServerMetadataUrl ? new URL(oauth.authServerMetadataUrl) : undefined,
		};
		return createMcpAuthProvider({
			serverUrl: url,
			store: credentialStore(this.options.agentDir, name, url),
			settings: () => settings,
			onChallenge: () => {}, // only a sign-in uses it, and `pi mcp login` does that
			clientName: "pi",
			clientMetadataDocuments: PI_CLIENT_DOCUMENTS,
		});
	}

	private async refresh(client: McpClient): Promise<void> {
		const capabilities = client.serverCapabilities;
		this.catalog = {
			tools: capabilities?.tools ? await client.listTools() : [],
			instructions: client.instructions?.trim() || undefined,
			hasResources: capabilities?.resources !== undefined,
		};
		mkdirSync(join(this.options.agentDir, "mcpfs"), { recursive: true, mode: 0o700 });
		// Renaming keeps another pi process from reading half a file.
		const partial = `${this.cachePath}.${process.pid}`;
		writeFileSync(partial, JSON.stringify(this.catalog), { mode: 0o600 });
		renameSync(partial, this.cachePath);
		this.options.onCatalog(this);
	}

	private explain(error: unknown): Error {
		const { config } = this.entry;
		if (error instanceof McpOAuthAuthorizationRequiredError || error instanceof McpAuthRequiredError) {
			const provider = "url" in config ? config.auth?.provider : undefined;
			const fix = provider ? `/login ${provider} in pi` : `pi mcp login ${this.name} in a terminal`;
			return new Error(`MCP server "${this.name}" needs a sign-in. Ask the user to run: ${fix}`);
		}
		return error instanceof Error ? error : new Error(String(error));
	}
}
