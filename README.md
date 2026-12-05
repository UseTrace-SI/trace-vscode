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

- The [Trace CLI](https://github.com/UseTrace-SI/trace-cli) must be installed and on your PATH (or configure `trace.cliPath`).
- A `.trace` directory in your workspace root (created by `trace init`) for recorded history and provenance. Review previews of committed diffs can run without it.
- A trusted local VS Code workspace. Use an active file to select a nested repository. The review preview offers a folder picker in multi-root workspaces when no local file is active.

## Extension Settings

| Setting | Default | Description |
|---------|---------|-------------|
| `trace.cliPath` | `trace` | Path to the trace CLI binary |
| `trace.autoDecorate` | `true` | Show provenance decorations automatically |
| `trace.showImportedAttribution` | `false` | Show matching authorship from imported Git AI notes in hovers and **Trace: Why?** |
| `trace.decorationStyle` | `inline` | Display style: `inline`, `gutter`, or `both` |

To see Git AI evidence, run `trace import --from git-ai` in the repository and
enable `trace.showImportedAttribution`. Use a CLI with `--with-imported`.
Trace labels the note and shows its committed source location in the hover or
line lookup. A recorded Trace checkpoint takes precedence.

## Commands

- **Trace: Why was this line written?** — look up provenance for the current line
- **Trace: Show Session History** — browse and inspect recent sessions
- **Trace: Preview Pull Request Review** — inspect the review prompt for two committed revisions
- **Trace: Preview GitHub Pull Request from JSON** — preview the exact PR recorded in a local GitHub response or event
- **Trace: Preview GitHub Pull Request from URL** — look up the PR with GitHub CLI and preview its exact local commits
- **Trace: Preview GitHub Pull Request Follow-up** — preview changes since a saved review using a PR URL or saved JSON
- **Trace: Jump to Review Section** — navigate inside the active review preview
- **Trace: Open Review Evidence Source** — open a selected location at the reviewed commit
- **Trace: Show Review Findings** — load review findings into the Problems panel
- **Trace: Preview GitHub Review Publication** — select findings and preview their inline comments
- **Trace: Publish GitHub Review** — confirm publication from the current publication preview

## How it works

Trace records AI coding sessions locally. This extension reads that data via the CLI to annotate your editor with provenance information — which agent wrote which lines, when, and in response to what prompt.

The extension calls `trace` subcommands and parses their JSON output. The
GitHub publication commands use the CLI and your saved connection to send
selected findings to your chosen Platform endpoint.

## Release checks

The extension CI packages a VSIX and runs it in VS Code 1.85.2 and 1.148.0
using isolated editor profiles. The suite uses a disposable multi-root Git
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

## License

[Apache-2.0](LICENSE)
