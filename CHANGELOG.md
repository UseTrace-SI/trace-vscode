# Changelog

All notable changes to the Trace VS Code extension are listed here. The release workflow uses the
section for the tagged version as the GitHub release notes.

## Unreleased

### Added

- The extension finds the `trace` CLI on `PATH`, in `~/.local/bin` and in the Homebrew
  directories, so `trace.cliPath` is optional.
- **Trace: Set Up CLI** shows the CLI in use and its version, or lets you choose the executable.
- **Trace: Initialize Repository** runs `trace init` in a terminal task.
- **Trace: Show Log** opens the **Trace** output channel, which records every CLI command, its exit
  code and its error output.
- Before running a command, the extension checks that the installed CLI supports it, using
  `trace version --json` capabilities when present and `trace <command> --help` otherwise. Missing
  commands show one "update Trace" message.
- Error messages offer the next step: install Trace, set the CLI path, run `trace init`, update
  Trace or show the log.
- The status bar shows when the CLI is missing, the repository is not initialized or the daemon is
  not running.

### Changed

- `trace.cliPath` is machine scoped and read from user settings only. Its default is now empty
  (automatic discovery); the old default value `trace` keeps working. Relative paths are refused.
- Virtual workspaces are declared unsupported.
- The extension activates only in workspaces that contain `.trace`, or when you run one of its
  commands. The **Trace Repositories** view is shown only in those workspaces.
- The status bar and repositories view refresh from file system events on `.trace/trace.db*`
  instead of polling the CLI every 30 seconds.
- Webviews and inline labels use the current VS Code color theme.
- Session history, transcripts, checkpoints, the dashboard and **Trace: Why** report CLI failures
  instead of showing empty results.

## 0.1.0

Initial release: inline provenance decorations and **Trace: Why**, session history, transcript
timeline, checkpoint view with restore preview, rewind undo, dashboard, review previews for
committed ranges and GitHub pull requests, review findings as diagnostics, GitHub review
publication, and the Trace Brain stale-decision check.
