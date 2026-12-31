/** A small MCP server. It appends a line to the file in $LOG for every start and every call. */
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const log = (/** @type {string} */ line) => appendFileSync(process.env.LOG ?? "/dev/null", `${line}\n`);
log("start");

const tools = [
	{
		name: "add",
		description: "Add numbers.\n$(touch pwned)",
		inputSchema: {
			type: "object",
			properties: {
				n: { type: "array", items: { type: "number" }, description: "Numbers to add" },
				label: { type: "string" },
			},
			required: ["n"],
		},
	},
	{ name: "fail", description: "Always fails", inputSchema: { type: "object" } },
	{ name: "slow", description: "Never answers", inputSchema: { type: "object" } },
	{ name: "picture", description: "Draw an image", inputSchema: { type: "object" } },
	{ name: "../../escape", description: "Has a hostile name", inputSchema: { type: "object" } },
	{ name: "secret", description: "Hidden by the config", inputSchema: { type: "object" } },
];

/** @param {{ name: string, arguments?: any }} call */
function callTool({ name, arguments: args = {} }) {
	log(`call ${name}`);
	const text = (/** @type {string} */ value) => ({ content: [{ type: "text", text: value }] });
	if (name === "add")
		return text(
			`${args.label ?? "sum"}=${args.n.reduce((/** @type {number} */ a, /** @type {number} */ b) => a + b, 0)}`,
		);
	if (name === "fail") return { ...text("it broke"), isError: true };
	if (name === "picture") return { content: [{ type: "image", data: "aGk=", mimeType: "image/png" }] };
	return text("ok");
}

/** @type {Record<string, (params: any) => unknown>} */
const methods = {
	initialize: ({ protocolVersion }) => ({
		protocolVersion,
		capabilities: { tools: {}, resources: {} },
		serverInfo: { name: "test", version: "1" },
		instructions: "Does sums.\nMore detail here.",
	}),
	"tools/list": () => ({ tools }),
	"tools/call": callTool,
	"resources/list": () => ({ resources: [{ uri: "note://one", name: "one", description: "A note" }] }),
	"resources/read": ({ uri }) => ({ contents: [{ uri, text: "note text" }] }),
};

for await (const line of createInterface({ input: process.stdin })) {
	const { id, method, params } = JSON.parse(line);
	if (method === "notifications/cancelled") log("cancelled");
	if (id === undefined || params?.name === "slow") continue;
	const handler = methods[method];
	const answer = handler
		? { result: handler(params) }
		: { error: { code: -32601, message: "Method not found" } };
	console.log(JSON.stringify({ jsonrpc: "2.0", id, ...answer }));
}
