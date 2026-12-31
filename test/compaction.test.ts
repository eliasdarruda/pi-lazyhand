/** Runs the real pi in RPC mode against a local stand-in for the Codex backend. */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { zstdDecompressSync } from "node:zlib";
import { afterEach, beforeEach, expect, it } from "vitest";

type Item = Record<string, unknown>;
interface Request {
	model: string;
	input: Item[];
	headers: Record<string, unknown>;
	body: Item;
}
const TRIGGER = { type: "compaction_trigger" };

let server: Server;
let dir: string;
let child: ChildProcess;
let events: Item[];
let requests: Request[];
let sealFails: boolean;
let summaryFails: boolean;

const isSeal = ({ input }: Request) => input.at(-1)?.type === TRIGGER.type;
const isSummary = ({ input }: Request) => /<conversation>|# Conversation/.test(JSON.stringify(input));
const turns = () => requests.filter((r) => !isSeal(r) && !isSummary(r));
const seals = () => requests.filter(isSeal);
const last = () => turns().at(-1) as Request;

function sse(item: Item): string {
	const usage = { input_tokens: 900, output_tokens: 100, total_tokens: 1000 };
	const response = { id: "r", status: "completed", output: [item], usage };
	return [
		{ type: "response.created", response: { id: "r" } },
		{ type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
		{ type: "response.output_item.done", output_index: 0, item },
		{ type: "response.completed", response },
	]
		.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
		.join("");
}

beforeEach(async () => {
	events = [];
	requests = [];
	sealFails = summaryFails = false;
	server = createServer(async (req, res) => {
		if (req.method !== "POST") {
			res.writeHead(404).end(); // pi looks up the account's models
			return;
		}
		const chunks: Buffer[] = [];
		for await (const chunk of req) chunks.push(chunk as Buffer);
		const raw = Buffer.concat(chunks);
		const body = JSON.parse(
			String(req.headers["content-encoding"] === "zstd" ? zstdDecompressSync(raw) : raw),
		);
		const request = { model: body.model, input: body.input, headers: req.headers, body };
		requests.push(request);
		if ((isSeal(request) && sealFails) || (isSummary(request) && summaryFails)) {
			res.writeHead(400, { "content-type": "application/json" });
			res.end(JSON.stringify({ error: { message: "refused by test" } }));
			return;
		}
		res.writeHead(200, { "content-type": "text/event-stream" });
		if (isSeal(request)) {
			res.end(sse({ type: "compaction", id: "cmp", encrypted_content: `sealed-${seals().length}` }));
			return;
		}
		const text = isSummary(request) ? "THE TEXT SUMMARY" : `answer ${turns().length}`;
		const content = [{ type: "output_text", text, annotations: [] }];
		res.end(sse({ type: "message", id: "msg", role: "assistant", status: "completed", content }));
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	dir = await mkdtemp(join(tmpdir(), "barehand-compaction-"));
	const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "test" } };
	const apiKey = `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`;
	const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	await writeFile(
		join(dir, "models.json"),
		JSON.stringify({ providers: { "openai-codex": { baseUrl, apiKey } } }),
	);
	const settings = { transport: "sse", compaction: { keepRecentTokens: 1 } };
	await writeFile(join(dir, "settings.json"), JSON.stringify(settings));
	const extensions = ["src/index.ts", "src/compaction/index.ts"].flatMap((path) => ["-e", resolve(path)]);
	child = spawn(
		resolve("node_modules/.bin/pi"),
		["-ne", ...extensions, "--mode", "rpc", "--model", "openai-codex/gpt-6.2-sol"],
		{ cwd: dir, env: { ...process.env, PI_CODING_AGENT_DIR: dir, PI_OFFLINE: "1" } },
	);
	createInterface({ input: child.stdout as NodeJS.ReadableStream }).on("line", (line) => {
		events.push(JSON.parse(line));
	});
});

afterEach(async () => {
	const exited = new Promise((done) => child.once("exit", done));
	child.kill();
	await exited;
	server.closeAllConnections();
	server.close();
	await rm(dir, { recursive: true, force: true });
});

async function send(command: Item, until: (event: Item) => boolean): Promise<Item> {
	const from = events.length;
	child.stdin?.write(`${JSON.stringify(command)}\n`);
	return expect
		.poll(() => events.slice(from).find(until), { timeout: 6_000, interval: 20 })
		.toBeTruthy()
		.then(() => events.slice(from).find(until) as Item);
}
const ask = (message: string) => send({ type: "prompt", message }, (e) => e.type === "agent_settled");
const answered = (type: string) => (e: Item) => e.type === "response" && e.command === type;
const compactNow = (extra: Item = {}) => send({ type: "compact", ...extra }, answered("compact"));
const useModel = (modelId: string) =>
	send({ type: "set_model", provider: "openai-codex", modelId }, answered("set_model"));

it("replaces the conversation with OpenAI's checkpoint, and seals again on top of it", async () => {
	await ask("first question");
	await ask("second question");
	const before = last();
	expect(await compactNow()).toMatchObject({ success: true });

	// The same request plus the trigger, so OpenAI serves it from the prompt cache.
	const [seal] = seals() as [Request];
	expect(seal.input.slice(0, before.input.length)).toEqual(before.input);
	expect(seal.input.at(-1)).toEqual(TRIGGER);
	expect(seal.body.tools).toEqual(before.body.tools);
	expect(seal.body.prompt_cache_key).toBe(before.body.prompt_cache_key);
	expect(seal.body.reasoning).toEqual(before.body.reasoning);
	expect(seal.headers["x-codex-beta-features"]).toContain("remote_compaction_v2");

	await ask("third question");
	const after = JSON.stringify(last().input);
	expect(after).toContain("sealed-1");
	expect(after).toContain("first question");
	expect(after).toContain("third question");
	expect(after).not.toMatch(/answer 1|answer 2|THE TEXT SUMMARY|barehand checkpoint/);
	expect(last().input[0]).toEqual(before.input[0]);

	await compactNow();
	const again = JSON.stringify(seals()[1]?.input);
	expect(again).toContain("sealed-1");
	expect(again).toContain("answer 3");
	await ask("fourth question");
	expect(JSON.stringify(last().input)).toContain("sealed-2");
	expect(JSON.stringify(last().input)).not.toContain("sealed-1");
}, 20_000);

it("gives another model the text summary, and the first model its checkpoint back", async () => {
	await ask("first question");
	await compactNow();
	await useModel("gpt-6.3-astra");
	await ask("asked on astra");
	expect(last().model).toBe("gpt-6.3-astra");
	expect(JSON.stringify(last().input)).toContain("THE TEXT SUMMARY");
	expect(JSON.stringify(last().input)).not.toMatch(/sealed|barehand checkpoint/);

	await useModel("gpt-6.2-sol");
	await ask("back on sol");
	expect(JSON.stringify(last().input)).toContain("sealed-1");
	expect(JSON.stringify(last().input)).toContain("asked on astra");
	expect(JSON.stringify(last().input)).not.toContain("THE TEXT SUMMARY");
}, 20_000);

it("falls back to the text summary when OpenAI's compaction fails", async () => {
	sealFails = true;
	await ask("first question");
	expect(await compactNow()).toMatchObject({ success: true });
	expect(JSON.stringify(events)).toContain("Used pi's text summary");
	await ask("second question");
	expect(JSON.stringify(last().input)).toContain("THE TEXT SUMMARY");
}, 20_000);

it("keeps the conversation when the summary fails", async () => {
	summaryFails = true;
	await ask("first question");
	expect(await compactNow()).toMatchObject({ success: false });
	await ask("second question");
	expect(JSON.stringify(last().input)).toContain("answer 1");
}, 20_000);

it("leaves /compact with instructions to pi", async () => {
	await ask("first question");
	await compactNow({ customInstructions: "keep the numbers" });
	expect(seals()).toHaveLength(0);
	expect(JSON.stringify(requests.find(isSummary)?.input)).toContain("keep the numbers");
}, 20_000);

it("counts compaction on the meter", async () => {
	await ask("first question");
	await compactNow();
	await send({ type: "prompt", message: "/meter" }, (e) => e.type === "extension_ui_request");
	// One turn, one seal and one summary, at 1,000 tokens each.
	expect(JSON.stringify(events.at(-1)) + JSON.stringify(events.at(-2))).toMatch(/turn 1 .*3\.0k tokens/);
}, 20_000);
