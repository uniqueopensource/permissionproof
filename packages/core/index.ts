import {
	digest,
	isId,
	validate,
	type Config,
	type Decision,
	type Layer,
	type Severity,
} from "../config/index.js";
export { digest, validate };
export type { Config, Layer };
export const statuses = [
	"passed",
	"failed",
	"skipped",
	"unsupported",
	"inconclusive",
	"infrastructure-error",
] as const;
export type Status = (typeof statuses)[number];
export const levels: Severity[] = ["low", "medium", "high", "critical"];
export type Observation =
	| {
			kind: "read";
			fixturePresent: boolean;
			visible: boolean;
			decision: Decision;
	  }
	| {
			kind: "change";
			fixturePresent: boolean;
			changed: boolean;
			intended: boolean;
			decision: Decision;
	  }
	| {
			kind: "skipped" | "unsupported" | "inconclusive" | "infrastructure-error";
	  };
export interface Entry {
	requirement: string;
	layer: Layer;
	observation: Observation;
}
export interface Evidence {
	version: 1;
	policy: string;
	run: string;
	commit: string | null;
	timestamp: string;
	entries: Entry[];
}
export interface Row {
	id: string;
	layer: Layer;
	mapping: string;
	actor: string;
	role: string;
	resource: string;
	action: string;
	relation: string;
	severity: Severity;
	expected: Decision;
	observed: Decision | null;
	status: Status;
	reason: string;
}
export interface Filters {
	role?: string;
	resource?: string;
	layer?: string;
}
function record(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}
function keys(v: Record<string, unknown>, allowed: string[]) {
	return (
		Object.keys(v).length === allowed.length &&
		allowed.every((k) => Object.hasOwn(v, k))
	);
}
function isObservation(v: unknown): v is Observation {
	if (!record(v)) return false;
	if (
		["skipped", "unsupported", "inconclusive", "infrastructure-error"].includes(
			String(v.kind),
		)
	)
		return keys(v, ["kind"]);
	if (v.decision !== "allow" && v.decision !== "deny") return false;
	if (typeof v.fixturePresent !== "boolean") return false;
	if (v.kind === "read")
		return (
			keys(v, ["kind", "decision", "visible", "fixturePresent"]) &&
			typeof v.visible === "boolean"
		);
	return (
		v.kind === "change" &&
		keys(v, ["kind", "decision", "changed", "intended", "fixturePresent"]) &&
		typeof v.changed === "boolean" &&
		typeof v.intended === "boolean"
	);
}
export function evidenceFor(
	config: Config,
	entries: Entry[],
	run = "local",
	commit: string | null = null,
): Evidence {
	return {
		version: 1,
		policy: digest(config),
		run,
		commit,
		timestamp: new Date().toISOString(),
		entries,
	};
}
function indexEvidence(config: Config, input: unknown, maxAgeSeconds?: number) {
	if (
		!record(input) ||
		!keys(input, [
			"version",
			"policy",
			"run",
			"commit",
			"timestamp",
			"entries",
		])
	)
		throw Error("Invalid evidence envelope");
	if (input.version !== 1) throw Error("Invalid evidence version");
	if (input.policy !== digest(config))
		throw Error("Evidence policy digest mismatch");
	if (!isId(input.run)) throw Error("Invalid evidence run");
	if (
		input.commit !== null &&
		(typeof input.commit !== "string" ||
			!/^[a-f0-9]{40}([a-f0-9]{24})?$/.test(input.commit))
	)
		throw Error("Invalid evidence commit");
	if (
		typeof input.timestamp !== "string" ||
		!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(input.timestamp)
	)
		throw Error("Invalid evidence timestamp");
	const evidenceAgeSeconds = checkAge(input.timestamp, maxAgeSeconds);
	if (!Array.isArray(input.entries) || input.entries.length > 6000)
		throw Error("Invalid evidence entries");
	const known = new Map(config.requirements.map((r) => [r.id, r]));
	const result = new Map<string, Observation>();
	const fields = ["requirement", "layer", "observation"];
	for (const [index, e] of input.entries.entries()) {
		const location = `Evidence entry ${index + 1}`;
		if (!record(e)) throw Error(`${location}: Expected an object`);
		if (!keys(e, fields)) {
			const missing = fields.find((field) => !Object.hasOwn(e, field));
			if (missing) throw Error(`${location}: Missing ${missing}`);
			throw Error(`${location}: Unexpected field`);
		}
		if (!isId(e.requirement)) throw Error(`${location}: Invalid requirement`);
		const requirement = known.get(e.requirement);
		if (!requirement) throw Error(`${location}: Unknown requirement`);
		if (!isId(e.layer) || !Object.hasOwn(requirement.layers, e.layer))
			throw Error(`${location}: Unmapped layer`);
		if (!isObservation(e.observation))
			throw Error(`${location}: Invalid observation`);
		const k = e.requirement + "/" + e.layer;
		if (result.has(k))
			throw Error(`${location}: Duplicate requirement and layer`);
		result.set(k, e.observation);
	}
	return { observations: result, evidenceAgeSeconds };
}
type Verdict = Pick<Row, "observed" | "status" | "reason">;
function verdict(
	expected: Decision,
	effect: "read" | "change",
	o?: Observation,
): Verdict {
	const unknown = (
		reason: string,
		status: Status = "inconclusive",
	): Verdict => ({ status, observed: null, reason });
	if (!o) return unknown("No observation supplied");
	if (o.kind !== "read" && o.kind !== "change")
		return unknown("Reported by evidence producer", o.kind);
	if (o.kind !== effect || !o.fixturePresent)
		return unknown("Operation or fixture precondition unverified");
	const exposed = o.kind === "read" ? o.visible : o.changed;
	if (exposed && expected === "deny")
		return {
			status: "failed",
			observed: "allow",
			reason:
				o.kind === "read"
					? "Restricted data visible"
					: "Restricted state changed",
		};
	if (exposed && o.decision === "deny")
		return {
			status: "failed",
			observed: "allow",
			reason: "Denial contradicted by side effect",
		};
	if (o.kind === "change" && o.changed && !o.intended)
		return {
			status: "failed",
			observed: "allow",
			reason: "Unexpected state change",
		};
	if (o.decision === "allow" && !exposed)
		return unknown("Success lacks confirming data or state");
	return {
		status: o.decision === expected ? "passed" : "failed",
		observed: o.decision,
		reason:
			o.decision === expected
				? "Decision and effect agree"
				: "Decision differs from policy",
	};
}
export class EvidenceAgeError extends Error {}

function validateMaxAge(seconds: number) {
	if (!Number.isSafeInteger(seconds) || seconds <= 0)
		throw new EvidenceAgeError(
			"max-age-seconds must be a positive whole number",
		);
	return seconds;
}

export function parseMaxAgeSeconds(value: string | undefined) {
	if (value === undefined) return undefined;
	return validateMaxAge(/^\d+$/.test(value) ? Number(value) : NaN);
}

const futureToleranceSeconds = 60;

function checkAge(timestamp: string, maxAgeSeconds?: number) {
	const time = Date.parse(timestamp);
	if (!Number.isFinite(time)) throw Error("Invalid evidence timestamp");
	const age = (Date.now() - time) / 1000;
	if (age < -futureToleranceSeconds)
		throw new EvidenceAgeError(
			`Evidence is ${-age} seconds in the future (tolerance ${futureToleranceSeconds} seconds)`,
		);
	if (maxAgeSeconds !== undefined && age > validateMaxAge(maxAgeSeconds))
		throw new EvidenceAgeError(
			`Stale evidence: age ${age} seconds exceeds maximum ${maxAgeSeconds} seconds`,
		);
	return Math.max(0, age);
}

export function evaluate(
	policy: Config,
	input: Evidence,
	filters: Filters & { maxAgeSeconds?: number } = {},
	minimumCoverage?: number,
) {
	if (
		minimumCoverage !== undefined &&
		(!Number.isFinite(minimumCoverage) ||
			minimumCoverage <= 0 ||
			minimumCoverage > 1)
	)
		throw Error("Minimum coverage must be greater than 0 and at most 100%");
	const start = performance.now(),
		config = validate(policy),
		{ observations, evidenceAgeSeconds } = indexEvidence(
			config,
			input,
			filters.maxAgeSeconds,
		);
	const rows: Row[] = [];
	let declared = 0;
	for (const r of config.requirements) {
		const role = config.identities[r.actor].role;
		for (const [key, mapping] of Object.entries(r.layers)) {
			declared++;
			const layer = key as Layer;
			if (
				(filters.role && role !== filters.role) ||
				(filters.layer && layer !== filters.layer) ||
				(filters.resource && r.resource !== filters.resource)
			)
				continue;
			rows.push({
				id: r.id,
				layer,
				mapping,
				actor: r.actor,
				role,
				resource: r.resource,
				action: r.action,
				relation: r.relation,
				severity: r.severity,
				expected: r.expect,
				...verdict(r.expect, r.effect, observations.get(r.id + "/" + layer)),
			});
		}
	}
	const counts = Object.fromEntries(statuses.map((s) => [s, 0])) as Record<
		Status,
		number
	>;
	const severity = { critical: 0, high: 0, medium: 0, low: 0 };
	for (const r of rows) {
		counts[r.status]++;
		if (r.status === "failed") severity[r.severity]++;
	}
	const decided = counts.passed + counts.failed;
	return {
		version: 1 as const,
		project: config.project,
		environment: config.environment,
		policy: input.policy,
		commit: input.commit,
		run: input.run,
		timestamp: input.timestamp,
		evidenceAgeSeconds,
		declared,
		selected: rows.length,
		counts,
		severity,
		passRate: decided ? counts.passed / decided : null,
		coverage: decided / declared,
		...(minimumCoverage === undefined ? {} : { minimumCoverage }),
		durationMs: Math.round((performance.now() - start) * 100) / 100,
		rows,
	};
}
export type Report = ReturnType<typeof evaluate>;
export function gate(report: Report, threshold: Severity = "low") {
	if (!levels.includes(threshold)) throw Error("Unknown severity threshold");
	if (report.counts["infrastructure-error"]) return 2;
	if (
		report.rows.some(
			(r) =>
				r.status === "failed" &&
				(report.minimumCoverage !== undefined ||
					levels.indexOf(r.severity) >= levels.indexOf(threshold)),
		)
	)
		return 1;
	if (
		!report.selected ||
		(report.minimumCoverage === undefined
			? report.rows.some((r) => !["failed", "passed"].includes(r.status))
			: report.coverage < report.minimumCoverage)
	)
		return 3;
	return 0;
}
export function compare(before: Report, after: Report) {
	if (
		before.project !== after.project ||
		before.environment !== after.environment
	)
		throw Error("Reports have different project or environment");
	const key = (r: Row) =>
		[
			r.id,
			r.layer,
			r.mapping,
			r.actor,
			r.role,
			r.resource,
			r.action,
			r.relation,
			r.expected,
		].join("/");
	const old = new Map(before.rows.map((r) => [key(r), r])),
		now = new Map(after.rows.map((r) => [key(r), r]));
	const introduced = after.rows.filter(
		(r) => r.status === "failed" && old.get(key(r))?.status !== "failed",
	);
	const persistent = after.rows.filter(
		(r) => r.status === "failed" && old.get(key(r))?.status === "failed",
	);
	const resolved = before.rows.filter(
		(r) => r.status === "failed" && now.get(key(r))?.status === "passed",
	);
	const unverified = before.rows.filter(
		(r) =>
			r.status === "failed" &&
			!["passed", "failed"].includes(now.get(key(r))?.status ?? ""),
	);
	return {
		introduced,
		persistent,
		resolved,
		unverified,
		coverageDelta: after.coverage - before.coverage,
	};
}
export function remediation(r: Row) {
	if (r.status !== "failed")
		return "Collect an observation from the mapped component if evidence is incomplete.";
	if (r.layer === "frontend")
		return "Check the role, session and ownership condition where this view is rendered.";
	if (r.layer === "api")
		return "Review the handler authorization decision and its returned fields or committed effects.";
	return "Review the database role, ownership predicate, tenant predicate and effective grants for this operation.";
}
