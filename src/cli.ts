import { execFile, type ExecException } from 'child_process';
import { statSync } from 'fs';
import { dirname } from 'path';
import * as vscode from 'vscode';
import { CapabilityProbe, describeRequirement, requirementFor, type ProbeResult } from './compat';
import { defaultHost, findCompanion, resolveCli, type CliResolution, type DiscoveryHost } from './discovery';
import { classifyFailure, TraceCliError, unsupportedMessage } from './errors';
import { committedReviewSourceArgs, parseReviewCatalog, parseReviewPlan, parseReviewSections, parseReviewSource, recordedReviewStep, reviewCatalogArgs, reviewPreviewArgs, reviewSectionsArgs,
  type ReviewCatalog, type ReviewPlan, type ReviewPreviewOptions, type ReviewPreviewSource, type ReviewSectionCatalog, type ReviewSourceRevision,
  type ReviewSourceTarget } from './review';

/** The subset of a LogOutputChannel the CLI wrapper writes to. */
export interface TraceLog {
  trace(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

let log: TraceLog | undefined;
let host: DiscoveryHost = defaultHost();
let lastResolution = '';
let warnedWorkspaceSetting = false;
const probes = new Map<string, CapabilityProbe>();
const maxLoggedOutput = 4000;

/** Sends CLI calls, exit codes and stderr to the Trace output channel. */
export function setTraceLog(channel: TraceLog | undefined): void {
  log = channel;
}

/** Tests replace the filesystem and environment used to find the CLI. */
export function setDiscoveryHost(next: DiscoveryHost): void {
  host = next;
  probes.clear();
  lastResolution = '';
}

/** Forget cached capability probes, for example after the user updates the CLI. */
export function resetCliCache(): void {
  probes.clear();
  lastResolution = '';
}

function clip(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > maxLoggedOutput ? `${trimmed.slice(0, maxLoggedOutput)}… (${trimmed.length - maxLoggedOutput} more characters)` : trimmed;
}

function formatArgs(args: readonly string[]): string {
  return args.map(arg => (/^[\w@%+=:,./-]+$/.test(arg) ? arg : JSON.stringify(arg))).join(' ');
}

/**
 * Reads trace.cliPath from user (or remote machine) settings only. The setting is machine
 * scoped, and workspace values are ignored here as well so that a repository cannot choose the
 * program the extension runs.
 */
export function configuredCliPath(): string | undefined {
  const inspected = vscode.workspace.getConfiguration('trace').inspect<string>('cliPath');
  if (!warnedWorkspaceSetting && (inspected?.workspaceValue !== undefined || inspected?.workspaceFolderValue !== undefined)) {
    warnedWorkspaceSetting = true;
    log?.warn('Ignoring trace.cliPath from workspace settings. Set it in your user settings instead.');
  }
  return inspected?.globalValue;
}

export function resolveTraceCli(): CliResolution {
  const resolution = resolveCli(configuredCliPath(), host);
  const summary = 'path' in resolution ? `Using the Trace CLI at ${resolution.path} (${resolution.source})` : resolution.error;
  if (summary !== lastResolution) {
    lastResolution = summary;
    if ('path' in resolution) log?.info(summary);
    else log?.error(`${summary} Searched: ${resolution.searched.join(', ') || 'nothing'}`);
  }
  return resolution;
}

function requireCli(): string {
  const resolution = resolveTraceCli();
  if ('path' in resolution) return resolution.path;
  throw new TraceCliError(resolution.invalidSetting ? resolution.error
    : 'The trace CLI was not found. Install Trace or set trace.cliPath in your user settings.', 'not-found', resolution.searched.join(', '));
}

interface SpawnResult extends ProbeResult {
  error?: ExecException;
  inputFailed?: boolean;
}

function spawnCli(cli: string, args: string[], cwd: string, timeout: number, maxBuffer: number, input?: string): Promise<SpawnResult> {
  return new Promise(resolve => {
    let inputFailed = false;
    const child = execFile(cli, args, { cwd, maxBuffer, timeout, windowsHide: true }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : null) : 0;
      resolve({ code, stdout, stderr, error: err ?? undefined, inputFailed });
    });
    if (input !== undefined) {
      child.stdin?.on('error', () => { inputFailed = true; });
      child.stdin?.end(input);
    }
  });
}

function probeFor(cli: string, cwd: string): CapabilityProbe {
  let key = cli;
  try {
    const stat = statSync(cli);
    key = `${cli}\0${stat.size}\0${stat.mtimeMs}`;
  } catch { /* Resolved paths exist; keep the path as the key if it vanished. */ }
  let probe = probes.get(key);
  if (!probe) {
    probe = new CapabilityProbe(async args => {
      const result = await spawnCli(cli, args, cwd, 10000, 1024 * 1024);
      if (result.error?.code === 'ENOENT') throw result.error;
      log?.trace(`probe: trace ${formatArgs(args)} -> exit ${result.code ?? result.error?.signal ?? 'error'}`);
      return result;
    });
    probes.set(key, probe);
  }
  return probe;
}

export class TraceCLI {
  constructor(private readonly repoPath?: string) {}

  workspacePath(): string | undefined {
    const uri = vscode.window.activeTextEditor?.document.uri;
    const folder = uri && vscode.workspace.getWorkspaceFolder(uri);
    if (folder && uri.scheme === 'file') return dirname(uri.fsPath);
    const folders = vscode.workspace.workspaceFolders;
    return folders?.length === 1 && folders[0].uri.scheme === 'file' ? folders[0].uri.fsPath : undefined;
  }

  async chooseWorkspacePath(title = 'Select the workspace folder to review'): Promise<string | undefined> {
    const active = this.workspacePath();
    if (active) return active;
    const roots = (vscode.workspace.workspaceFolders ?? []).filter(folder => folder.uri.scheme === 'file');
    if (roots.length === 0) throw new Error('Open a local Git repository in VS Code.');
    if (roots.length === 1) return roots[0].uri.fsPath;
    const picked = await vscode.window.showQuickPick(roots.map(folder => ({ label: folder.name, description: folder.uri.fsPath })), {
      title,
    });
    return picked?.description;
  }

  /** Reports the CLI version and any capability list, without a repository. */
  async version(cwd = this.repoPath ?? this.workspacePath()): Promise<{ path: string; version?: string; capabilities?: number }> {
    if (!vscode.workspace.isTrusted) throw new TraceCliError('Trace requires a trusted workspace.', 'untrusted');
    const cli = requireCli();
    const info = await probeFor(cli, cwd ?? dirname(cli)).versionInfo();
    return { path: cli, version: info.version, capabilities: info.capabilities?.length };
  }

  /** Throws an "update Trace" error when the installed CLI lacks the command or a flag in args. */
  async requireSupport(args: string[], cwd: string): Promise<void> {
    const requirement = requirementFor(args);
    if (!requirement) return;
    const cli = requireCli();
    const probe = probeFor(cli, cwd);
    let support;
    try {
      support = await probe.check(requirement);
    } catch (error) {
      if ((error as ExecException)?.code === 'ENOENT') {
        throw new TraceCliError(`The trace CLI at "${cli}" could not be started.`, 'not-found', cli);
      }
      throw error;
    }
    if (support.supported === false) {
      const { version } = await probe.versionInfo();
      log?.warn(`${describeRequirement(requirement)}: the CLI${version ? ` ${version}` : ''} lacks ${support.missing}`);
      throw new TraceCliError(unsupportedMessage(support.missing, version), 'unsupported', support.missing);
    }
    if (support.supported === 'unknown') log?.warn(`Could not check support for ${describeRequirement(requirement)}: ${support.reason}`);
  }

  async exec(args: string[], repoPath = this.repoPath ?? this.workspacePath(), timeout = 10000, input?: string): Promise<string> {
    if (!vscode.workspace.isTrusted) throw new TraceCliError('Trace requires a trusted workspace.', 'untrusted');
    if (!repoPath) throw new Error('Open a file in the repository you want to inspect.');
    const cli = requireCli();
    await this.requireSupport(args, repoPath);
    const argv = ['--repo', repoPath, ...args];
    const started = Date.now();
    const result = await spawnCli(cli, argv, repoPath, timeout, 8 * 1024 * 1024, input);
    const elapsed = `${Date.now() - started} ms`;
    const err = result.error;
    if (!err) {
      if (result.inputFailed) {
        log?.error(`trace ${formatArgs(argv)} -> could not write the request to stdin`);
        throw new TraceCliError('Could not send the request to the Trace CLI.', 'failed');
      }
      log?.info(`trace ${formatArgs(argv)} -> exit 0 (${elapsed})`);
      return result.stdout;
    }
    if (err.code === 'ENOENT') {
      log?.error(`trace ${formatArgs(argv)} -> ${cli} was not found`);
      throw new TraceCliError(`trace CLI not found at "${cli}". Install it or set trace.cliPath in settings.`, 'not-found', cli);
    }
    if (err.killed && err.signal === 'SIGTERM') {
      log?.error(`trace ${formatArgs(argv)} -> timed out after ${timeout / 1000} s`);
      throw new TraceCliError(`Trace command timed out after ${timeout / 1000} seconds.`, 'timeout');
    }
    log?.error(`trace ${formatArgs(argv)} -> exit ${result.code ?? err.signal ?? err.code} (${elapsed})${result.stderr ? `\n${clip(result.stderr)}` : ''}`);
    throw new TraceCliError(result.stderr || err.message, classifyFailure(result.stderr), clip(result.stderr));
  }

  async sendReviewPublication(endpoint: string, remote: string, request: string, directory: string): Promise<string> {
    return this.exec(['api', '/api/github-app/pr-review', '--method=POST', `--endpoint=${endpoint}`, `--remote=${remote}`, '--input=-'],
      directory, 20000, request);
  }

  async previewReview(options: ReviewPreviewOptions, repoPath: string): Promise<ReviewPlan> {
    const timeout = options.impact ? 150000 : 20000;
    return parseReviewPlan(await this.exec(reviewPreviewArgs(options), repoPath, timeout));
  }

  async listReviewFiles(source: ReviewPreviewSource, repoPath: string): Promise<ReviewCatalog> {
    return parseReviewCatalog(await this.exec(reviewCatalogArgs(source), repoPath, 20000));
  }

  async listReviewSections(source: ReviewPreviewSource, repoPath: string, fileID: string): Promise<ReviewSectionCatalog> {
    return parseReviewSections(await this.exec(reviewSectionsArgs(source, fileID), repoPath, 20000));
  }

  async reviewSource(revision: ReviewSourceRevision, target: ReviewSourceTarget, repoPath: string): Promise<string> {
    return parseReviewSource(await this.exec(committedReviewSourceArgs(revision, target), repoPath), revision, target);
  }

  async why(file: string, line: number, imported = false): Promise<any> {
    const output = await this.exec(['why', '--json', ...(imported ? ['--with-imported'] : []), '--', `${file}:${line}`], dirname(file));
    return JSON.parse(output).at(-1);
  }

  async committedReviewStep(repo: string, head: string, file: string, line: number): Promise<number | undefined> {
    const output = await this.exec(['why', '--json', `--rev=${head}`, '--', `${file}:${line}`], repo);
    return recordedReviewStep(output, head);
  }

  async blame(file: string, imported = false): Promise<any[]> {
    const output = await this.exec(['blame', '--json', ...(imported ? ['--with-imported'] : []), '--', file], dirname(file));
    return JSON.parse(output).lines;
  }

  async sessions(limit = 20): Promise<any[]> {
    const output = await this.exec(['sessions', '--json', '--limit', String(limit)]);
    const parsed = JSON.parse(output);
    return parsed.sessions || [];
  }

  async turns(sessionId: string, limit = 50): Promise<any[]> {
    const output = await this.exec(['turns', '--json', '--session', sessionId, '--limit', String(limit)]);
    const parsed = JSON.parse(output);
    return parsed.turns || [];
  }

  async messages(session?: string, step?: number, limit?: number, offset?: number): Promise<any[]> {
    const args = ['messages', '--json'];
    if (session) args.push('--session', session);
    if (step != null && step > 0) args.push('--step', String(step));
    if (limit) args.push('--limit', String(limit));
    if (offset) args.push('--offset', String(offset));
    const output = await this.exec(args);
    const parsed = JSON.parse(output);
    return Array.isArray(parsed) ? parsed : [];
  }

  async show(step: number): Promise<any> {
    const output = await this.exec(['show', '--json', String(step)]);
    return JSON.parse(output);
  }

  async previewRestore(step: number): Promise<string[]> {
    const output = await this.exec(['rewind', '--json', '--dry-run', '--code-only', String(step)]);
    const result = JSON.parse(output);
    if (result.dry_run !== true || result.step !== step) throw new Error('Unexpected Trace restore preview.');
    return result.changed ?? [];
  }

  async stats(): Promise<any> {
    const output = await this.exec(['stats', '--json']);
    return JSON.parse(output);
  }

  async log(limit?: number): Promise<any[]> {
    const output = await this.exec(['log', '--json']);
    const parsed = JSON.parse(output);
    return Array.isArray(parsed) ? parsed : [];
  }

  async tokens(): Promise<any> {
    const output = await this.exec(['tokens', '--json']);
    return JSON.parse(output);
  }

  async checkpoint(step: number): Promise<any> { return this.show(step); }
  async turn(step: number): Promise<any> { return this.show(step); }
  async transcript(session?: string, step?: number, limit?: number, offset?: number): Promise<any[]> { return this.messages(session, step, limit, offset); }
  async dashboard(): Promise<any> { return this.stats(); }
  async repos(repoPath?: string): Promise<any> { return this.status(repoPath); }


  async status(repoPath?: string): Promise<any> {
    const output = await this.exec(['status', '--json'], repoPath);
    return JSON.parse(output);
  }

  async checkStaleFacts(cwd?: string): Promise<any> {
    if (!vscode.workspace.isTrusted) throw new TraceCliError('Trace requires a trusted workspace.', 'untrusted');
    const repoPath = cwd ?? await this.chooseWorkspacePath('Select the workspace folder to check stale decisions');
    if (!repoPath) return undefined;
    const resolution = resolveTraceCli();
    const brainBin = findCompanion('trace-brain', 'path' in resolution ? resolution.path : undefined, host);
    if (!brainBin) throw new TraceCliError('trace-brain was not found next to trace, on PATH or in the usual install directories.', 'not-found');
    const args = ['facts', 'check-stale', '--json'];
    const result = await spawnCli(brainBin, args, repoPath, 10000, 1024 * 1024);
    if (result.error) {
      log?.error(`trace-brain ${formatArgs(args)} -> exit ${result.code ?? result.error.signal ?? result.error.code}${result.stderr ? `\n${clip(result.stderr)}` : ''}`);
      throw new TraceCliError(result.stderr || result.error.message, classifyFailure(result.stderr));
    }
    log?.info(`trace-brain ${formatArgs(args)} -> exit 0`);
    return JSON.parse(result.stdout);
  }
}
