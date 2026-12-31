import { describe, expect, it } from "vitest";
import { fileReport, newLedger, refusal, remaining, totalSpend } from "../src/ledger.ts";
import { meterLine } from "../src/meter.ts";
import { describeReport, encodeReport, type Report, takeReports } from "../src/report.ts";
import { isKept, readSettings } from "../src/settings.ts";
import { addSpend, formatCost, noSpend, type Spend, spendOf } from "../src/usage.ts";

const spend = (over: Partial<Spend> = {}): Spend => ({ ...noSpend(), ...over });
const report = (over: Partial<Report> = {}): Report => ({
	...noSpend(),
	run: "a",
	depth: 1,
	turns: 1,
	done: false,
	provider: "p",
	model: "m",
	tokens: 100,
	cost: 0.1,
	...over,
});

describe("settings", () => {
	it("has no limits by default", () => {
		expect(readSettings({})).toMatchObject({
			tools: { names: [], only: false },
			depth: 0,
			enforce: false,
			problems: [],
		});
	});

	it("adds to the default tools with + entries and otherwise replaces them", () => {
		const tools = (value: string) => readSettings({ BAREHAND_TOOLS: value }).tools;
		expect(tools("+read, +web_*")).toEqual({ names: ["read", "web_*"], only: false });
		expect(tools("bash,+read")).toEqual({ names: ["bash", "read"], only: true });
		expect(tools(" ,+ ")).toEqual({ names: [], only: false });
	});

	it("matches whole tool names, with * as the only wildcard", () => {
		expect(isKept(["mcp__*"], "mcp__docs__search")).toBe(true);
		expect(isKept(["bash"], "bash2")).toBe(false);
		expect(isKept(["a.c"], "abc")).toBe(false);
	});

	it.each([
		["BAREHAND_BUDGET_USD", "$5"],
		["BAREHAND_BUDGET_USD", "-1"],
		["BAREHAND_BUDGET_TOKENS", "10k"],
		["BAREHAND_MAX_DEPTH", "1.5"],
		["BAREHAND_ENFORCE", "true"],
		["BAREHAND_PRICE_AS", "opus"],
	])("refuses tool calls when %s is %s", (name, value) => {
		const settings = readSettings({ [name]: value });
		expect(settings.problems).toHaveLength(1);
		expect(refusal(settings, noSpend())).toContain(name);
	});

	it("keeps slashes in a model id", () => {
		expect(readSettings({ BAREHAND_PRICE_AS: "router/lab/model" }).priceAs).toEqual({
			provider: "router",
			id: "lab/model",
		});
	});
});

describe("usage", () => {
	const usage = {
		input: 1_000_000,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 1_000_000,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
	const message = { usage, provider: "p", model: "m" };
	const priced = { cost: { input: 3, output: 15, cacheRead: 0, cacheWrite: 0 } };
	const free = { cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
	// biome-ignore lint/suspicious/noExplicitAny: only the rates matter here
	const catalog = (models: Record<string, unknown>) => (_: string, id: string) => models[id] as any;

	it("prices from the provider, the catalog, then the reference model", () => {
		const billed = { ...message, usage: { ...usage, cost: { ...usage.cost, total: 7 } } };
		expect(spendOf(billed, catalog({ m: priced }))).toMatchObject({ cost: 7, confidence: "known" });
		expect(spendOf(message, catalog({ m: priced }))).toMatchObject({ cost: 3, confidence: "known" });
		const priceAs = { provider: "p", id: "ref" };
		expect(spendOf(message, catalog({ m: free, ref: priced }), priceAs)).toMatchObject({
			cost: 3,
			confidence: "estimated",
		});
		expect(spendOf(message, catalog({ m: free }))).toMatchObject({ cost: 0, confidence: "unknown" });
		expect(usage.cost.total).toBe(0); // the message itself is untouched
	});

	it("does not show a small cost as free", () => {
		expect([0, 0.0024793, 0.0999, 1.234].map((cost) => formatCost(spend({ cost })))).toEqual([
			"$0.00",
			"$0.0025",
			"$0.10",
			"$1.23",
		]);
	});

	it("gives a sum the confidence of its worst part", () => {
		expect(addSpend(spend(), spend({ confidence: "estimated" })).confidence).toBe("estimated");
		expect(addSpend(spend({ confidence: "unknown" }), spend()).confidence).toBe("unknown");
	});
});

describe("reports", () => {
	it("takes reports out of output and keeps the latest per run", () => {
		const output = `hi\n${encodeReport(report())}\n${encodeReport(report({ turns: 2, tokens: 150, done: true }))}\r\nbye\n`;
		const { text, reports } = takeReports(output, "me");
		expect(text).toBe("hi\nbye");
		expect(reports).toEqual([report({ turns: 2, tokens: 150, done: true })]);
	});

	it("lets a later unfinished report replace a finished one, as when a run gets a second prompt", () => {
		const output = [report({ turns: 2, done: true }), report({ turns: 3, tokens: 300 })]
			.map(encodeReport)
			.join("\n");
		expect(takeReports(output, "me").reports[0]).toMatchObject({ turns: 3, done: false });
	});

	it.each([
		["this process's own report", encodeReport(report({ run: "me" }))],
		["broken JSON", "[barehand:report] {nope}"],
		["negative amounts", encodeReport(report({ cost: -5 }))],
		["a missing field", '[barehand:report] {"run":"x","turns":1,"tokens":1,"cost":1}'],
		["a report inside a line", `echo ${encodeReport(report())}`],
	])("leaves %s alone", (_name, line) => {
		expect(takeReports(`${line}\n`, "me")).toEqual({ text: `${line}\n`, reports: [] });
	});

	it("describes a run in one line", () => {
		expect(describeReport(report({ tokens: 1500, done: true }))).toBe(
			"[nested run] 1 turn · 1.5k tokens · $0.10",
		);
		expect(describeReport(report({ turns: 2 }))).toContain("2 turns · 100 tokens · $0.10 · did not finish");
	});
});

describe("ledger", () => {
	it("counts each nested run once however often it reports", () => {
		const ledger = newLedger();
		expect(fileReport(ledger, report())?.tokens).toBe(100);
		expect(fileReport(ledger, report())).toBeUndefined();
		expect(fileReport(ledger, report({ turns: 2, tokens: 160 }))?.tokens).toBe(60);
		expect(totalSpend(ledger).tokens).toBe(160);
	});

	it("only refuses a spent budget when told to enforce it", () => {
		const spent = spend({ cost: 2, tokens: 10 });
		expect(refusal(readSettings({ BAREHAND_BUDGET_USD: "1" }), spent)).toBeUndefined();
		const enforce = { BAREHAND_ENFORCE: "1" };
		expect(refusal(readSettings({ ...enforce, BAREHAND_BUDGET_USD: "1" }), spent)).toContain("dollar budget");
		expect(refusal(readSettings({ ...enforce, BAREHAND_BUDGET_TOKENS: "10" }), spent)).toContain(
			"token budget",
		);
		expect(refusal(readSettings({ ...enforce, BAREHAND_BUDGET_USD: "3" }), spent)).toBeUndefined();
	});

	it("refuses when an enforced dollar budget meets an unknown cost", () => {
		const settings = readSettings({ BAREHAND_ENFORCE: "1", BAREHAND_BUDGET_USD: "1" });
		expect(refusal(settings, spend({ tokens: 5, confidence: "unknown" }))).toContain("BAREHAND_PRICE_AS");
	});

	it("refuses below the depth limit", () => {
		expect(
			refusal(readSettings({ BAREHAND_DEPTH: "1", BAREHAND_MAX_DEPTH: "1" }), noSpend()),
		).toBeUndefined();
		expect(refusal(readSettings({ BAREHAND_DEPTH: "2", BAREHAND_MAX_DEPTH: "1" }), noSpend())).toContain(
			"2 deep",
		);
	});
});

describe("meter", () => {
	it("shows the short form", () => {
		const total = spend({ input: 200, cacheRead: 800, tokens: 1000, cost: 0.25 });
		const base = { turns: 1, total, own: total, nestedRuns: 0, left: {}, elapsedMs: 4000, depth: 0 };
		expect(meterLine({ ...base, context: { tokens: 1000, contextWindow: 200_000 } })).toBe(
			"[meter] turn 1 · context 1.0k/200.0k · 1.0k tokens, 80% cached · $0.25 · 4s",
		);
	});

	it("shows nested runs, budgets and depth when there are any", () => {
		const settings = readSettings({ BAREHAND_BUDGET_USD: "5", BAREHAND_BUDGET_TOKENS: "9000" });
		const total = spend({ tokens: 1000, cost: 0.75 });
		const own = spend({ cost: 0.5 });
		expect(
			meterLine({
				turns: 3,
				total,
				own,
				nestedRuns: 1,
				left: remaining(settings, total),
				elapsedMs: 65_000,
				depth: 1,
			}),
		).toBe(
			"[meter] turn 3 · context ?/? · 1.0k tokens, 0% cached · $0.75 · 1 nested run, own share $0.50 · $4.25 left · 8.0k tokens left · 1m05s · depth 1",
		);
	});
});
