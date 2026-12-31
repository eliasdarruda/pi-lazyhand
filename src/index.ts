/**
 * Makes pi work barehanded: the shell instead of file tools, a short prompt, and a usage meter. This file connects pi's events to
 * the other modules, which hold the logic.
 */
import { randomUUID } from "node:crypto";
import {
	type ExtensionAPI,
	type ExtensionContext,
	isToolCallEventType,
} from "@earendil-works/pi-coding-agent";
import { fileReport, type Ledger, newLedger, refusal, remaining, totalSpend } from "./ledger.ts";
import { meterLine } from "./meter.ts";
import { barehandPrompt } from "./prompt.ts";
import { describeReport, encodeReport, type Report, takeReports } from "./report.ts";
import { ENV, FILE_TOOLS, isKept, readSettings, type Settings, type ToolChoice } from "./settings.ts";
import { addSpend, type FindModel, spendOf } from "./usage.ts";

/** One pi process. */
interface Run {
	id: string;
	settings: Settings;
	ledger: Ledger;
	startedAt: number;
	provider: string;
	model: string;
}

// pi runs this module again on /reload, /new, /resume and /fork. The run belongs to the process, so budgets
// and totals carry on across those.
const store = globalThis as { [key: symbol]: Run | undefined };
const RUN = Symbol.for("pi-barehand.run");

/** Tools named on the command line are what the user wants, so they are left as they are. */
const choseTools = process.argv.some((arg) => arg === "--tools" || arg === "-t");

export default function barehand(pi: ExtensionAPI): void {
	let run: Run | undefined;
	let lastCallOfTurn: string | undefined;
	let unreported = false;

	pi.registerCommand("meter", {
		description: "Show usage and limits, including nested pi runs",
		handler: async (_args, ctx) => {
			if (!run) return;
			const refused = refusal(run.settings, totalSpend(run.ledger));
			ctx.ui.notify(
				refused ? `${meter(run, ctx)}\n${refused}` : meter(run, ctx),
				refused ? "warning" : "info",
			);
		},
	});

	function meter({ ledger, settings, startedAt }: Run, ctx: ExtensionContext): string {
		const total = totalSpend(ledger);
		return meterLine({
			turns: ledger.turns,
			context: ctx.getContextUsage(),
			total,
			own: ledger.own,
			nestedRuns: ledger.nested.size,
			left: remaining(settings, total),
			elapsedMs: Date.now() - startedAt,
			depth: settings.depth,
		});
	}

	function report({ id, ledger, settings, provider, model }: Run, done: boolean): string {
		unreported = false;
		const { turns } = ledger;
		return encodeReport({
			run: id,
			depth: settings.depth,
			turns,
			done,
			provider,
			model,
			...totalSpend(ledger),
		});
	}

	function isAllowed({ names, only }: ToolChoice, tool: string): boolean {
		if (choseTools || isKept(names, tool)) return true;
		if (only) return false;
		// An extension may replace a file tool, for example to work over ssh. That one stays.
		const isFileTool = FILE_TOOLS.includes(tool);
		return !isFileTool || pi.getAllTools().find(({ name }) => name === tool)?.sourceInfo.source !== "builtin";
	}

	/** This never turns on a tool that pi has off. */
	function narrowTools({ tools }: Settings): string[] {
		const active = pi.getActiveTools();
		const kept = active.filter((name) => isAllowed(tools, name));
		if (kept.length < active.length) pi.setActiveTools(kept);
		return kept;
	}

	pi.on("session_start", (event, ctx) => {
		const existing = store[RUN];
		if (existing) {
			// A second "startup" is another session in this process, such as an extension's subagent. It was set
			// up with its own prompt and tools, so leave it alone.
			if (event.reason !== "startup") run = existing;
		} else {
			run = {
				id: randomUUID(),
				settings: readSettings(process.env),
				ledger: newLedger(),
				startedAt: Date.now(),
				provider: "unknown",
				model: "unknown",
			};
			store[RUN] = run;
		}
		if (!run) return;
		for (const problem of run.settings.problems) {
			if (ctx.hasUI) ctx.ui.notify(`Barehand: ${problem}`, "error");
			else process.stderr.write(`barehand: ${problem}\n`);
		}
	});

	pi.on("before_agent_start", (event) => {
		if (!run) return;
		const { settings } = run;
		const tools = narrowTools(settings);
		// Our prompt is about working from a shell, and gives way to one the user wrote.
		const { systemPromptOptions } = event;
		if (!tools.includes("bash") || systemPromptOptions.customPrompt) return;
		// pi describes MCP tools itself, and some may still be connecting.
		const named = tools.filter((name) => !name.startsWith("mcp__"));
		const hasBudget = settings.usd !== undefined || settings.tokens !== undefined;
		systemPromptOptions.customPrompt = barehandPrompt(named, hasBudget);
	});

	pi.on("message_end", (event, ctx) => {
		if (!run || event.message.role !== "assistant") return;
		const { message } = event;
		// A request the provider turned away, for example because it was overloaded. pi sends it again.
		if (message.stopReason === "error" && message.usage.totalTokens === 0) return;
		const { ledger, settings } = run;
		const spend = spendOf(message, (p, id) => ctx.modelRegistry.find(p, id), settings.priceAs);
		ledger.own = addSpend(ledger.own, spend);
		ledger.turns++;
		run.provider = message.provider;
		run.model = message.model;
		unreported = true;

		lastCallOfTurn = message.content.filter((part) => part.type === "toolCall").at(-1)?.id;
		const answered =
			lastCallOfTurn === undefined && (message.stopReason === "stop" || message.stopReason === "length");
		if (settings.depth === 0) return; // no parent to report to
		if (ctx.mode === "print" && answered) {
			// Print mode writes this message to stdout, so the report follows the answer.
			const text = { type: "text" as const, text: report(run, true) };
			return { message: { ...message, content: [...message.content, text] } };
		}
		// A timed-out bash command is killed with SIGKILL, so report as we go. In JSON mode stdout is taken.
		if (!ctx.hasUI) process.stderr.write(`\n${report(run, answered)}\n`);
	});

	pi.on("session_compact", ({ compactionEntry: { usage } }, ctx) => {
		if (!run || !usage || !ctx.model) return;
		const { provider, id: model } = ctx.model;
		const find: FindModel = (p, id) => ctx.modelRegistry.find(p, id);
		run.ledger.own = addSpend(
			run.ledger.own,
			spendOf({ usage, provider, model }, find, run.settings.priceAs),
		);
		unreported = true;
	});

	pi.on("tool_call", (event) => {
		if (!run) return;
		const { settings, ledger } = run;
		const spend = totalSpend(ledger);
		const refused = refusal(settings, spend);
		if (refused) return { block: true, reason: refused };
		// An MCP server that connects mid-run adds tools after the last narrowing.
		narrowTools(settings);
		if (!isAllowed(settings.tools, event.toolName)) {
			return { block: true, reason: `${event.toolName} is not one of the tools ${ENV.tools} allows.` };
		}
		if (isToolCallEventType("bash", event)) {
			event.input.command = `${nestedEnv(settings, remaining(settings, spend))}\n${event.input.command}`;
		}
	});

	pi.on("tool_result", (event, ctx) => {
		if (!run) return;
		const { id, ledger } = run;
		let changed = false;
		const content = event.content.map((part) => {
			if (part.type !== "text") return part;
			const { text, reports } = takeReports(part.text, id);
			if (reports.length === 0) return part;
			changed = true;
			for (const nested of reports) file(ledger, nested);
			return { ...part, text: [text, ...reports.map(describeReport)].filter(Boolean).join("\n") };
		});
		if (event.toolCallId === lastCallOfTurn) {
			changed = true;
			content.push({ type: "text", text: meter(run, ctx) });
		}
		if (changed) return { content, structuredContent: event.structuredContent };
	});

	function file(ledger: Ledger, nested: Report): void {
		const added = fileReport(ledger, nested);
		if (!added) return;
		unreported = true;
		const { input, output, cacheRead, cacheWrite, tokens, cost } = added;
		// Puts nested usage in pi's footer and /session totals.
		pi.appendUsage({
			kind: "barehand-nested",
			provider: nested.provider,
			model: nested.model,
			note: `depth ${nested.depth}`,
			usage: {
				input,
				output,
				cacheRead,
				cacheWrite,
				totalTokens: tokens,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
			},
		});
	}

	pi.on("session_shutdown", (_event, ctx) => {
		if (run && run.settings.depth > 0 && unreported && !ctx.hasUI)
			process.stderr.write(`\n${report(run, false)}\n`);
	});
}

/** Tells pi runs started by this command that they are nested, and what is left of the budget. */
function nestedEnv(settings: Settings, left: ReturnType<typeof remaining>): string {
	const vars = [`${ENV.depth}=${settings.depth + 1}`];
	// An unknown cost stays unlimited here: refusal() has already stopped the call if budgets are enforced.
	if (typeof left.usd === "number") vars.push(`${ENV.usd}=${left.usd.toFixed(6)}`);
	if (left.tokens !== undefined) vars.push(`${ENV.tokens}=${Math.floor(left.tokens)}`);
	return `export ${vars.join(" ")}`;
}
