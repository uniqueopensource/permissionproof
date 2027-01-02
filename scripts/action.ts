import { realpathSync, appendFileSync } from "node:fs";
import { resolve, relative, isAbsolute, sep } from "node:path";
import {
	loadConfig,
	boundedRead,
	type Severity,
} from "../packages/config/index.js";
import {
	evaluate,
	EvidenceAgeError,
	gate,
	parseMaxAgeSeconds,
} from "../packages/core/index.js";
const messages = {
	missing: "PermissionProof input file is missing",
	outside: "PermissionProof input path is outside the workspace",
	contract: "PermissionProof contract is invalid",
	evidence: "PermissionProof evidence is invalid",
	commit: "PermissionProof evidence commit does not match GITHUB_SHA",
} as const;
class InputError extends Error {
	constructor(readonly kind: keyof typeof messages) {
		super(messages[kind]);
	}
}
function missing(error: unknown): boolean {
	return (
		!!error &&
		typeof error === "object" &&
		"code" in error &&
		(error.code === "ENOENT" || error.code === "ENOTDIR")
	);
}
function contained(root: string, path: string): boolean {
	const rel = relative(root, path);
	return (
		!!rel && rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel)
	);
}
function validateInput<T>(kind: "contract" | "evidence", fn: () => T): T {
	try {
		return fn();
	} catch (error) {
		if (error instanceof EvidenceAgeError) throw error;
		throw new InputError(missing(error) ? "missing" : kind);
	}
}
try {
	const root = realpathSync(process.env.GITHUB_WORKSPACE ?? process.cwd());
	const local = (name: string) => {
		const supplied = process.env["INPUT_" + name];
		if (!supplied) throw new InputError("missing");
		const candidate = resolve(root, supplied);
		if (isAbsolute(supplied) || !contained(root, candidate))
			throw new InputError("outside");
		let path: string;
		try {
			path = realpathSync(candidate);
		} catch (error) {
			throw new InputError(
				missing(error)
					? "missing"
					: name === "CONFIG"
						? "contract"
						: "evidence",
			);
		}
		if (!contained(root, path)) throw new InputError("outside");
		return path;
	};
	const configPath = local("CONFIG");
	const config = validateInput("contract", () => loadConfig(configPath));
	const evidencePath = local("EVIDENCE");
	const r = validateInput("evidence", () =>
		evaluate(config, JSON.parse(boundedRead(evidencePath)), {
			maxAgeSeconds: parseMaxAgeSeconds(
				process.env["INPUT_MAX-AGE-SECONDS"] || undefined,
			),
		}),
	);
	if (process.env.GITHUB_SHA && r.commit !== process.env.GITHUB_SHA)
		throw new InputError("commit");
	const code = gate(r, (process.env["INPUT_FAIL-ON"] ?? "low") as Severity);
	const summary = [
		"## PermissionProof",
		"",
		r.project + " · " + r.environment,
		"",
		`Evidence age: ${r.evidenceAgeSeconds} seconds`,
		"",
		r.counts.passed +
			" passed · " +
			r.counts.failed +
			" failed · " +
			r.selected +
			" selected / " +
			r.declared +
			" declared",
		"",
		...r.rows
			.filter((row) => row.status !== "passed")
			.slice(0, 100)
			.map(
				(row) =>
					"- " +
					row.id +
					" / " +
					row.layer +
					" · " +
					row.status +
					" · " +
					row.reason,
			),
	].join("\n");
	console.log(summary);
	if (process.env.GITHUB_STEP_SUMMARY)
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
	process.exitCode = code;
} catch (error) {
	const message =
		error instanceof InputError || error instanceof EvidenceAgeError
			? error.message
			: "PermissionProof could not validate the configured workspace inputs";
	console.error(message);
	if (process.env.GITHUB_STEP_SUMMARY) {
		try {
			appendFileSync(
				process.env.GITHUB_STEP_SUMMARY,
				`## PermissionProof\n\n${message}\n`,
			);
		} catch {
			// Do not hide the original validation failure or expose a summary path.
		}
	}
	process.exitCode = 2;
}
