# Trace — AI Code Provenance for VS Code

See which AI agent wrote each line of code, browse session history, and surface review findings — all inside VS Code.

## Features

**Inline provenance decorations** — each line shows the agent that wrote it and when, with color-coded backgrounds per agent (Claude, Copilot, Codex, Cursor).

**"Trace: Why?"** — place your cursor on any line and run the command to see which agent session and prompt produced it.

**Session history** — browse recent coding sessions and their turns in a quick-pick list.

**Checkpoint restore preview** — open a checkpoint from a provenance lookup or
transcript and see which files a code-only restore would change.

**Pull request review preview** — open **Trace: Preview Pull Request Review** and
choose a committed range. The default follows the local `origin/HEAD` when it
is configured. The extension resolves the base and head through the
CLI and opens the redacted review prompt in a read-only editor tab. Select
provenance, caller impact, or project decisions to include that evidence. Caller
impact uses `trace-graph`. With file-move evidence it can show callers and
symbol locations from both sides of a move when only one path is selected.
Project decisions use `trace-brain` and a local Brain index. Choose **Project
decisions for a specific date** to check a date such as a scheduled rollout
using only decisions already recorded at the review base. This option requires
CLI and Brain builds that support separate decision dates. The preview uses the
CLI's local `--no-launch` mode.
Select **Review criteria** to use a team file such as `REVIEW.md` from the
review base. Use a Trace CLI build that reports the criteria source commit.
The preview displays that commit and offers a jump to the criteria text.
With a CLI that supplies structured preview evidence, the tab lists changed
files and line counts. Use **Trace: Jump to Review Section** from the editor's
title bar or Command Palette to go directly to the patch or selected evidence.
With Caller impact enabled, choose **Trace: Open Review Evidence Source** to
open a changed symbol, caller, or candidate test at the exact base or head
commit. The source opens at the selected line in a separate read-only tab.
This action requires a CLI that supplies source
locations for review evidence.

Use **Trace: Preview GitHub Pull Request from URL** to paste a github.com PR
link. The configured GitHub CLI reads the current metadata. Trace verifies the
base repository and finds the reviewed commits in the selected local checkout.

Use **Trace: Preview GitHub Pull Request from JSON** to open a saved GitHub pull
request response or Actions event. The preview displays the repository, PR
number, base tip, merge base, and head. Use a checkout with full history, the
PR's commits, and a fetch remote for its base repository. To get the metadata
with the GitHub CLI, run `gh api repos/OWNER/REPO/pulls/42 > pull-request.json`.

After a push, use **Trace: Preview GitHub Pull Request Follow-up**. Paste the
PR URL to look up the current commits using GitHub CLI, or select saved PR JSON
for an offline preview. Then choose the earlier completed, unscoped Trace review
report. The preview shows the earlier reviewed head, current head, and PR
merge base. The local checkout needs the commits from both reviews.

When the patch exceeds Trace's review size limit, the preview offers a file
picker with line counts. Select the files to review. The next preview includes
the exact commits and the number of selected and reviewable files.
If one selected file still exceeds the limit, choose a section of that file
by its base and head line ranges.

**Review findings as diagnostics** — generate a structured JSON report, then open it with **Trace: Show Review Findings**. For a committed review, open the report's head revision in VS Code. The importer skips findings in files with local changes.
On an imported committed finding, choose **Trace: Open recorded turn for this
finding** from Quick Fix. The lookup uses the finding's first line at the saved
commit and opens the recorded checkpoint from that repository when attribution
is exact or matched across formatting. This action requires a CLI with
`trace why --rev`.

```sh
trace review --rev 'origin/main...HEAD' --agent codex --structured --json > review.json
```

**GitHub review publication** — run **Trace: Preview GitHub Review Publication**
with a completed structured report created using `--github-pr` or
`--github-pr-url`. Choose the endpoint for your saved GitHub connection and
select the findings to preview. The read-only tab shows the exact comment
bodies, line ranges, and why any selected findings were withheld. Use
**Trace: Publish GitHub Review** from the tab toolbar and confirm to submit
those comments. If the result is uncertain, retry from the same tab.
This workflow requires a CLI with `review github-request --finding` and a
compatible Trace Platform.

## Requirements

- The [Trace CLI](https://github.com/UseTrace-SI/trace-cli). The extension finds it automatically (see [Setup](#setup)).
- A `.trace` directory in your workspace root (created by `trace init`) for recorded history and provenance. Review previews of committed diffs can run without it.
- A trusted local VS Code workspace. Use an active file to select a nested repository. The review preview offers a folder picker in multi-root workspaces when no local file is active.

## Setup

1. Install the CLI. The installer puts `trace`, `trace-brain` and `trace-graph` in `~/.local/bin`:

   ```sh
   curl -fsSL https://usetrace.si/install.sh | sh
   ```

2. Open the repository in VS Code and trust the workspace. The extension looks for `trace` on
   `PATH` first, then in `~/.local/bin`, then in the Homebrew directories (`/opt/homebrew/bin` and
   `/usr/local/bin` on macOS, `/home/linuxbrew/.linuxbrew/bin` and `/usr/local/bin` on Linux). This
   also works when VS Code was started from the Dock or a desktop launcher without your shell's
   `PATH`.
3. Run **Trace: Set Up CLI** to see which CLI the extension uses and its version, or to choose the
   executable yourself. The choice is saved as `trace.cliPath` in your user settings.
4. If the repository has no `.trace` directory yet, run **Trace: Initialize Repository**. It runs
   `trace init` in a terminal task.

When something fails, the error message offers the next step: **Install Trace**, **Set CLI Path**,
**Run trace init** or **How to Update**. **Trace: Show Log** opens the **Trace** output channel,
which lists every CLI command the extension ran, its exit code and its error output.

## CLI compatibility

Before it runs a CLI command, the extension checks that the installed CLI supports the command and
the flags it needs. It reads the `capabilities` list from `trace version --json` when the CLI
provides one, and otherwise runs `trace <command> --help` once per command. Results are cached
until the CLI binary changes.

When the CLI lacks a command, the feature shows one message naming the missing command, for example
`trace blame`, and offers update instructions. Nothing else fails. The released CLI builds 1.0.0
and 1.1.0-solo.4 do not include `trace blame`, `trace sessions`, `trace turns`, `trace api`,
`trace review source`, `trace review github-request`, `trace rewind --undo`, `trace rewind
--code-only`, or `trace why --with-imported` and `--rev`, so provenance decorations, session
history, checkpoint restore previews, rewind undo and the review commands need a newer CLI build.

## Workspace trust and privacy

- Trace is disabled in untrusted and virtual workspaces, because every feature runs the local CLI
  on workspace files.
- `trace.cliPath` is machine scoped: VS Code reads it from user settings only, and the extension
  ignores any value in workspace or folder settings. A relative path such as `./bin/trace` is
  refused, and the `PATH` search skips relative entries, so a repository cannot choose the program
  that runs.
- The extension sends no telemetry and makes no network requests of its own. GitHub publication
  goes through `trace api`, and pull request URL previews use the GitHub CLI through
  `trace review`.

## Activation and refresh

The extension activates when the workspace contains a `.trace` directory, or when you run one of its
commands. It does not poll the CLI. The status bar item and the **Trace Repositories** view refresh
when `.trace/trace.db` or its WAL file changes, at most every two seconds, and only while the
window is focused. Changes made while VS Code is in the background are picked up when the window
regains focus.

## Supported platforms

- **macOS and Linux**: supported. The released CLI is built for macOS and Linux.
- **Windows**: use the [WSL extension](https://code.visualstudio.com/docs/remote/wsl) and install
  Trace inside WSL; the extension then runs in WSL with the Linux CLI. For a native Windows CLI
  build, automatic discovery looks for `trace.exe` on `PATH` and in
  `%LOCALAPPDATA%\Programs\Trace\bin`, and skips `.cmd` and `.bat` files, which cannot run
  without a shell.

## Commands

<!-- commands:start (generated by npm run docs) -->
| Command | ID |
| --- | --- |
| Trace: Why was this line written? | `trace.why` |
| Trace: Show Session History | `trace.sessionHistory` |
| Trace: Show Review Findings | `trace.reviewFindings` |
| Trace: Preview Pull Request Review | `trace.reviewPreview` |
| Trace: Preview GitHub Pull Request from JSON | `trace.reviewPreviewGitHub` |
| Trace: Preview GitHub Pull Request from URL | `trace.reviewPreviewGitHubURL` |
| Trace: Preview GitHub Pull Request Follow-up | `trace.reviewPreviewFollowUp` |
| Trace: Jump to Review Section | `trace.reviewPreviewJump` |
| Trace: Open Review Evidence Source | `trace.reviewPreviewSource` |
| Trace: Preview GitHub Review Publication | `trace.reviewPublicationPreview` |
| Trace: Publish GitHub Review | `trace.reviewPublicationConfirm` |
| Trace: Open Transcript Timeline | `trace.transcriptTimeline` |
| Trace: Show Turn/Checkpoint View | `trace.turnView` |
| Trace: Show Checkpoint/Turn View | `trace.checkpointView` |
| Trace: Undo Rewind | `trace.undoRewind` |
| Trace: Open Dashboard | `trace.dashboard` |
| Trace: Refresh Repositories | `trace.refreshRepositories` |
| Trace: Check Stale Decisions & Memory Poisoning | `trace.checkStaleFacts` |
| Trace: Set Up CLI | `trace.setupCli` |
| Trace: Initialize Repository | `trace.init` |
| Trace: Show Log | `trace.showOutput` |
<!-- commands:end -->

## Extension Settings

<!-- settings:start (generated by npm run docs) -->
| Setting | Default | Description |
| --- | --- | --- |
| `trace.cliPath` | (empty) | Absolute path to the `trace` executable. Leave empty to search `PATH`, then `~/.local/bin` and the Homebrew directories (`%LOCALAPPDATA%\\Programs\\Trace\\bin` on Windows). This setting is read from user settings only; workspace settings cannot change it. |
| `trace.autoDecorate` | `true` | Automatically show provenance decorations on open files. |
| `trace.showImportedAttribution` | `false` | Show matching authorship from imported Git AI notes in line hovers and Trace: Why. |
| `trace.decorationStyle` | `inline` | How to display provenance information. One of `inline`, `gutter`, `both`. |
| `trace.showStatusBar` | `true` | Show active session count in the status bar. |
| `trace.autoRefresh` | `true` | Re-decorate active editor when window regains focus. |
<!-- settings:end -->

To see Git AI evidence, run `trace import --from git-ai` in the repository and
enable `trace.showImportedAttribution`. Use a CLI with `--with-imported`.
Trace labels the note and shows its committed source location in the hover or
line lookup. A recorded Trace checkpoint takes precedence.

## How it works

Trace records AI coding sessions locally. This extension reads that data via the CLI to annotate your editor with provenance information — which agent wrote which lines, when, and in response to what prompt.

The extension calls `trace` subcommands and parses their JSON output. The
GitHub publication commands use the CLI and your saved connection to send
selected findings to your chosen Platform endpoint.

## Release checks

The extension CI runs the type check, ESLint, the unit tests and a README check, then packages a
VSIX and runs it in VS Code 1.85.2 and 1.148.0 using isolated editor profiles. A contract job builds
the CLI pinned in `cli-version.json` and checks that it supports every command the extension
calls, and that the released 1.1.0-solo.4 CLI is detected as too old. The suite uses a disposable multi-root Git
workspace and a fixture CLI to check committed source navigation, imported line
lookup, publication preview, cancellation, and retry after an uncertain result.
It uses fixture GitHub responses and requires no credentials.

Run the same check with a local desktop VS Code executable and `unzip`.
On headless Linux, prefix the host command with `xvfb-run -a`.

```sh
npm ci
npm run package -- --out ./trace.vsix
npm run test:host -- /path/to/code ./trace.vsix
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [CHANGELOG.md](CHANGELOG.md).

## License

[Apache-2.0](LICENSE)
