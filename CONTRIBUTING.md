# Contributing to the Trace VS Code extension

## Setup

You need Node.js 22 or later and Git. A local `trace` CLI is optional for the unit tests.

```sh
npm ci
npm run compile
```

Open the folder in VS Code and press F5 (**Run Extension**) to start an Extension Development Host
with the compiled extension.

## Checks

Run the same checks as CI before you open a pull request:

```sh
npm run lint        # tsc --noEmit and ESLint
npm test            # unit tests (vitest)
npm run docs:check  # README command and settings tables match package.json
npm run package -- --out ./trace.vsix
```

`npm run docs` rewrites the README tables between the `commands` and `settings` markers from
`package.json`. Edit the command titles and setting descriptions in `package.json`, not in the
README.

### Packaged extension test

The host test installs the packaged VSIX into a real VS Code build with an isolated profile and a
fixture CLI (`test/host/fixture.cjs`). It needs a desktop VS Code executable and `unzip`; on
headless Linux, prefix it with `xvfb-run -a`.

```sh
npm run test:host -- /path/to/code ./trace.vsix
```

### CLI contract test

`test/contract.test.ts` checks every command and flag the extension sends against a real `trace`
binary. It is skipped unless `TRACE_CONTRACT_CLI` is set:

```sh
TRACE_CONTRACT_CLI=/path/to/trace npx vitest run test/contract.test.ts
# An older CLI must be detected as lacking `trace blame`:
TRACE_CONTRACT_CLI=/path/to/old/trace TRACE_CONTRACT_EXPECT=legacy npx vitest run test/contract.test.ts
```

CI builds the CLI commit pinned in `cli-version.json`. When the extension starts using a new CLI
command or flag, add the call to `extensionCalls` in `test/contract.test.ts` and update the pin to a
CLI commit that supports it.

## Guidelines

- Run the CLI only through `TraceCLI.exec` in `src/cli.ts`. It resolves the executable, checks the
  CLI's capabilities, logs the call and classifies failures.
- Every feature must refuse to run in untrusted workspaces. Never read `trace.cliPath` from
  workspace settings.
- The extension sends no telemetry. Do not add network requests to the extension; platform calls go
  through `trace api`.
- Webviews use a strict Content Security Policy with a nonce and VS Code theme variables
  (`var(--vscode-*)`) instead of fixed colors.
- Add a line to the `Unreleased` section of `CHANGELOG.md` for user-visible changes.

## Releases

Maintainers release by pushing a tag `vX.Y.Z` that matches `version` in `package.json`, with a
matching `## X.Y.Z` section in `CHANGELOG.md`. The release workflow runs the checks, packages the
VSIX, attaches it to a GitHub release, and publishes to the Visual Studio Marketplace and Open VSX
when the `VSCE_PAT` and `OVSX_PAT` repository secrets are set. Without a secret, that publication
step is skipped.
