import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { discover } from "../dist/packages/discovery/index.js";

function project(t) {
	const root = mkdtempSync(join(tmpdir(), "pp-path-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	return root;
}

test("discovery follows international names, spaces and Next.js routes", (t) => {
	const root = project(t);
	const route = join(root, "my app", "(shop)", "[id]", "東京");
	mkdirSync(route, { recursive: true });
	writeFileSync(join(route, "next.config.ts"), "");
	const result = discover(root);
	assert.deepEqual(result.findings, [
		{
			technology: "next",
			path: "my app/(shop)/[id]/東京/next.config.ts",
			basis: "filename",
		},
	]);
	assert.equal(result.skipped, 0);
	assert.equal(result.truncated, false);
});

test("discovery counts excluded entries without printing unsafe paths", (t) => {
	const root = project(t);
	const folders = ["vendor", ".hidden", "line\u2028break", "direction\u202e"];
	if (process.platform !== "win32") folders.push("escape\u001b", "new\nline");
	for (const name of folders) {
		mkdirSync(join(root, name));
		writeFileSync(join(root, name, "manage.py"), "");
	}
	writeFileSync(join(root, "requirements.txt"), "a".repeat(100000));
	writeFileSync(join(root, "firebase.json"), "{}");
	const result = discover(root);
	assert.equal(result.skipped, folders.length + 1);
	assert.deepEqual(result.findings.map((item) => item.path), ["firebase.json"]);
	assert.equal(result.truncated, false);
});
