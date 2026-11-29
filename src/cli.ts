import { execFile } from 'child_process';
import * as vscode from 'vscode';

export class TraceCLI {
  private cliPath(): string {
    return vscode.workspace.getConfiguration('trace').get('cliPath', 'trace');
  }

  async exec(args: string[]): Promise<string> {
    const cli = this.cliPath();
    return new Promise((resolve, reject) => {
      execFile(cli, args, { maxBuffer: 1024 * 1024, timeout: 10000 }, (err, stdout, stderr) => {
        if (err) {
          if (err.code === 'ENOENT') {
            reject(new Error(`trace CLI not found at "${cli}". Install it or set trace.cliPath in settings.`));
          } else {
            reject(new Error(stderr || err.message));
          }
          return;
        }
        resolve(stdout);
      });
    });
  }

  async why(file: string, line: number): Promise<any> {
    const output = await this.exec(['why', '--json', `${file}:${line}`]);
    return JSON.parse(output);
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

  async reviewFindings(): Promise<any[]> {
    const output = await this.exec(['review', '--json', '--findings-only']);
    const parsed = JSON.parse(output);
    return parsed.findings || [];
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
    const args = ['status', '--json'];
    if (repoPath) args.push('--repo', repoPath);
    const output = await this.exec(args);
    return JSON.parse(output);
  }

  async checkStaleFacts(cwd?: string): Promise<any> {
    return new Promise((resolve, reject) => {
      execFile('trace-brain', ['facts', 'check-stale', '--json'], { cwd, maxBuffer: 1024 * 1024, timeout: 10000 }, (err, stdout, stderr) => {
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
