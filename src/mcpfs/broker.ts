/** Answers the commands under $MCPFS over a socket. The servers and their credentials stay in the pi process. */
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Socket, type Server as SocketServer } from "node:net";
import { join } from "node:path";
import { type CallToolResult, toMcpModelContent } from "@earendil-works/pi-mcp";
import { describeTool, parseArguments } from "./arguments.ts";
import type { Server } from "./server.ts";
import { type Tree, toolPath } from "./tree.ts";

const MAX_SEARCH_RESULTS = 30;

export class Broker {
	private readonly tree: Tree;
	private readonly servers: ReadonlyMap<string, Server>;
	private readonly listener: SocketServer;
	private readonly sockets = new Set<Socket>();
	private saved = 0;

	constructor(tree: Tree, servers: ReadonlyMap<string, Server>) {
		this.tree = tree;
		this.servers = servers;
		this.listener = createServer((socket) => this.accept(socket));
	}

	listen(): Promise<void> {
		return new Promise((done, fail) => {
			this.listener.once("error", fail);
			this.listener.listen(this.tree.socket, done);
			this.listener.unref();
		});
	}

	close(): void {
		this.listener.close();
		for (const socket of this.sockets) socket.destroy();
	}

	private accept(socket: Socket): void {
		const cancel = new AbortController();
		this.sockets.add(socket);
		socket.setEncoding("utf8");
		socket.on("error", () => {}); // "close" follows
		socket.on("close", () => {
			this.sockets.delete(socket);
			cancel.abort();
		});
		let received = "";
		const onData = async (chunk: string) => {
			received += chunk;
			if (!received.endsWith("\n")) return; // JSON escapes newlines, so this is the end
			socket.off("data", onData);
			socket.resume(); // keep reading, or the close would go unnoticed
			let answer: { ok: boolean; output: string };
			try {
				answer = await this.answer(JSON.parse(received) as string[], cancel.signal);
			} catch (error) {
				answer = { ok: false, output: error instanceof Error ? error.message : String(error) };
			}
			if (!socket.destroyed) socket.end(JSON.stringify(answer));
		};
		socket.on("data", onData);
	}

	private async answer([command, ...args]: string[], signal: AbortSignal) {
		if (command === "search") return { ok: true, output: await this.search(args.join(" ")) };
		const [name = "", ...rest] = args;
		const server = this.servers.get(name);
		if (!server) throw new Error(`There is no MCP server "${name}"`);
		if (command === "connect") return { ok: true, output: await this.connect(server) };
		if (command === "resources") return this.resources(server, rest[0], signal);
		if (command === "call") return this.call(server, rest, signal);
		throw new Error(`Unknown command ${command}`);
	}

	private async connect(server: Server): Promise<string> {
		await server.connect();
		const tools = server.tools.map((tool) => line(server.name, tool.name, tool.description));
		return [server.catalog?.instructions, tools.join("\n") || "This server has no tools."]
			.filter(Boolean)
			.join("\n\n");
	}

	/** Tools that match every word, or failing that, any. Servers never seen before are started to list theirs. */
	private async search(query: string): Promise<string> {
		const words = query.toLowerCase().split(/\s+/).filter(Boolean);
		if (words.length === 0) throw new Error("Usage: search <words>");
		const all = [...this.servers.values()];
		const unlisted = all.filter((server) => !server.catalog);
		const attempts = await Promise.allSettled(unlisted.map((server) => server.connect()));
		const failures = attempts.flatMap((attempt, i) =>
			attempt.status === "rejected" ? [`Not searched: ${unlisted[i]?.name}: ${attempt.reason.message}`] : [],
		);

		const scored = all
			.flatMap((server) => server.tools.map((tool) => ({ server: server.name, tool })))
			.map((found) => {
				const name = `${found.server} ${found.tool.name}`.toLowerCase();
				const text = `${name} ${found.tool.title ?? ""} ${found.tool.description ?? ""}`.toLowerCase();
				const matched = words.filter((word) => text.includes(word)).length;
				return { ...found, matched, score: matched + words.filter((word) => name.includes(word)).length };
			})
			.filter(({ matched }) => matched > 0)
			.sort((a, b) => b.score - a.score);
		const exact = scored.filter(({ matched }) => matched === words.length);
		const results = exact.length > 0 ? exact : scored;
		const lines = results
			.slice(0, MAX_SEARCH_RESULTS)
			.map(({ server, tool }) => line(server, tool.name, tool.description));
		if (lines.length === 0) lines.push("No tools match.");
		if (results.length > lines.length)
			lines.push(`${results.length - lines.length} more. Use more specific words.`);
		return [...lines, ...failures].join("\n");
	}

	private async call(server: Server, [name = "", ...argv]: string[], signal: AbortSignal) {
		const find = () => server.tools.find((tool) => tool.name === name);
		const path = toolPath(server.name, name);
		const known = find();
		if (known && argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
			return { ok: true, output: describeTool(known, path) };
		}
		const result = await server.use((client) => {
			// Connecting refreshed the list, so check the arguments against the tool as it is now.
			const tool = find();
			if (!tool) throw new Error(`${server.name} no longer has a tool "${name}"`);
			let args: Record<string, unknown>;
			try {
				args = parseArguments(argv, tool);
			} catch (error) {
				throw new Error(`${error instanceof Error ? error.message : error}\n\n${describeTool(tool, path)}`);
			}
			return client.callTool(name, args, { signal });
		});
		return { ok: result.isError !== true, output: await this.render(server, result) };
	}

	private async resources(server: Server, uri: string | undefined, signal: AbortSignal) {
		if (uri && uri !== "--help") {
			const { contents } = await server.use((client) => client.readResource(uri, { signal }));
			const content = contents.map((resource) => ({ type: "resource" as const, resource }));
			return { ok: true, output: await this.render(server, { content }) };
		}
		const resources = await server.use((client) => client.listResources({ signal }));
		// Optional in the protocol, and many servers answer with an error.
		const templates = await server.use((client) => client.listResourceTemplates({ signal })).catch(() => []);
		const lines = [
			...resources.map((r) => [r.uri, r.description ?? r.name]),
			...templates.map((t) => [t.uriTemplate, `(template) ${t.description ?? t.name}`]),
		].map(([address, about]) => `${address}  ${firstLine(about)}`.trimEnd());
		return { ok: true, output: lines.join("\n") || "This server lists no resources." };
	}

	/** Text as it is. Images and other binary content are saved, and their paths printed. */
	private async render(
		server: Server,
		result: Pick<CallToolResult, "content" | "structuredContent">,
	): Promise<string> {
		const save = (data: string | Uint8Array, extension: string) => {
			const directory = join(this.tree.root, "output");
			mkdirSync(directory, { recursive: true });
			const path = join(directory, `${++this.saved}.${extension.replace(/\W/g, "") || "bin"}`);
			writeFileSync(path, data);
			return path;
		};
		const parts = await toMcpModelContent(server.name, result, {
			saveOutput: async (data, extension) => save(data, extension),
			readResourceTool: `$MCPFS/${server.name}/resources`,
		});
		return parts
			.map((part) =>
				part.type === "text"
					? part.text
					: `Image saved to ${save(Buffer.from(part.data, "base64"), part.mimeType.split("/")[1] ?? "")}`,
			)
			.join("\n");
	}
}

function firstLine(text = ""): string {
	const first = text.trim().split(/\r?\n/, 1)[0] ?? "";
	return first.length > 160 ? `${first.slice(0, 159)}…` : first;
}

function line(server: string, tool: string, description?: string): string {
	return `${toolPath(server, tool)}  ${firstLine(description)}`.trimEnd();
}
