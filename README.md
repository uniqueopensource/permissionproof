<div align="center">

<h1><img src="assets/permissionproof.svg" width="34" alt=""> PermissionProof</h1>

**Test every permission before you ship.**

Declare what an actor may do once, and see the evidence for each layer side by side.

[MIT license](LICENSE) · [PermissionProof install options](https://uniqueoss.com/#permissionproof-packages)

[![npm version](https://img.shields.io/npm/v/permissionproof?logo=npm&logoColor=white&label=npm&color=CB3837)](https://www.npmjs.com/package/permissionproof)
[![Docker pulls](https://img.shields.io/docker/pulls/uniqueoss/permissionproof?logo=docker&logoColor=white&label=docker%20pulls&color=2496ED)](https://hub.docker.com/r/uniqueoss/permissionproof)
[![CI](https://github.com/uniqueopensource/permissionproof/actions/workflows/ci.yml/badge.svg)](https://github.com/uniqueopensource/permissionproof/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-2EA44F)](LICENSE)

</div>

**npx (Node.js)**

```sh
npx permissionproof test --demo corrected
```

**Windows (PowerShell)**

```powershell
irm https://raw.githubusercontent.com/uniqueopensource/permissionproof/main/install.ps1 | iex
```

**Windows (Command Prompt)**

```bat
powershell -ExecutionPolicy ByPass -c "irm https://raw.githubusercontent.com/uniqueopensource/permissionproof/main/install.ps1 | iex"
```

**macOS and Linux (Terminal)**

```sh
curl -fsSL https://raw.githubusercontent.com/uniqueopensource/permissionproof/main/install.sh | sh
```

Works on a computer without Node.js or Python. Everything it needs comes along. Run it again any time to update.

Then run it. If the command is not found, open a new terminal window first.

```sh
permissionproof test --demo corrected
```

A local-first authorization contract checker from Unique Open Sources. Declare what an actor may do once, and see the evidence for each application layer side by side.

A customer should be able to read an order they own. In the included shop, the regression fixture removes that permission from the API. The interface still shows the order and the database still returns it. PermissionProof points to the API row for `owner-read`.

## Install the developer preview

Use Node.js 24.12 or newer to install the CLI and run its included shop test.

```sh
npm install -g permissionproof@0.1.0-dev.1
permissionproof test --demo corrected
```

| Distribution | Use it |
|---|---|
| [npm CLI and JavaScript API](https://www.npmjs.com/package/permissionproof) | `npm install -g permissionproof@0.1.0-dev.1` |
| [Python wrapper](https://pypi.org/project/permissionproof/0.1.0.dev1/) | Install the CLI above, then run `python -m pip install permissionproof==0.1.0.dev1` |
| [GitHub Action](https://github.com/marketplace/actions/permissionproof) | Add `uses: uniqueopensource/permissionproof@v0.1.0-dev.1` to a workflow step after generating evidence |
| [VS Code extension](https://marketplace.visualstudio.com/items?itemName=uniqueoss.permissionproof) | `code --install-extension uniqueoss.permissionproof` installs the schema extension for VS Code 1.90 or newer |
| [MCP server](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.Unique50101%2Fpermissionproof/versions/0.1.0-dev.1) | [Open the MCP install prompt in VS Code](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522permissionproof%2522%252C%2522type%2522%253A%2522stdio%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522permissionproof%25400.1.0-dev.1%2522%252C%2522mcp%2522%255D%257D), or start the local stdio server with `npx -y permissionproof@0.1.0-dev.1 mcp` in your MCP client. Both require Node.js 24.12+. |

The [GitHub pre-release](https://github.com/uniqueopensource/permissionproof/releases/tag/v0.1.0-dev.1) includes the CLI tarball, Python wheel, VSIX and SHA-256 checksums.

## Run with Docker

Run the included shop test without Node.js:

```sh
docker run --rm uniqueoss/permissionproof
```

## Run the shop from source

Use Node.js 24.12 or newer and npm. From a checkout of this repository:

```sh
npm ci
npm run build
node dist/cli.js test --demo corrected --save good.json
node dist/cli.js test --demo regression --save regression.json
node dist/cli.js dashboard --run regression.json
```

The regression command intentionally exits 1 and writes its run before exiting. Open the loopback address printed by the dashboard. Run the commands individually if your shell stops on a nonzero exit.

| Requirement | Frontend | API | Database |
|---|---|---|---|
| Owner reads own order, corrected | Passed | Passed | Passed |
| Same requirement, regression | Passed | Failed | Passed |

![PermissionProof dashboard showing the API regression](assets/dashboard.png)

[Animated dashboard walkthrough](assets/walkthrough.gif) · [Actual CLI output](assets/cli.png)

## Use your own test evidence

1. Run `node dist/cli.js init --yes`. Review the example identities and replace the requirements with your application's permission contract.
2. Add observations in the tests that already exercise your components. Each observation carries a rule ID, layer, fixture precondition, decision and the observed data or state effect.
3. Use `node dist/cli.js test --config permissionproof.json --evidence evidence.json --save run.json`. Missing evidence makes the CI gate incomplete. Raw response bodies, headers and tokens have no fields in the evidence format.
4. Use `node dist/cli.js report --run run.json --format html --out report.html` to save an interactive report. Compare two saved runs with `node dist/cli.js compare --before regression.json --after good.json`.

## Architecture

```mermaid
flowchart TD
  A["Reviewed permission contract"] --> C["Validate and match requirement IDs"]
  B["Observations from application tests"] --> C
  C --> D["Compare decision and effect by layer"]
  D --> E["CLI and CI gate"]
  D --> F["Local dashboard and exports"]
```

The shop executes a rendered component, in-process REST handler and in-memory SQLite queries independently. Separate fixtures exercise official Firestore rules testing, PostgreSQL RLS through PGlite and GraphQL field selection. Imported observations depend on the assertions in the producer. The CLI accepts local files and synthetic demos.

## Documentation

- [Guide, CLI, API and examples](docs/guide.md)
- [Configuration schema](packages/config/schema.json)
- [Market research and tool comparison](docs/market-research.md)
- [Security model and review](docs/security-review.md)
- [Development and distribution status](docs/development-report.md)
- [Test results and benchmarks](docs/test-report.md)
- [Release checklist and roadmap](docs/release-checklist.md)
- [Contributing](CONTRIBUTING.md) · [Security reporting](SECURITY.md) · [MIT license](LICENSE)

<!-- CONTRIBUTORS:START -->
<h2>Contributors <a href="https://github.com/uniqueopensource/permissionproof/graphs/contributors"><img src="https://raw.githubusercontent.com/uniqueopensource/permissionproof/main/.github/contributors/count.svg" alt="10" height="20" align="top"/></a></h2>
<p>
  <a href="https://github.com/KPhanindraReddy" title="KPhanindraReddy"><img src="https://raw.githubusercontent.com/uniqueopensource/permissionproof/main/.github/contributors/kphanindrareddy.svg" width="40" height="40" alt="KPhanindraReddy"/></a>
  <a href="https://github.com/claude" title="claude"><img src="https://raw.githubusercontent.com/uniqueopensource/permissionproof/main/.github/contributors/claude.svg" width="40" height="40" alt="claude"/></a>
  <a href="https://github.com/jamalstingray" title="jamalstingray"><img src="https://raw.githubusercontent.com/uniqueopensource/permissionproof/main/.github/contributors/jamalstingray.svg" width="40" height="40" alt="jamalstingray"/></a>
  <a href="https://github.com/Murtuza-Chawala" title="Murtuza-Chawala"><img src="https://raw.githubusercontent.com/uniqueopensource/permissionproof/main/.github/contributors/murtuza-chawala.svg" width="40" height="40" alt="Murtuza-Chawala"/></a>
  <a href="https://github.com/durgeshmatam" title="durgeshmatam"><img src="https://raw.githubusercontent.com/uniqueopensource/permissionproof/main/.github/contributors/durgeshmatam.svg" width="40" height="40" alt="durgeshmatam"/></a>
  <a href="https://github.com/Ankitkumar1141" title="Ankitkumar1141"><img src="https://raw.githubusercontent.com/uniqueopensource/permissionproof/main/.github/contributors/ankitkumar1141.svg" width="40" height="40" alt="Ankitkumar1141"/></a>
  <a href="https://github.com/ThePeruCoder" title="ThePeruCoder"><img src="https://raw.githubusercontent.com/uniqueopensource/permissionproof/main/.github/contributors/theperucoder.svg" width="40" height="40" alt="ThePeruCoder"/></a>
  <a href="https://github.com/Viraj-Anand" title="Viraj-Anand"><img src="https://raw.githubusercontent.com/uniqueopensource/permissionproof/main/.github/contributors/viraj-anand.svg" width="40" height="40" alt="Viraj-Anand"/></a>
  <a href="https://github.com/Phoenix0531-sudo" title="Phoenix0531-sudo"><img src="https://raw.githubusercontent.com/uniqueopensource/permissionproof/main/.github/contributors/phoenix0531-sudo.svg" width="40" height="40" alt="Phoenix0531-sudo"/></a>
  <a href="https://github.com/sar-kaar" title="sar-kaar"><img src="https://raw.githubusercontent.com/uniqueopensource/permissionproof/main/.github/contributors/sar-kaar.svg" width="40" height="40" alt="sar-kaar"/></a>
</p>
<!-- CONTRIBUTORS:END -->
