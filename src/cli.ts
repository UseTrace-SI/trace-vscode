import { execFile } from 'child_process';
import { existsSync } from 'fs';
import { dirname, join } from 'path';
import * as vscode from 'vscode';
import { committedReviewSourceArgs, parseReviewCatalog, parseReviewPlan, parseReviewSections, parseReviewSource, recordedReviewStep, reviewCatalogArgs, reviewPreviewArgs, reviewSectionsArgs,
  type ReviewCatalog, type ReviewPlan, type ReviewPreviewOptions, type ReviewPreviewSource, type ReviewSectionCatalog, type ReviewSourceRevision,
  type ReviewSourceTarget } from './review';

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

  async exec(args: string[], repoPath = this.repoPath ?? this.workspacePath(), timeout = 10000, input?: string): Promise<string> {
    if (!vscode.workspace.isTrusted) throw new Error('Trace requires a trusted workspace.');
    if (!repoPath) throw new Error('Open a file in the repository you want to inspect.');
    const cli = vscode.workspace.getConfiguration('trace', vscode.Uri.file(repoPath)).get('cliPath', 'trace');
    return new Promise((resolve, reject) => {
      let inputError: Error | undefined;
      const child = execFile(cli, ['--repo', repoPath, ...args], { cwd: repoPath, maxBuffer: 8 * 1024 * 1024, timeout }, (err, stdout, stderr) => {
        if (err) {
          if (err.code === 'ENOENT') {
            reject(new Error(`trace CLI not found at "${cli}". Install it or set trace.cliPath in settings.`));
          } else if (err.killed && err.signal === 'SIGTERM') {
            reject(new Error(`Trace command timed out after ${timeout / 1000} seconds.`));
          } else {
            reject(new Error(stderr || err.message));
          }
          return;
        }
        if (inputError) { reject(new Error('Could not send the request to the Trace CLI.')); return; }
        resolve(stdout);
      });
      if (input !== undefined) {
        child.stdin?.on('error', error => { inputError = error; });
        child.stdin?.end(input);
      }
    });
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
    if (!vscode.workspace.isTrusted) throw new Error('Trace requires a trusted workspace.');
    const repoPath = cwd ?? await this.chooseWorkspacePath('Select the workspace folder to check stale decisions');
    if (!repoPath) return undefined;
    const cli = vscode.workspace.getConfiguration('trace', vscode.Uri.file(repoPath)).get('cliPath', 'trace');
    const sibling = dirname(cli) !== '.' ? join(dirname(cli), 'trace-brain') : '';
    const brainBin = sibling && existsSync(sibling) ? sibling : 'trace-brain';
    return new Promise((resolve, reject) => {
      execFile(brainBin, ['facts', 'check-stale', '--json'], { cwd: repoPath, maxBuffer: 1024 * 1024, timeout: 10000 }, (err, stdout, stderr) => {
        if (err) {
          reject(new Error(stderr || err.message));
          return;
        }
        try {
          resolve(JSON.parse(stdout));
        } catch (parseErr: any) {
          reject(parseErr);
        }
      });
    });
  }
}
