/**
 * The files the model sees. They are ordinary files in a private temporary directory:
 *
 *   README.md
 *   search                    find tools on every server
 *   <server>/connect          start the server and list its tools
 *   <server>/README.md        its instructions
 *   <server>/tools/<tool>     run a tool; the file's text is its documentation
 *   <server>/resources        list or read its resources
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describeTool } from "./arguments.ts";
import type { Server } from "./server.ts";

const CLIENT = fileURLToPath(new URL("./client.js", import.meta.url));

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** Tool names come from the server, so they must not be able to leave the directory. */
export function fileName(tool: string): string {
	return encodeURIComponent(tool).replace(/^\./, "%2E").slice(0, 200);
}

export function summary({ entry, catalog }: Server): string {
	const text = entry.config.description ?? catalog?.instructions ?? "";
	const line = text.trim().split(/\r?\n/, 1)[0] ?? "";
	return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

export const GUIDE = `MCP servers are files under $MCPFS. A server starts when you first use it.

- \`$MCPFS/search <words>\` finds tools on every server.
- \`ls $MCPFS/<server>/tools\` lists a server's tools. If there is no such directory yet, run \`$MCPFS/<server>/connect\`.
- \`$MCPFS/<server>/tools/<tool> --help\` shows what a tool does and its options. Read it before the first use.
- \`$MCPFS/<server>/tools/<tool> --name value\` runs it. Output goes to stdout, so you can pipe it.`;

export class Tree {
	readonly root: string;
	readonly socket: string;

	/** `root` must exist and be readable by its owner only: whoever can reach the socket can use the servers. */
	constructor(root: string) {
		this.root = root;
		this.socket = join(root, ".socket");
	}

	writeIndex(servers: Iterable<Server>): void {
		const list = [...servers].map((server) => `- ${server.name}${summary(server) && `: ${summary(server)}`}`);
		writeFileSync(join(this.root, "README.md"), `${GUIDE}\n\n${list.join("\n")}\n`);
		this.writeCommand(["search"], ["search"], "Find tools on every server. Usage: search <words>");
	}

	writeServer(server: Server): void {
		const { name, catalog } = server;
		mkdirSync(join(this.root, name), { recursive: true });
		this.writeCommand([name, "connect"], ["connect", name], `Start ${name} and list its tools.`);
		const about = catalog?.instructions ?? server.entry.config.description ?? "";
		const status = catalog ? "" : "Not connected yet. Run ./connect to list its tools.";
		writeFileSync(
			join(this.root, name, "README.md"),
			`${[`# ${name}`, about, status].filter(Boolean).join("\n\n")}\n`,
		);
		if (!catalog) return;

		if (catalog.hasResources) {
			const help = "List the server's resources, or read one. Usage: resources [uri]";
			this.writeCommand([name, "resources"], ["resources", name], help);
		} else {
			rmSync(join(this.root, name, "resources"), { force: true });
		}
		const directory = join(this.root, name, "tools");
		mkdirSync(directory, { recursive: true });
		const files = new Set<string>();
		for (const tool of server.tools) {
			const file = fileName(tool.name);
			files.add(file);
			this.writeCommand(
				[name, "tools", file],
				["call", name, tool.name],
				describeTool(tool, toolPath(name, tool.name)),
			);
		}
		for (const file of readdirSync(directory)) if (!files.has(file)) rmSync(join(directory, file));
	}

	/** The script replaces itself on its second line, so the documentation after it is never run. */
	private writeCommand(path: string[], request: string[], about: string): void {
		const command = [process.execPath, CLIENT, this.socket, ...request].map(quote).join(" ");
		const comment = about.split(/\r\n|[\r\n]/).map((line) => `# ${line}`.trimEnd());
		writeFileSync(join(this.root, ...path), `#!/bin/sh\nexec ${command} "$@"\n\n${comment.join("\n")}\n`, {
			mode: 0o700,
		});
	}
}

export function toolPath(server: string, tool: string): string {
	return `$MCPFS/${server}/tools/${fileName(tool)}`;
}
