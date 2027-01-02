const assert = require("node:assert/strict");
const vscode = require("vscode");
const { setTimeout: wait } = require("node:timers/promises");

async function eventually(fn, message) {
	for (let attempt = 0; attempt < 80; attempt++) {
		if (await fn()) return;
		await wait(250);
	}
	throw Error(message);
}

exports.run = async function run() {
	const extension = vscode.extensions.getExtension("uniqueoss.permissionproof");
	assert.ok(extension, "Packaged PermissionProof extension must be installed");
	assert.equal(
		extension.packageJSON.version,
		require("../../integrations/vscode/package.json").version,
	);
	assert.equal(extension.packageJSON.icon, "icon.png");
	const icon = await vscode.workspace.fs.readFile(
		vscode.Uri.joinPath(extension.extensionUri, extension.packageJSON.icon),
	);
	const png = Buffer.from(icon);
	assert.equal(png.toString("hex", 0, 8), "89504e470d0a1a0a");
	assert.equal(png.readUInt32BE(16), 256);
	assert.equal(png.readUInt32BE(20), 256);
	const folder = vscode.workspace.workspaceFolders[0].uri;
	await checkContract(vscode.Uri.joinPath(folder, "permissionproof.json"));
	const yamlFiles = await vscode.workspace.findFiles("**/*.{yml,yaml}");
	assert.equal(yamlFiles.length, 3);
	for (const uri of yamlFiles) {
		await checkContract(uri);
	}
};

async function checkContract(uri) {
	const doc = await vscode.workspace.openTextDocument(uri);
	await vscode.window.showTextDocument(doc);
	const versionLine = doc
		.getText()
		.split("\n")
		.findIndex((line) => /^\s*"?version"?:/.test(line));
	const diagnostics = () => vscode.languages.getDiagnostics(uri);
	await eventually(
		() => diagnostics().some((d) => d.range.start.line === versionLine),
		`Expected schema diagnostic on incorrect version in ${uri.path}`,
	);
	const edit = new vscode.WorkspaceEdit();
	const col = doc.lineAt(versionLine).text.indexOf("2");
	edit.replace(
		uri,
		new vscode.Range(versionLine, col, versionLine, col + 1),
		"1",
	);
	assert.ok(await vscode.workspace.applyEdit(edit));
	await doc.save();
	await eventually(
		() => diagnostics().length === 0,
		"Schema diagnostic should clear after correction",
	);
	const lines = doc.getText().split("\n");
	const line = lines.findIndex((value) => /^\s*"?expect"?:/.test(value));
	const column = lines[line].indexOf("allow") + 1;
	assert.ok(line >= 0 && column > 1);
	await eventually(async () => {
		const result = await vscode.commands.executeCommand(
			"vscode.executeCompletionItemProvider",
			uri,
			new vscode.Position(line, column),
		);
		return result?.items.some((item) =>
			String(
				typeof item.label === "string" ? item.label : item.label.label,
			).includes("deny"),
		);
	}, `Expected schema completion for deny in ${uri.path}`);
	console.log(
		`Verified schema diagnostic, correction and completion for ${uri.path}`,
	);
}
