/**
 * Turns MCP servers into files the model finds and runs from the shell, in place of pi's own MCP support.
 * Nothing about a server's tools goes into the prompt, and a server runs only once it is used.
 */
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { Broker } from "./broker.ts";
import { loadServers } from "./config.ts";
import { Server } from "./server.ts";
import { GUIDE, summary, Tree } from "./tree.ts";

interface Mount {
	servers: Map<string, Server>;
	tree: Tree;
	broker: Broker;
	/** Fixed for the session, so that connecting a server does not change the prompt. */
	prompt: string;
}

export default function mcpfs(pi: ExtensionAPI): void {
	let mount: Mount | undefined;
	let problems: string[] = [];

	// Registering /mcp is what turns pi's own MCP support off.
	pi.registerCommand("mcp", {
		description: "Show MCP servers and whether they are running",
		handler: async (_args, ctx) => {
			const lines = [...(mount?.servers.values() ?? [])].map(describe);
			if (lines.length === 0) lines.push("No MCP servers. Add one with: pi mcp add");
			ctx.ui.notify([...lines, ...problems].join("\n"), "info");
		},
	});

	async function open(ctx: ExtensionContext): Promise<void> {
		// A nested pi must not reach its parent's servers by accident.
		delete process.env.MCPFS;
		if (process.argv.includes("--no-mcp")) return;
		const agentDir = getAgentDir();
		const loaded = loadServers({
			agentDir,
			cwd: ctx.cwd,
			projectTrusted: ctx.isProjectTrusted(),
			registered: pi.getMcpServers(),
		});
		problems = loaded.problems;
		if (problems.length > 0 && ctx.hasUI) ctx.ui.notify(problems.join("\n"), "warning");
		if (loaded.servers.size === 0) return;

		const root = mkdtempSync(join(tmpdir(), "mcpfs-"));
		chmodSync(root, 0o700);
		const tree = new Tree(root);
		const { modelRegistry } = ctx;
		const servers = new Map<string, Server>();
		for (const entry of loaded.servers.values()) {
			const server = new Server(entry, {
				agentDir,
				cwd: ctx.cwd,
				providerToken: (provider) => modelRegistry.getApiKeyForProvider(provider),
				onCatalog: (changed) => tree.writeServer(changed),
			});
			servers.set(entry.name, server);
			tree.writeServer(server);
		}
		tree.writeIndex(servers.values());
		const broker = new Broker(tree, servers);
		await broker.listen();
		const list = [...servers.values()].map((s) => `- ${s.name}${summary(s) && `: ${summary(s)}`}`);
		mount = { servers, tree, broker, prompt: `${GUIDE}\n\nServers:\n${list.join("\n")}` };
		process.env.MCPFS = root; // bash commands inherit it
	}

	async function close(): Promise<void> {
		const closing = mount;
		if (!closing) return;
		mount = undefined;
		if (process.env.MCPFS === closing.tree.root) delete process.env.MCPFS;
		closing.broker.close();
		await Promise.all([...closing.servers.values()].map((server) => server.close()));
		rmSync(closing.tree.root, { recursive: true, force: true });
	}

	pi.on("session_start", (_event, ctx) => open(ctx));
	pi.on("session_shutdown", close);
	pi.on("mcp_servers_change", async (_event, ctx) => {
		await close();
		await open(ctx);
	});

	pi.on("before_agent_start", (event) => {
		if (mount && pi.getActiveTools().includes("bash"))
			event.systemPromptOptions.sections.mcpfs = mount.prompt;
	});
}

function describe(server: Server): string {
	const state = server.isRunning ? "running" : (server.failure ?? "not started");
	const tools = server.catalog ? `${server.tools.length} tools` : "tools not listed yet";
	return `${server.name}: ${state}, ${tools}`;
}
