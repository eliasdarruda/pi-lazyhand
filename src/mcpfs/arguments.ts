/** Command-line options for an MCP tool, read and described from its input schema. */
import type { Tool } from "@earendil-works/pi-mcp";

interface Schema {
	type?: string | string[];
	description?: string;
	enum?: unknown[];
	const?: unknown;
	default?: unknown;
	items?: Schema;
	anyOf?: Schema[];
	oneOf?: Schema[];
	properties?: Record<string, Schema>;
	required?: string[];
	additionalProperties?: unknown;
}

/** The types a value may have, or none when the schema does not say plainly. */
function typesOf(schema: Schema): string[] {
	if (schema.type) return [schema.type].flat();
	const literals = schema.enum ?? (schema.const === undefined ? undefined : [schema.const]);
	if (literals) return literals.every((value) => typeof value === "string") ? ["string"] : [];
	const branches = (schema.anyOf ?? schema.oneOf ?? []).map(typesOf);
	return branches.some((types) => types.length === 0) ? [] : [...new Set(branches.flat())];
}

/** Text stays text wherever a string is allowed; everything else is JSON. */
function parseValue(name: string, text: string, schema: Schema): unknown {
	const types = typesOf(schema);
	if (types.includes("string")) return text;
	try {
		return JSON.parse(text);
	} catch {
		if (types.length === 0) return text;
		throw new Error(`--${name} must be ${types.join(" or ")}, as JSON. Got: ${text}`);
	}
}

/** Accepts `--name value`, `--name=value`, or one JSON object. Repeating an option fills an array. */
export function parseArguments(argv: readonly string[], tool: Tool): Record<string, unknown> {
	const schema = tool.inputSchema as Schema;
	const [first] = argv;
	if (argv.length === 1 && first?.trimStart().startsWith("{"))
		return JSON.parse(first) as Record<string, unknown>;

	const properties = schema.properties ?? {};
	const args: Record<string, unknown> = {};
	const rest = [...argv];
	for (let option = rest.shift(); option !== undefined; option = rest.shift()) {
		const match = /^--([^=]+)(?:=([\s\S]*))?$/.exec(option);
		const name = match?.[1];
		if (!name) throw new Error(`Expected --name value or a JSON object. Got: ${option}`);
		const property = Object.hasOwn(properties, name) ? properties[name] : undefined;
		if (!property && !schema.additionalProperties) throw new Error(`There is no option --${name}`);

		const types = typesOf(property ?? {});
		let text: string | undefined = match[2];
		if (text === undefined && types.includes("boolean") && !/^(true|false)$/.test(rest[0] ?? ""))
			text = "true";
		text ??= rest.shift();
		if (text === undefined) throw new Error(`--${name} needs a value`);

		if (types.includes("array") && !text.trimStart().startsWith("[")) {
			const items = Array.isArray(args[name]) ? args[name] : [];
			args[name] = [...items, parseValue(name, text, property?.items ?? {})];
		} else {
			args[name] = parseValue(name, text, property ?? {});
		}
	}
	const missing = (schema.required ?? []).filter((name) => !Object.hasOwn(args, name));
	if (missing.length > 0) throw new Error(`Missing ${missing.map((name) => `--${name}`).join(", ")}`);
	return args;
}

function placeholder(schema: Schema): string {
	if (schema.enum)
		return schema.enum.map((value) => (typeof value === "string" ? value : JSON.stringify(value))).join("|");
	const types = typesOf(schema);
	if (types.includes("array") && schema.items) return `${placeholder(schema.items)}, repeatable`;
	return types.join("|") || "json";
}

/** Whether the option list leaves out structure that the model needs to see. */
function hasNesting(schema: Schema): boolean {
	const types = typesOf(schema);
	if (types.length === 0 && !schema.enum) return true;
	return types.includes("object") || (types.includes("array") && hasNesting(schema.items ?? {}));
}

/** Everything about a tool, for `--help` and the text of its file. `path` is how to run it. */
export function describeTool(tool: Tool, path: string): string {
	const schema = tool.inputSchema as Schema;
	const required = new Set(schema.required);
	const properties = Object.entries(schema.properties ?? {}).sort(
		([a], [b]) => Number(required.has(b)) - Number(required.has(a)),
	);
	const usage = properties.map(([name]) => (required.has(name) ? `--${name} …` : `[--${name} …]`));
	const lines = [
		tool.description?.trim() || tool.title || tool.name,
		"",
		`Usage: ${[path, ...usage].join(" ")}`,
	];
	if (properties.length > 0) {
		lines.push(`       ${path} '<JSON object>', or - to read it from stdin`, "");
	}
	for (const [name, property] of properties) {
		const notes = [required.has(name) ? "required" : ""];
		if (property.default !== undefined) notes.push(`default ${JSON.stringify(property.default)}`);
		const note = notes.filter(Boolean).join(", ");
		const about = property.description?.trim().replace(/\s*\n\s*/g, " ") ?? "";
		lines.push(
			`  --${name} <${placeholder(property)}>${note ? ` (${note})` : ""}${about ? `  ${about}` : ""}`,
		);
	}
	if (properties.some(([, property]) => hasNesting(property))) {
		lines.push("", `Input schema: ${JSON.stringify(schema)}`);
	}
	return lines.join("\n");
}
