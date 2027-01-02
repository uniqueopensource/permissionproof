import { createHash } from "node:crypto";
import {
	readFileSync,
	openSync,
	fstatSync,
	closeSync,
	lstatSync,
} from "node:fs";
import { Ajv, type ErrorObject } from "ajv";
import {
	LineCounter,
	isAlias,
	isMap,
	isPair,
	isScalar,
	isSeq,
	parseDocument,
	visit,
} from "yaml";
import schema from "./schema.json" with { type: "json" };

export type Layer = "frontend" | "api" | "database";
export type Decision = "allow" | "deny";
export type Severity = "low" | "medium" | "high" | "critical";
export interface Identity {
	role: string;
	tenant: string;
	session: "active" | "guest" | "expired";
}
export interface Requirement {
	id: string;
	actor: string;
	resource: string;
	action: string;
	relation: "own" | "peer" | "other-tenant" | "public" | "none";
	effect: "read" | "change";
	expect: Decision;
	severity: Severity;
	layers: Partial<Record<Layer, string>>;
}
export interface Config {
	version: 1;
	project: string;
	environment: string;
	identities: Record<string, Identity>;
	requirements: Requirement[];
}
const check = new Ajv({ allErrors: false }).compile(schema);
const checkAll = new Ajv({ allErrors: true }).compile(schema);
export const isId = (value: unknown): value is string =>
	typeof value === "string" && /^[a-z][a-z0-9-]{0,47}$/.test(value);
const maxDiagnostics = 10;

function describeError(input: unknown, error: ErrorObject): string {
	const { instancePath, keyword, params } = error;
	let where =
		instancePath.replace(/^\/identities\/[^/]*/, "/identities/{actor}") || "/";
	const match = /^\/requirements\/(\d+)(.*)$/.exec(instancePath);
	if (match) {
		const index = Number(match[1]);
		const id = (input as Config).requirements[index]?.id;
		where = `requirement ${isId(id) ? id : "#" + (index + 1)}${match[2]}`;
	}
	let detail = error.message ?? keyword;
	if (keyword === "required")
		detail = `missing field ${params.missingProperty}`;
	if (keyword === "additionalProperties") {
		const field = params.additionalProperty;
		detail =
			/^[a-zA-Z][\w-]{0,47}$/.test(field) &&
			!instancePath.startsWith("/identities")
				? `unknown field ${field}`
				: "unknown field";
	}
	if (keyword === "enum")
		detail = `expected one of ${params.allowedValues.join(", ")}`;
	if (keyword === "const") detail = `expected ${params.allowedValue}`;
	return `${where}: ${detail}`;
}

function invalid(messages: string[], total: number) {
	if (total > maxDiagnostics)
		messages.push(`… and ${total - maxDiagnostics} more`);
	return Error(`Invalid policy at ${messages.join("\n")}`);
}

export function validate(input: unknown): Config {
	if (!check(input)) {
		// Avoid pairwise uniqueItems comparisons beyond the schema limit.
		const list = (input as Partial<Config> | null)?.requirements;
		const oversized =
			Array.isArray(list) &&
			list.length > schema.properties.requirements.maxItems;
		if (!oversized) checkAll(input);
		const errors = (oversized ? check.errors : checkAll.errors) ?? [];
		throw invalid(
			errors
				.slice(0, maxDiagnostics)
				.map((error) => describeError(input, error)),
			errors.length,
		);
	}
	const config = input as unknown as Config;
	const seen = new Set<string>();
	const problems: string[] = [];
	for (const rule of config.requirements) {
		if (seen.has(rule.id)) problems.push(`Duplicate requirement ID ${rule.id}`);
		if (!Object.hasOwn(config.identities, rule.actor))
			problems.push("Unknown actor on " + rule.id);
		seen.add(rule.id);
	}
	if (problems.length)
		throw invalid(problems.slice(0, maxDiagnostics), problems.length);
	return config;
}
export function boundedRead(file: string, max = 4_000_000) {
	if (!lstatSync(file).isFile()) throw Error("Expected a regular input file");
	const fd = openSync(file, "r");
	try {
		const s = fstatSync(fd);
		if (!s.isFile() || s.size > max)
			throw Error("Input exceeds the size limit");
		return readFileSync(fd, "utf8").replace(/^\uFEFF/, "");
	} finally {
		closeSync(fd);
	}
}
export function parseConfig(source: string): Config {
	if (Buffer.byteLength(source) > 2_000_000)
		throw Error("Policy exceeds the size limit");
	// Parse JSON via the same YAML 1.2 parser so duplicate keys never silently override.
	const doc = parseDocument(source, {
		schema: "core",
		uniqueKeys: true,
		strict: true,
	});
	if (doc.errors.length || doc.warnings.length)
		throw Error("Invalid YAML/JSON syntax, tag or duplicate key");
	visit(doc, (_key, node, path) => {
		if (
			path.length > 30 ||
			isAlias(node) ||
			(node && typeof node === "object" && "tag" in node && node.tag) ||
			(isMap(node) &&
				node.items.some((p) => isPair(p) && String(p.key) === "<<"))
		)
			throw Error("Unsupported configuration structure");
	});
	return validate(doc.toJS({ maxAliasCount: 0 }));
}
/** 1-based line of each requirement in a YAML/JSON contract, keyed by ID. */
export function requirementLines(source: string): Record<string, number> {
	const lineCounter = new LineCounter();
	const doc = parseDocument(source, { schema: "core", lineCounter });
	const lines: Record<string, number> = {};
	const list = doc.get("requirements", true);
	for (const item of (isSeq(list) ? list.items : []) as unknown[])
		if (isMap(item)) {
			const pair = item.items.find(
				(p) => isScalar(p.key) && p.key.value === "id",
			);
			const id = pair?.value;
			if (isScalar(id) && isScalar(pair?.key) && pair.key.range)
				lines[String(id.value)] = lineCounter.linePos(pair.key.range[0]).line;
		}
	return lines;
}
export function loadConfig(file: string) {
	return parseConfig(boundedRead(file, 2_000_000));
}
function canonical(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonical);
	if (value && typeof value === "object")
		return Object.fromEntries(
			Object.entries(value)
				.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
				.map(([key, v]) => [key, canonical(v)]),
		);
	return value;
}
export function digest(config: Config) {
	return createHash("sha256")
		.update(JSON.stringify(canonical(config)))
		.digest("hex");
}
