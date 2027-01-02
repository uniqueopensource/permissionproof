import { html, esc } from "../dashboard/index.js";
import { remediation, type Report } from "../core/index.js";
export const formats = [
	"text",
	"html",
	"json",
	"markdown",
	"junit",
	"sarif",
	"csv",
	"svg",
] as const;
/** Where the contract lives, so SARIF can point at each requirement. */
export interface Contract {
	file: string;
	lines: Record<string, number>;
}
export function format(r: Report, kind: string, contract?: Contract): string {
	const goal =
		r.minimumCoverage === undefined
			? []
			: [
					"Coverage goal: " +
						Number((r.minimumCoverage * 100).toPrecision(15)) +
						"% · Current: " +
						Number((r.coverage * 100).toPrecision(15)) +
						"% · " +
						(r.coverage >= r.minimumCoverage ? "goal met" : "below goal"),
				];
	switch (kind) {
		case "html":
			return html(r);
		case "json":
			return JSON.stringify(r, null, 2);
		case "junit":
			return (
				'<?xml version="1.0" encoding="UTF-8"?><testsuite name="' +
				esc(r.project) +
				'" tests="' +
				r.selected +
				'" timestamp="' +
				esc(r.timestamp) +
				'" time="' +
				r.durationMs / 1000 +
				'" failures="' +
				r.counts.failed +
				'" errors="' +
				r.counts["infrastructure-error"] +
				'" skipped="' +
				(r.counts.skipped + r.counts.unsupported + r.counts.inconclusive) +
				'">' +
				r.rows
					.map(
						(x) =>
							'<testcase classname="' +
							x.layer +
							'" name="' +
							esc(x.id) +
							'">' +
							(x.status === "passed"
								? ""
								: x.status === "failed"
									? '<failure message="' +
										esc(x.reason) +
										'">' +
										esc(
											[
												"Actor: " + x.actor,
												"Resource: " + x.resource,
												"Action: " + x.action,
												"Expected: " + x.expected,
												"Observed: " + (x.observed ?? "unknown"),
												"Severity: " + x.severity,
												"Advice: " + remediation(x),
											].join("\n"),
										) +
										"</failure>"
									: x.status === "infrastructure-error"
										? '<error message="Infrastructure error"/>'
										: '<skipped message="' + x.status + '"/>') +
							"</testcase>",
					)
					.join("") +
				"</testsuite>"
			);
		case "sarif":
			return JSON.stringify(
				{
					version: "2.1.0",
					$schema: "https://json.schemastore.org/sarif-2.1.0.json",
					runs: [
						{
							tool: {
								driver: {
									name: "PermissionProof",
									rules: [
										{
											id: "PP001",
											shortDescription: { text: "Permission mismatch" },
										},
									],
								},
							},
							invocations: [
								{ executionSuccessful: r.counts["infrastructure-error"] === 0 },
							],
							results: r.rows
								.filter((x) => x.status === "failed")
								.map((x) => ({
									ruleId: "PP001",
									level: ["critical", "high"].includes(x.severity)
										? "error"
										: "warning",
									message: {
										text:
											x.id +
											" / " +
											x.layer +
											": " +
											x.reason +
											". " +
											remediation(x),
									},
									...(contract && {
										locations: [
											{
												physicalLocation: {
													artifactLocation: { uri: contract.file },
													region: { startLine: contract.lines?.[x.id] ?? 1 },
												},
											},
										],
									}),
									partialFingerprints: {
										permissionCheck: x.id + "/" + x.layer,
									},
									properties: { severity: x.severity, resource: x.resource },
								})),
						},
					],
				},
				null,
				2,
			);
		case "csv": {
			const rows = [
				[
					"requirement",
					"layer",
					"mapping",
					"role",
					"actor",
					"expected",
					"observed",
					"status",
					"severity",
				],
				...r.rows.map((x) => [
					x.id,
					x.layer,
					x.mapping,
					x.role,
					x.actor,
					x.expected,
					x.observed ?? "",
					x.status,
					x.severity,
				]),
			];
			return rows
				.map((row) =>
					row.map((s) => '"' + s.replaceAll('"', '""') + '"').join(","),
				)
				.join("\r\n");
		}
		case "markdown":
			return [
				"## PermissionProof · " + r.project,
				"",
				r.counts.passed +
					" passed · " +
					r.counts.failed +
					" failed · " +
					r.selected +
					" selected / " +
					r.declared +
					" declared",
				...goal,
				"",
				"| Requirement | Layer | Expected | Observed | Status |",
				"|---|---|---|---|---|",
				...r.rows.map(
					(x) =>
						"| " +
						[x.id, x.layer, x.expected, x.observed ?? "unknown", x.status].join(
							" | ",
						) +
						" |",
				),
			].join("\n");
		case "svg": {
			const msg = r.counts.failed
				? r.counts.failed + " failed"
				: r.coverage === 1
					? "passed"
					: "incomplete";
			return (
				'<svg xmlns="http://www.w3.org/2000/svg" width="200" height="24" role="img" aria-label="PermissionProof ' +
				msg +
				'"><rect width="200" height="24" rx="4" fill="#222825"/><text x="100" y="16" fill="white" text-anchor="middle" font-family="sans-serif" font-size="13">PermissionProof · ' +
				msg +
				"</text></svg>"
			);
		}
		case "text":
			return [
				"PermissionProof  /  " + r.project + "  /  " + r.environment,
				r.run + "   " + r.timestamp,
				`Evidence age: ${r.evidenceAgeSeconds} seconds`,
				"",
				r.counts.passed +
					" passed   " +
					r.counts.failed +
					" failed   " +
					(r.selected - r.counts.failed - r.counts.passed) +
					" undecided",
				r.selected +
					" selected / " +
					r.declared +
					" declared   " +
					Math.round(r.coverage * 100) +
					"% coverage",
				...goal,
				"",
				...r.rows
					.filter((x) => x.status !== "passed")
					.map(
						(x) =>
							x.status.toUpperCase() +
							"  " +
							x.id +
							" / " +
							x.layer +
							"  " +
							x.reason,
					),
			]
				.join("\n")
				.trimEnd();
		default:
			throw Error("Unknown report format");
	}
}
