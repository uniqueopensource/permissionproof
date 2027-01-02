import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { get } from "node:http";
import {
	mkdtempSync,
	writeFileSync,
	mkdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { parse, stringify } from "yaml";
import { join, resolve } from "node:path";
import { checkPostgres } from "../examples/postgresql/test.mjs";
import { checkGraphQL } from "../examples/graphql/test.mjs";
import { demoConfig, runDemo } from "../dist/examples/shop/index.js";
import { format, formats } from "../dist/packages/reporting/index.js";
import { discover } from "../dist/packages/discovery/index.js";
import { restRead } from "../dist/packages/adapters/index.js";
import { serveDashboard } from "../dist/packages/dashboard/index.js";

test("dashboard accepts only local hosts at its own port and root path", async (t) => {
	const server = serveDashboard("local report", 0);
	t.after(() => server.close());
	await once(server, "listening");
	const { port } = server.address();
	const local = `localhost:${port}`;
	for (const [host, path, status] of [
		[`127.0.0.1:${port}`, "/", 200],
		[local, "/", 200],
		[local, "/?x=1", 200],
		[`127.0.0.1:${port}`, "/?x=1", 200],
		[`localhost.example:${port}`, "/", 404],
		["localhost", "/", 404],
		[`localhost:${port - 1}`, "/", 404],
		[local, "/other?x=1", 404],
		[local, "//other", 404],
	]) {
		const req = get({ host: "127.0.0.1", port, path, headers: { Host: host } });
		const [res] = await once(req, "response");
		let body = "";
		for await (const chunk of res) body += chunk;
		assert.equal(res.statusCode, status, host + path);
		if (status === 200) {
			assert.equal(body, "local report");
			assert.equal(res.headers["cache-control"], "no-store");
		} else {
			assert.match(res.headers["content-type"], /^text\/plain/);
			assert.match(body, /not found/i);
			assert.doesNotMatch(body, /local report/);
		}
	}
});
test("JUnit preserves decision details, escaping and skipped checks", async () => {
	const { report } = await runDemo("regression");
	const failed = report.rows.find((row) => row.status === "failed");
	const xml = format(
		{
			...report,
			selected: 2,
			counts: { ...report.counts, skipped: 1 },
			rows: [
				{ ...failed, actor: 'A & <B> "C"' },
				{ ...failed, id: "later", status: "skipped" },
			],
		},
		"junit",
	);
	assert.ok(xml.includes('timestamp="' + report.timestamp + '"'));
	assert.ok(xml.includes('time="' + report.durationMs / 1000 + '"'));
	assert.match(xml, /Actor: A &amp; &lt;B&gt; &quot;C&quot;/);
	for (const key of [
		"resource",
		"action",
		"expected",
		"observed",
		"severity",
	]) {
		assert.ok(xml.includes(key.slice(1) + ": " + failed[key]), key);
	}
	assert.match(xml, /Advice: Review the handler/);
	assert.match(xml, /<skipped message="skipped"\/>/);
});

const cli = resolve("dist/cli.js");
const invoke = (...args) =>
	spawnSync(process.execPath, [cli, ...args], {
		encoding: "utf8",
		timeout: 20000,
	});
test("in-process GraphQL field evidence and non-admin PostgreSQL RLS", async () => {
	assert.equal((await checkGraphQL()).counts.passed, 1);
	assert.equal((await checkPostgres()).regression.counts.failed, 1);
});
test("REST observation rejects ambiguous bodies and service faults", async () => {
	const run = (r) =>
		restRead(
			r,
			true,
			(b) => b?.id === "fixture",
			(b) => b?.code === "denied",
		);
	assert.equal(
		(await run(new Response("maintenance", { status: 503 }))).kind,
		"infrastructure-error",
	);
	assert.equal((await run(new Response("html"))).kind, "inconclusive");
	assert.equal(
		(await run(Response.json({ code: "other" }, { status: 403 }))).kind,
		"inconclusive",
	);
	assert.equal(
		(await run(Response.json({ code: "denied" }, { status: 403 }))).decision,
		"deny",
	);
});
test("REST 404 denial needs explicit consent and a known fixture", async () => {
	const run = (body, fixturePresent = true, options) =>
		restRead(
			Response.json(body, { status: 404 }),
			fixturePresent,
			(b) => b?.id === "fixture",
			(b) => b?.code === "hidden",
			options,
		);
	const hidden = { code: "hidden" };
	const optIn = { denyOn404: true };
	assert.equal((await run(hidden)).kind, "inconclusive");
	assert.equal((await run(hidden, false, optIn)).kind, "inconclusive");
	assert.equal((await run({}, true, optIn)).kind, "inconclusive");
	assert.deepEqual(await run(hidden, true, optIn), {
		kind: "read",
		fixturePresent: true,
		visible: false,
		decision: "deny",
	});
	const leaked = await run({ id: "fixture" }, true, optIn);
	assert.equal(leaked.visible, true);
});
test("missing inputs name only the supplied file or the default contracts", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pp-missing-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const missing = (...args) => {
		const result = spawnSync(process.execPath, [cli, ...args], {
			cwd: dir,
			encoding: "utf8",
		});
		assert.equal(result.status, 2);
		assert.match(result.stderr, /not found/i);
		assert.ok(!result.stderr.includes(dir));
		return result.stderr;
	};
	for (const cmd of ["test", "validate"]) {
		const message = missing(cmd);
		for (const ext of ["yml", "yaml", "json"])
			assert.ok(message.includes("permissionproof." + ext));
		assert.match(message, /permissionproof init/);
	}
	const args = ["test", "--config", "my policy.yml", "--evidence", "data.json"];
	assert.match(missing(...args), /my policy\.yml/);
	writeFileSync(join(dir, "my policy.yml"), JSON.stringify(demoConfig()));
	assert.match(missing(...args), /data\.json/);
	assert.match(missing("report", "--run", "old.json"), /old\.json/);
});
test("init writes commented YAML or the original JSON template", () => {
	const dir = mkdtempSync(join(tmpdir(), "pp-init-"));
	try {
		const expected = demoConfig();
		expected.project = "my-project";
		expected.environment = "local";
		for (const extension of ["yml", "yaml", "json"]) {
			const file = join(dir, "policy." + extension);
			assert.equal(invoke("init", "--yes", "--out", file).status, 0);
			const text = readFileSync(file, "utf8");
			if (extension === "json") {
				assert.equal(text, JSON.stringify(expected, null, 2) + "\n");
			} else {
				for (const key of Object.keys(expected)) {
					assert.match(text, new RegExp("^# .+\\n" + key + ":", "m"));
				}
				assert.deepEqual(parse(text), expected);
			}
			assert.equal(invoke("validate", "--config", file).status, 0);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("CLI commands operate on actual runs; exports retain semantics", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pp-"));
	try {
		const c = join(dir, "permissionproof.yml"),
			a = join(dir, "a.json"),
			b = join(dir, "b.json");
		assert.equal(invoke("init", "--yes", "--out", c).status, 0);
		assert.equal(invoke("init", "--yes", "--out", c).status, 2);
		assert.equal(invoke("validate", "--config", c).status, 0);
		assert.equal(invoke("test", "--config", c).status, 3);
		assert.equal(invoke("test", "--demo", "regression", "--save", a).status, 1);
		assert.equal(invoke("test", "--demo", "corrected", "--save", b).status, 0);
		assert.equal(
			JSON.parse(invoke("compare", "--before", a, "--after", b).stdout).resolved
				.length,
			1,
		);
		assert.match(
			invoke("explain", "--run", a, "--id", "owner-read").stdout,
			/handler/,
		);
		for (const cmd of ["--help", "version", "doctor", "discover"])
			assert.equal(invoke(cmd).status, 0);
		assert.equal(invoke("typo").status, 2);
		const report = (await runDemo("regression")).report;
		for (const f of formats) {
			const output = format(report, f);
			assert.ok(output.length > 0);
		}
		assert.equal(JSON.parse(format(report, "sarif")).runs[0].results.length, 1);
		assert.match(format(report, "junit"), /failures="1"/);
		const h = join(dir, "report.html");
		assert.equal(
			invoke("report", "--run", a, "--format", "html", "--out", h).status,
			0,
		);
		assert.match(readFileSync(h, "utf8"), /Content-Security-Policy/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
test("minimum declared coverage is opt-in and preserves evidence and gate priority", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pp-coverage-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const { config, evidence } = await runDemo("corrected");
	const regression = (await runDemo("regression")).evidence;
	const policy = join(dir, "policy.json"),
		input = join(dir, "evidence.json"),
		run = join(dir, "run.json");
	writeFileSync(policy, JSON.stringify(config));
	const write = (value) => writeFileSync(input, JSON.stringify(value));
	const check = (...args) =>
		invoke("test", "--config", policy, "--evidence", input, ...args);
	const partial = { ...evidence, entries: evidence.entries.slice(0, 10) };
	write(partial);
	assert.equal(evidence.entries.length, 25);
	assert.equal(check().status, 3);
	const atGoal = check("--min-coverage", "40", "--save", run);
	assert.equal(atGoal.status, 0, atGoal.stderr);
	assert.match(atGoal.stdout, /Coverage goal: 40% · Current: 40% · goal met/);
	assert.match(atGoal.stdout, /15 undecided/);
	const report = JSON.parse(
		invoke("report", "--run", run, "--format", "json").stdout,
	);
	assert.equal(report.coverage, 0.4);
	assert.equal(report.minimumCoverage, 0.4);
	assert.equal(report.counts.inconclusive, 15);
	assert.match(
		invoke("report", "--run", run, "--format", "markdown").stdout,
		/Coverage goal: 40%/,
	);
	assert.match(
		invoke("report", "--run", run, "--format", "html").stdout,
		/Goal 40% \(met\)/,
	);
	assert.equal(check("--min-coverage", "40.01").status, 3);
	assert.equal(check("--min-coverage", "39.99").status, 0);
	assert.equal(check("--min-coverage", "100").status, 3);
	for (const invalid of [
		"",
		"0",
		"-1",
		"101",
		"NaN",
		"Infinity",
		"1e2",
		"0x64",
		" ",
	])
		assert.equal(check("--min-coverage", invalid).status, 2, invalid);
	assert.equal(check("--min-coverage").status, 2);
	write(evidence);
	assert.equal(check("--min-coverage", "100").status, 0);
	assert.equal(check("--layer", "api").status, 0);
	assert.equal(
		check("--layer", "api", "--min-coverage", "100", "--save", run).status,
		3,
	);
	const filtered = JSON.parse(
		invoke("report", "--run", run, "--format", "json").stdout,
	);
	assert.ok(filtered.selected > 0 && filtered.selected < 25);
	assert.equal(filtered.coverage, filtered.selected / 25);
	assert.equal(filtered.minimumCoverage, 1);
	assert.equal(check("--role", "none", "--min-coverage", "1").status, 3);
	write({ ...evidence, entries: [] });
	assert.equal(check("--min-coverage", "1").status, 3);
	write(regression);
	assert.equal(check("--fail-on", "critical").status, 0);
	assert.equal(check("--min-coverage", "1", "--fail-on", "critical").status, 1);
	const mismatch = regression.entries.find(
		(entry, i) =>
			JSON.stringify(entry.observation) !==
			JSON.stringify(evidence.entries[i].observation),
	);
	assert.ok(mismatch);
	write({ ...regression, entries: [mismatch] });
	assert.equal(check("--min-coverage", "100").status, 1);
	const other = evidence.entries.find(
		(entry) =>
			entry.requirement !== mismatch.requirement ||
			entry.layer !== mismatch.layer,
	);
	write({
		...regression,
		entries: [
			mismatch,
			{ ...other, observation: { kind: "infrastructure-error" } },
		],
	});
	assert.equal(check("--min-coverage", "1").status, 2);
	write({ ...partial, policy: "bad-digest" });
	assert.equal(check("--min-coverage", "1").status, 2);
});

test("the CLI and bundled Action accept one leading UTF-8 BOM", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pp-bom-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const { config, evidence } = await runDemo("corrected");
	const policy = join(dir, "policy.json");
	const input = join(dir, "evidence.json");
	const run = join(dir, "run.json");
	writeFileSync(policy, JSON.stringify(config));
	writeFileSync(input, "\uFEFF" + JSON.stringify(evidence));
	writeFileSync(run, "\uFEFF" + JSON.stringify({ config, evidence }));
	const check = () => invoke("test", "--config", policy, "--evidence", input);
	const action = () =>
		spawnSync(process.execPath, ["action/index.cjs"], {
			env: {
				...process.env,
				GITHUB_WORKSPACE: dir,
				GITHUB_SHA: "",
				GITHUB_STEP_SUMMARY: "",
				INPUT_CONFIG: "policy.json",
				INPUT_EVIDENCE: "evidence.json",
			},
		});
	assert.equal(check().status, 0);
	assert.equal(invoke("report", "--run", run).status, 0);
	assert.equal(action().status, 0);
	writeFileSync(input, "\uFEFF{");
	assert.equal(check().status, 2);
	assert.equal(action().status, 2);
});
test("the bundled Action gives safe input errors in stderr and the job summary", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pp-action-errors-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const { config, evidence } = await runDemo("corrected");
	const summary = join(dir, "summary.md");
	writeFileSync(join(dir, "policy.json"), JSON.stringify(config));
	writeFileSync(join(dir, "evidence.json"), JSON.stringify(evidence));
	writeFileSync(join(dir, "broken-policy.json"), '{"SYNTHETIC_PRIVATE_VALUE":');
	writeFileSync(
		join(dir, "broken-evidence.json"),
		'{"SYNTHETIC_PRIVATE_VALUE":',
	);
	writeFileSync(
		join(dir, "invalid-evidence.json"),
		JSON.stringify({ ...evidence, commit: "SYNTHETIC_PRIVATE_VALUE" }),
	);
	for (const [overrides, message] of [
		[
			{ INPUT_CONFIG: "missing-policy.json" },
			"PermissionProof input file is missing",
		],
		[
			{ INPUT_EVIDENCE: "missing-evidence.json" },
			"PermissionProof input file is missing",
		],
		[
			{ INPUT_EVIDENCE: "../SYNTHETIC_PRIVATE_VALUE.json" },
			"PermissionProof input path is outside the workspace",
		],
		[
			{ INPUT_CONFIG: join(dir, "policy.json") },
			"PermissionProof input path is outside the workspace",
		],
		[
			{ INPUT_CONFIG: "broken-policy.json" },
			"PermissionProof contract is invalid",
		],
		[
			{ INPUT_EVIDENCE: "broken-evidence.json" },
			"PermissionProof evidence is invalid",
		],
		[
			{ INPUT_EVIDENCE: "invalid-evidence.json" },
			"PermissionProof evidence is invalid",
		],
		[
			{ GITHUB_SHA: "b".repeat(40) },
			"PermissionProof evidence commit does not match GITHUB_SHA",
		],
	]) {
		writeFileSync(summary, "");
		const result = spawnSync(process.execPath, ["action/index.cjs"], {
			encoding: "utf8",
			env: {
				...process.env,
				GITHUB_WORKSPACE: dir,
				GITHUB_SHA: "",
				GITHUB_STEP_SUMMARY: summary,
				INPUT_CONFIG: "policy.json",
				INPUT_EVIDENCE: "evidence.json",
				...overrides,
			},
		});
		assert.equal(result.status, 2);
		assert.equal(result.stderr.trim(), message);
		assert.equal(result.stdout.trim(), "");
		assert.equal(
			readFileSync(summary, "utf8"),
			`## PermissionProof\n\n${message}\n`,
		);
		assert.doesNotMatch(
			result.stderr + result.stdout + readFileSync(summary, "utf8"),
			/SYNTHETIC_PRIVATE_VALUE/,
		);
	}
});
test("discovery ignores executable hooks and secret files", () => {
	const dir = mkdtempSync(join(tmpdir(), "pp-scan-"));
	try {
		mkdirSync(join(dir, "src"));
		writeFileSync(
			join(dir, "package.json"),
			JSON.stringify({
				scripts: { install: "untrusted" },
				dependencies: { react: "1", express: "1" },
			}),
		);
		writeFileSync(join(dir, ".env"), "private");
		writeFileSync(join(dir, "src", "firestore.rules"), "");
		const scan = discover(dir);
		assert.deepEqual(
			scan.findings.map((f) => f.technology),
			["express", "react", "firestore"],
		);
		assert.ok(!JSON.stringify(scan).includes("private"));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
test("discovery recognizes OpenAPI yml and framework dependencies", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pp-scan-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	writeFileSync(join(dir, "openapi.yml"), "");
	writeFileSync(
		join(dir, "package.json"),
		JSON.stringify({
			dependencies: {
				fastify: "1",
				"@nestjs/core": "1",
				"@prisma/client": "1",
			},
			devDependencies: { "drizzle-orm": "1", svelte: "1", mongoose: "1" },
		}),
	);
	assert.deepEqual(discover(dir).findings, [
		{ technology: "openapi", path: "openapi.yml", basis: "filename" },
		...["drizzle", "fastify", "mongoose", "nestjs", "prisma", "svelte"].map(
			(technology) => ({ technology, path: "package.json", basis: "manifest" }),
		),
	]);
});

test("discovery reads Python dependencies and ignores comments and metadata", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pp-scan-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	writeFileSync(
		join(dir, "pyproject.toml"),
		`[project]
name = "django"
description = """
[tool.poetry.dependencies]
django = "*"
"""
dependencies = [
  # "django",
  "django-filter", # "django"
  'FastAPI[standard]>=0.100',
]
[dependency-groups]
dev = [{ include-group = "django" }]
[tool.poetry.dependencies]
# django = "*"
`,
	);
	writeFileSync(
		join(dir, "requirements.txt"),
		"# fastapi\nDjango>=4 # fastapi\n",
	);
	assert.deepEqual(discover(dir).findings, [
		{ technology: "fastapi", path: "pyproject.toml", basis: "manifest" },
		{ technology: "django", path: "requirements.txt", basis: "manifest" },
	]);
});

test("discovery recognizes Python dependency tables and respects the byte limit", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pp-scan-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, "pyproject.toml");
	const manifest = `[project.optional-dependencies]
web = ["Django>=4", "django"]
[tool.poetry.dependencies]
fastapi = { version = "^0.100" }
`;
	writeFileSync(file, manifest);
	assert.deepEqual(discover(dir).findings, [
		{ technology: "django", path: "pyproject.toml", basis: "manifest" },
		{ technology: "fastapi", path: "pyproject.toml", basis: "manifest" },
	]);
	writeFileSync(file, manifest.padEnd(100000));
	assert.deepEqual(discover(dir).findings, []);
});
test("SARIF results point at the line of the requirement", async () => {
	const root = mkdtempSync(join(tmpdir(), "pp-sarif-"));
	const dir = join(root, "my policies");
	mkdirSync(dir);
	mkdirSync(join(root, ".git"));
	try {
		const { config, evidence } = await runDemo("regression");
		writeFileSync(join(dir, "ev.json"), JSON.stringify(evidence));
		const files = {
			"permissionproof.json": JSON.stringify(config, null, 2),
			"permissionproof.yml": stringify(config),
		};
		for (const [file, text] of Object.entries(files)) {
			writeFileSync(join(dir, file), text);
			const run = spawnSync(
				process.execPath,
				[
					cli,
					"test",
					"--config",
					file,
					"--evidence",
					"ev.json",
					"--format",
					"sarif",
				],
				{ encoding: "utf8", cwd: dir },
			);
			const results = JSON.parse(run.stdout).runs[0].results;
			assert.equal(results.length, 1);
			const id = results[0].partialFingerprints.permissionCheck.split("/")[0];
			const loc = results[0].locations[0].physicalLocation;
			assert.equal(loc.artifactLocation.uri, "my%20policies/" + file);
			assert.ok(text.split("\n")[loc.region.startLine - 1].includes(id));
			assert.ok(loc.region.startLine > 1);
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
test("MCP supports initialization, discovery, evidence tools and sanitized errors", async () => {
	const { config, evidence } = await runDemo();
	const messages = [
		{ method: "initialize", params: { protocolVersion: "2025-06-18" } },
		{ method: "tools/list" },
		{
			method: "tools/call",
			params: { name: "evaluate_evidence", arguments: { config, evidence } },
		},
		{
			method: "tools/call",
			params: {
				name: "validate_policy",
				arguments: { config: { token: "RAW_SECRET_SAMPLE" } },
			},
		},
		{ method: "no-method" },
	]
		.map((x, id) => JSON.stringify({ jsonrpc: "2.0", id, ...x }))
		.join("\n");
	const p = spawnSync(process.execPath, ["dist/mcp.js"], {
		input: messages + "\n",
		encoding: "utf8",
	});
	assert.equal(p.status, 0);
	const responses = p.stdout
		.trim()
		.split("\n")
		.map((x) => JSON.parse(x));
	assert.equal(responses[1].result.tools.length, 4);
	assert.equal(
		JSON.parse(responses[2].result.content[0].text).counts.passed,
		25,
	);
	assert.equal(responses[3].result.isError, true);
	assert.equal(responses[4].error.code, -32601);
	assert.ok(!p.stdout.includes("RAW_SECRET_SAMPLE"));
});

test("commands that do not run the shop write nothing to stderr", () => {
	const d = mkdtempSync(join(tmpdir(), "permissionproof-stderr-"));
	try {
		const c = join(d, "policy.yml");
		const a = join(d, "a.json");
		invoke("init", "--yes", "--out", c);
		invoke("test", "--demo", "corrected", "--save", a);
		for (const args of [
			["version"],
			["validate", "--config", c],
			["report", "--run", a],
			["compare", "--before", a, "--after", a],
		]) {
			const { status, stderr } = invoke(...args);
			assert.deepEqual([args[0], status, stderr], [args[0], 0, ""]);
		}
	} finally {
		rmSync(d, { recursive: true, force: true });
	}
});

test("CLI and Action enforce freshness and report age with a fixed clock", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pp-age-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const { config, evidence } = await runDemo("corrected");
	const now = Date.UTC(2026, 0, 1);
	const clock = `--import=data:text/javascript,Date.now=()=>${now}`;
	const summary = join(dir, "summary.md");
	writeFileSync(join(dir, "policy.json"), JSON.stringify(config));
	for (const [age, limit, status, message] of [
		[3600, "3600", 0, /Evidence age: 3600 seconds/],
		[3601, "3600", 2, /Stale evidence.*3601 seconds.*3600 seconds/],
		[-61, "", 2, /61 seconds in the future/],
		[0, "1h", 2, /max-age-seconds must be a positive whole number/],
	]) {
		writeFileSync(summary, "");
		const timestamp = new Date(now - age * 1000).toISOString();
		writeFileSync(
			join(dir, "evidence.json"),
			JSON.stringify({ ...evidence, timestamp }),
		);
		const cli = spawnSync(
			process.execPath,
			[
				clock,
				resolve("dist/cli.js"),
				"test",
				"--config",
				"policy.json",
				"--evidence",
				"evidence.json",
				...(limit ? ["--max-age-seconds", limit] : []),
			],
			{ cwd: dir, encoding: "utf8" },
		);
		const action = spawnSync(process.execPath, [clock, "action/index.cjs"], {
			encoding: "utf8",
			env: {
				...process.env,
				GITHUB_WORKSPACE: dir,
				GITHUB_SHA: "",
				GITHUB_STEP_SUMMARY: summary,
				INPUT_CONFIG: "policy.json",
				INPUT_EVIDENCE: "evidence.json",
				"INPUT_MAX-AGE-SECONDS": limit,
			},
		});
		for (const result of [cli, action]) {
			assert.equal(result.status, status, result.stderr);
			assert.match(status ? result.stderr : result.stdout, message);
		}
		assert.match(readFileSync(summary, "utf8"), message);
	}
});
