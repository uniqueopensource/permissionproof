import test from "node:test";
import assert from "node:assert/strict";
import {
	evaluate,
	evidenceFor,
	gate,
	compare,
	remediation,
	digest,
	validate,
} from "../dist/packages/core/index.js";
import { parseConfig } from "../dist/packages/config/index.js";
import { runDemo, demoConfig } from "../dist/examples/shop/index.js";
const cfg = demoConfig(),
	pos = cfg.requirements[0];
test("policy errors name requirements and fields without exposing actors", () => {
	const actor = "private-user";
	const missing = { ...pos, id: "read-orders", actor };
	delete missing.severity;
	assert.throws(
		() =>
			validate({
				...cfg,
				identities: {
					[actor]: { role: "user", tenant: "store", session: "bad" },
				},
				requirements: [
					missing,
					{
						...pos,
						id: "edit-orders",
						actor,
						extra: "private-value",
						expect: "no",
					},
				],
			}),
		({ message }) => {
			assert.match(message, /read-orders.*severity/);
			assert.match(message, /edit-orders.*extra/);
			assert.match(message, /edit-orders.*expect.*allow.*deny/);
			assert.match(message, /session.*active.*guest.*expired/);
			assert.doesNotMatch(message, /private-user|private-value/);
			return true;
		},
	);
});
test("policy errors use a one-based position if the ID is missing", () => {
	const missing = { ...pos };
	delete missing.id;
	assert.throws(
		() => validate({ ...cfg, requirements: [pos, missing] }),
		/requirement #2: missing field id/,
	);
});
test("policy errors collect duplicate IDs and unknown actors without naming them", () => {
	const other = { ...pos, actor: "private-missing-actor" };
	assert.throws(
		() => validate({ ...cfg, requirements: [pos, other] }),
		({ message }) => {
			assert.match(message, /Duplicate requirement ID/);
			assert.match(message, /Unknown actor on/);
			assert.doesNotMatch(message, /private-missing-actor/);
			return true;
		},
	);
});
test("oversized policies report only the requirement limit", () => {
	const requirements = Array(2001).fill(pos);
	assert.throws(
		() => validate({ ...cfg, requirements }),
		/^Error: Invalid policy at \/requirements: [^\n]*2000[^\n]*$/,
	);
});
test("policy errors limit the number of diagnostics", () => {
	const requirements = Array.from({ length: 15 }, (_, i) => ({
		...pos,
		id: `order-${i}`,
		expect: "invalid",
	}));
	assert.throws(
		() => validate({ ...cfg, requirements }),
		({ message }) => {
			assert.match(message, /order-0\b/);
			assert.doesNotMatch(message, /order-14\b/);
			assert.match(message, /5 more/);
			return true;
		},
	);
});
function sample(o, expect = "allow", effect = "read") {
	const c = {
		...cfg,
		requirements: [{ ...pos, expect, effect, layers: { api: "orders" } }],
	};
	return evaluate(
		c,
		evidenceFor(
			c,
			o ? [{ requirement: pos.id, layer: "api", observation: o }] : [],
		),
	);
}
const read = (visible, decision, fixturePresent = true) => ({
	kind: "read",
	visible,
	decision,
	fixturePresent,
});
const change = (changed, intended, decision) => ({
	kind: "change",
	fixturePresent: true,
	changed,
	intended,
	decision,
});
for (const [name, obs, expected, effect, status, exit] of [
	["confirmed data", read(true, "allow"), "allow", "read", "passed", 0],
	["confirmed denial", read(false, "deny"), "deny", "read", "passed", 0],
	[
		"status without data",
		read(false, "allow"),
		"allow",
		"read",
		"inconclusive",
		3,
	],
	[
		"missing fixture",
		read(false, "deny", false),
		"deny",
		"read",
		"inconclusive",
		3,
	],
	["unexpected disclosure", read(true, "deny"), "deny", "read", "failed", 1],
	["contradictory data", read(true, "deny"), "allow", "read", "failed", 1],
	[
		"verified state change",
		change(true, true, "allow"),
		"allow",
		"change",
		"passed",
		0,
	],
	[
		"unintended state change",
		change(true, false, "allow"),
		"allow",
		"change",
		"failed",
		1,
	],
	[
		"denied mutation with side effect",
		change(true, true, "deny"),
		"deny",
		"change",
		"failed",
		1,
	],
	[
		"confirmed denied mutation",
		change(false, false, "deny"),
		"deny",
		"change",
		"passed",
		0,
	],
	[
		"operation mismatch",
		change(false, false, "deny"),
		"deny",
		"read",
		"inconclusive",
		3,
	],
	["unobserved requirement", null, "allow", "read", "inconclusive", 3],
	...["skipped", "unsupported", "inconclusive", "infrastructure-error"].map(
		(k) => [
			k,
			{ kind: k },
			"allow",
			"read",
			k,
			k === "infrastructure-error" ? 2 : 3,
		],
	),
])
	test(name, () => {
		const r = sample(obs, expected, effect);
		assert.equal(r.rows[0].status, status);
		assert.equal(gate(r), exit);
		assert.equal(r.coverage, ["passed", "failed"].includes(status) ? 1 : 0);
	});
test("reject ambiguous and sensitive inputs before reporting", () => {
	const base = evidenceFor(cfg, []);
	for (const bad of [
		{ ...base, version: 2 },
		{ ...base, token: "example" },
		{ ...base, commit: "main" },
		{ ...base, policy: "x" },
		{ ...base, run: "Bad Name" },
		{
			...base,
			entries: [
				{
					requirement: "unknown",
					layer: "api",
					observation: { kind: "skipped" },
				},
			],
		},
	])
		assert.throws(() => evaluate(cfg, bad));
	const ent = {
		requirement: pos.id,
		layer: "api",
		observation: read(true, "allow"),
	};
	for (const bad of [
		[ent, ent],
		[{ ...ent, observation: { ...ent.observation, headers: {} } }],
		[{ ...ent, observation: null }],
		[{ ...ent, layer: "constructor" }],
		[{ ...ent, observation: { kind: "skipped", logs: "private" } }],
	])
		assert.throws(() => evaluate(cfg, { ...base, entries: bad }));
});
const validEntry = {
	requirement: pos.id,
	layer: "api",
	observation: read(true, "allow"),
};
for (const [name, entry, message] of [
	["non-object entry", "sample-private-value", "Expected an object"],
	[
		"missing requirement",
		{ layer: "api", observation: validEntry.observation },
		"Missing requirement",
	],
	[
		"missing layer",
		{ requirement: pos.id, observation: validEntry.observation },
		"Missing layer",
	],
	[
		"missing observation",
		{ requirement: pos.id, layer: "api" },
		"Missing observation",
	],
	[
		"unexpected field",
		{ ...validEntry, "sample-private-name": "sample-private-value" },
		"Unexpected field",
	],
	[
		"invalid requirement",
		{ ...validEntry, requirement: "Sample Private Name" },
		"Invalid requirement",
	],
	[
		"unknown requirement",
		{ ...validEntry, requirement: "sample-unmapped" },
		"Unknown requirement",
	],
	["unmapped layer", { ...validEntry, layer: "databse" }, "Unmapped layer"],
	[
		"invalid observation",
		{ ...validEntry, observation: { kind: "sample-kind" } },
		"Invalid observation",
	],
	["duplicate entry", validEntry, "Duplicate requirement and layer"],
])
	test(`evidence identifies the entry for ${name}`, () => {
		const evidence = evidenceFor(cfg, [validEntry, entry]);
		assert.throws(() => evaluate(cfg, evidence), {
			message: `Evidence entry 2: ${message}`,
		});
	});
for (const [name, fields, message] of [
	[
		"unexpected envelope field",
		{ "sample-private-name": "sample-private-value" },
		"Invalid evidence envelope",
	],
	["invalid version", { version: 2 }, "Invalid evidence version"],
	["invalid run", { run: "Sample Private Run" }, "Invalid evidence run"],
	[
		"non-array entries",
		{ entries: "sample-private-value" },
		"Invalid evidence entries",
	],
	[
		"too many entries",
		{ entries: Array(6001).fill(validEntry) },
		"Invalid evidence entries",
	],
	[
		"changed contract",
		{ policy: digest({ ...cfg, project: "sample-other-project" }) },
		"Evidence policy digest mismatch",
	],
	[
		"timestamp without milliseconds",
		{ timestamp: "2025-01-02T03:04:05Z" },
		"Invalid evidence timestamp",
	],
	["invalid commit", { commit: "sample-branch" }, "Invalid evidence commit"],
])
	test(`evidence identifies ${name}`, () => {
		assert.throws(() => evaluate(cfg, { ...evidenceFor(cfg, []), ...fields }), {
			message,
		});
	});
test("YAML and JSON enforce one reviewed schema", () => {
	const c = structuredClone(cfg);
	assert.equal(parseConfig(JSON.stringify(c)).project, c.project);
	assert.equal(digest(c), digest({ ...c, project: c.project }));
	for (const bad of [
		"version: 1\nversion: 2",
		"a: &a [1]\nb: *a",
		"a: !custom hi",
		"[invalid",
		"a: {<<: {b: 1}}",
	])
		assert.throws(() => parseConfig(bad));
	assert.throws(() => validate({ ...c, token: "example" }));
	assert.throws(() => validate({ ...c, requirements: [pos, pos] }));
	assert.throws(() =>
		validate({ ...c, requirements: [{ ...pos, actor: "unknown" }] }),
	);
});
test("cross-layer grouping, threshold, comparison and changed scope", async () => {
	const before = (await runDemo("regression")).report,
		after = (await runDemo()).report;
	assert.equal(before.counts.failed, 1);
	assert.equal(after.counts.passed, 25);
	assert.equal(gate(before, "high"), 0);
	assert.throws(() => gate(after, "bogus"));
	assert.equal(compare(before, after).resolved.length, 1);
	assert.equal(compare(after, before).introduced.length, 1);
	assert.equal(compare(before, before).persistent.length, 1);
	assert.equal(compare(before, { ...after, rows: [] }).unverified.length, 1);
	assert.throws(() => compare(before, { ...after, project: "other" }));
	const { evidence } = await runDemo();
	const filtered = evaluate(cfg, evidence, {
		layer: "api",
		role: "customer",
		resource: "orders",
	});
	assert.ok(filtered.selected > 0 && filtered.coverage < 1);
	assert.equal(gate(evaluate(cfg, evidence, { role: "none" })), 3);
	for (const layer of ["api", "frontend", "database"])
		assert.ok(
			remediation({ ...before.rows[0], status: "failed", layer }).length > 20,
		);
	assert.ok(remediation(after.rows[0]).length > 20);
});

test("evidence age limits include the boundary and preserve digest and incomplete checks", (t) => {
	const now = Date.UTC(2026, 0, 1);
	t.mock.timers.enable({ apis: ["Date"], now });
	const evidence = evidenceFor(cfg, []);
	const atAge = (ms) => ({
		...evidence,
		timestamp: new Date(now - ms).toISOString(),
	});
	const options = { maxAgeSeconds: 3600 };
	assert.throws(
		() => evaluate(cfg, atAge(3600001), options),
		/3600\.001 seconds.*3600 seconds/,
	);
	const report = evaluate(cfg, atAge(3600000), options);
	assert.equal(report.evidenceAgeSeconds, 3600);
	assert.equal(gate(report), 3);
	assert.equal(gate(evaluate(cfg, atAge(365 * 86400000))), 3);
	assert.equal(evaluate(cfg, atAge(-60000), options).evidenceAgeSeconds, 0);
	assert.throws(
		() => evaluate(cfg, atAge(-60001)),
		/60\.001 seconds in the future/,
	);
	assert.throws(
		() => evaluate(cfg, { ...atAge(3600001), policy: "wrong" }, options),
		/policy digest mismatch/,
	);
	for (const maxAgeSeconds of [0, -1, 1.5, NaN, Infinity, 2 ** 53])
		assert.throws(
			() => evaluate(cfg, evidence, { maxAgeSeconds }),
			/max-age-seconds/,
		);
});
