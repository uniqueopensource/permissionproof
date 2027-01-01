import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import {
	mkdtempSync,
	writeFileSync,
	mkdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkPostgres } from "../examples/postgresql/test.mjs";
import { checkGraphQL } from "../examples/graphql/test.mjs";
import { demoConfig, runDemo } from "../dist/examples/shop/index.js";
import { format, formats } from "../dist/packages/reporting/index.js";
import { discover } from "../dist/packages/discovery/index.js";
import { restRead } from "../dist/packages/adapters/index.js";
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

test("dashboard moves off a busy default port, but never off a chosen one", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pp-port-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const run = join(dir, "run.json");
	assert.equal(invoke("test", "--demo", "corrected", "--save", run).status, 0);
	const hold = async (port) => {
		const server = createServer();
		// If another program already uses the port, it is busy as well.
		await new Promise((done) =>
			server
				.once("listening", done)
				.once("error", done)
				.listen(port, "127.0.0.1"),
		);
		t.after(() => server.close());
		return server.address()?.port ?? port;
	};

	await hold(4173);
	const child = spawn(process.execPath, [cli, "dashboard", "--run", run]);
	t.after(() => child.kill());
	const [line] = await Promise.race([
		once(child.stdout, "data"),
		once(child, "exit"),
	]);
	const [, port] = /127\.0\.0\.1:(\d+)\//.exec(String(line));
	assert.notEqual(port, "4173");
	assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200);

	const chosen = String(await hold(0));
	const busy = invoke("dashboard", "--run", run, "--port", chosen);
	assert.equal(busy.status, 2);
	assert.equal(busy.stdout, "");
	assert.ok(busy.stderr.includes(chosen));
	assert.match(busy.stderr, /--port/);
});
