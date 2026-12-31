/** Runs the real pi against a scripted local model, so it needs no credentials and costs nothing. */
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach } from "vitest";

const PI = resolve("node_modules/.bin/pi");
const EXTENSIONS = ["src/hooks/index.ts", "src/index.ts", "src/mcpfs/index.ts"]
	.map((path) => `-e "${resolve(path)}"`)
	.join(" ");

export interface ChatRequest {
	messages: { role: string; content: unknown }[];
	tools?: { function: { name: string } }[];
}
/** What the model does next: run a command, or answer. */
type Step = { bash: string; timeout?: number } | { say: string };

const textOf = (content: unknown): string =>
	typeof content === "string"
		? content
		: (content as { text?: string }[]).map((c) => c.text ?? "").join("\n");
const results = (request: ChatRequest | undefined) =>
	(request?.messages ?? []).filter((m) => m.role === "tool").map((m) => textOf(m.content));
const command = (task: string, flags = "") =>
	`"${PI}" -ne ${EXTENSIONS} --model fake/m ${flags} -p "${task}"`;

function reply(step: Step, call: number): string {
	const chunk = (choices: unknown[], extra = {}) =>
		`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model: "m", choices, ...extra })}\n\n`;
	const says = "say" in step;
	const delta = says
		? { content: step.say }
		: {
				tool_calls: [
					{
						index: 0,
						id: `call_${call}`,
						type: "function",
						function: {
							name: "bash",
							arguments: JSON.stringify({ command: step.bash, timeout: step.timeout }),
						},
					},
				],
			};
	return [
		chunk([{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }]),
		chunk([{ index: 0, delta: {}, finish_reason: says ? "stop" : "tool_calls" }]),
		chunk([], { usage: { prompt_tokens: 900, completion_tokens: 100, total_tokens: 1000 } }),
		"data: [DONE]\n\n",
	].join("");
}

export function usePi() {
	let server: Server;
	const pi = {
		/** pi's config directory, and the directory it runs in. */
		dir: "",
		requests: [] as ChatRequest[],
		/** How many requests to turn away before answering. */
		overloaded: 0,
		/** Steps for each task, keyed by a word in the user's prompt. */
		script: {} as Record<string, Step[]>,
		command,
		results,
		textOf,
		prompted: (word: string) =>
			pi.requests.filter((r) => textOf(r.messages.find((m) => m.role === "user")?.content).includes(word)),
		run: (task: string, env: Record<string, string> = {}, flags = "") =>
			new Promise<{ stdout: string; stderr: string }>((done, fail) => {
				const child = execFile(
					"bash",
					["-c", command(task, flags)],
					{
						cwd: pi.dir,
						env: {
							...process.env,
							PI_CODING_AGENT_DIR: pi.dir,
							CLAUDE_CONFIG_DIR: pi.dir,
							PI_OFFLINE: "1",
							...env,
						},
					},
					(error, stdout, stderr) =>
						error ? fail(new Error(`${error.message}\n${stderr}`)) : done({ stdout, stderr }),
				);
				child.stdin?.end();
			}),
	};

	beforeEach(async () => {
		pi.requests = [];
		pi.script = {};
		pi.overloaded = 0;
		server = createServer(async (req, res) => {
			let body = "";
			for await (const chunk of req) body += chunk;
			if (pi.overloaded > 0) {
				pi.overloaded--;
				res.writeHead(503).end("overloaded");
				return;
			}
			const request = JSON.parse(body) as ChatRequest;
			pi.requests.push(request);
			const task = Object.keys(pi.script).find((word) => pi.prompted(word).includes(request)) ?? "";
			const call = results(request).length;
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.end(reply(pi.script[task]?.[call] ?? { say: "off script" }, call));
		});
		await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
		pi.dir = await mkdtemp(join(tmpdir(), "barehand-"));
		const fake = {
			baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
			apiKey: "none",
			api: "openai-completions",
			models: [{ id: "m", cost: { input: 100, output: 100, cacheRead: 0, cacheWrite: 0 } }], // $0.10 a turn
		};
		await writeFile(join(pi.dir, "models.json"), JSON.stringify({ providers: { fake } }));
	});

	afterEach(async () => {
		server.closeAllConnections();
		server.close();
		await rm(pi.dir, { recursive: true, force: true });
	});
	return pi;
}
