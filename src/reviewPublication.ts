import { randomUUID } from 'crypto';
import { constants } from 'fs';
import { mkdtemp, open, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import * as vscode from 'vscode';
import type { TraceCLI } from './cli';
import { parsePublicationReport, parseReviewRevision, reviewDisplayPath } from './review';

const scheme = 'trace-review-publication';
const maxReportBytes = 4 << 20;
const maxRequestBytes = 1 << 20;
const digest = /^[a-f0-9]{64}$/;
const withheldReasons = new Map([
  ['unlocated_or_excluded', 'No publishable source location'],
  ['outside_review_scope', 'Outside the reviewed files or section'],
  ['patch_unavailable', 'GitHub patch unavailable or incomplete'],
  ['outside_added_lines', 'Outside verified added lines'],
  ['inline_comment_limit', 'The review reached the 20-comment limit'],
]);
type PublicationReport = ReturnType<typeof parsePublicationReport>;
type PreparedRequest = {
  repo: string;
  pull_number: number;
  selected_findings: number[];
  report: { protocol: 1; revision: unknown; findings: unknown[]; scope?: unknown; section?: unknown };
};
type PublicationPreview = {
  body: string;
  preview_digest: string;
  comments: { path: string; line: number; start_line?: number; body: string }[];
  comment_finding_numbers: number[];
  withheld: { index: number; reason: string }[];
};
type OpenPreview = {
  content: string;
  request: PreparedRequest;
  revision: PublicationReport['revision'];
  preview: PublicationPreview;
  endpoint: string;
  directory: string;
  busy: boolean;
  reviewURL?: string;
};

function platformEndpoint(value: string) {
  const endpoint = value.trim();
  if (endpoint.length > 2048 || /[\p{Cc}\p{Cf}\s]/u.test(endpoint) || !/^https?:\/\/[^/?#\\]+(?:\/[^?#\\]*)?$/.test(endpoint)) return;
  try {
    const url = new URL(endpoint);
    if (!url.username && !url.password && (url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) return endpoint;
  } catch { /* Invalid endpoint. */ }
}

async function readReport(file: string): Promise<Buffer> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('Choose a regular local review report file.');
    if (stat.size > maxReportBytes) throw new Error('Trace review report exceeds 4 MiB.');
    const bytes = Buffer.alloc(maxReportBytes + 1);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await handle.read(bytes, size, bytes.length - size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > maxReportBytes) throw new Error('Trace review report exceeds 4 MiB.');
    return bytes.subarray(0, size);
  } finally {
    await handle.close();
  }
}

function sameNumbers(left: unknown, right: number[]): boolean {
  return Array.isArray(left) && left.length === right.length && left.every((n, i) => n === right[i]);
}

function sameRevision(value: unknown, expected: PublicationReport['revision'], invalid: () => Error) {
  if (JSON.stringify(parseReviewRevision(value, invalid)) !== JSON.stringify(expected)) throw invalid();
}

async function prepareRequest(cli: TraceCLI, bytes: Buffer, numbers: number[], report: PublicationReport, directory: string): Promise<PreparedRequest> {
  const temp = await mkdtemp(join(tmpdir(), 'trace-review-'));
  try {
    // The CLI reads the same snapshot that populated the picker even if the original file is edited.
    const file = join(temp, 'report.json');
    await writeFile(file, bytes, { mode: 0o600 });
    const output = await cli.exec(['review', 'github-request', `--finding=${numbers.join(',')}`, '--', file], directory);
    const invalid = () => new Error('The Trace CLI did not prepare the selected findings. Use a CLI with review github-request --finding.');
    const request = JSON.parse(output);
    if (Buffer.byteLength(output) > maxRequestBytes || request?.repo !== report.pullRequest.repository ||
        request.pull_number !== report.pullRequest.number || !sameNumbers(request.selected_findings, numbers) ||
        request.report?.protocol !== 1 || !Array.isArray(request.report.findings) || request.report.findings.length !== numbers.length ||
        request.preview_digest !== undefined) throw invalid();
    sameRevision(request.report.revision, report.revision, invalid);
    const selected = new Map(report.findings.map(finding => [finding.number, finding]));
    const findings = request.report.findings.map((finding: any, i: number) => {
      const expected = selected.get(numbers[i]);
      if (!expected || finding?.file !== expected.file || finding.start_line !== expected.startLine ||
          (finding.end_line ?? finding.start_line) !== expected.endLine || typeof finding.title !== 'string' ||
          finding.title.slice(0, 200) !== expected.title) throw invalid();
      const { file, start_line, end_line, severity, title, detail } = finding;
      return { file, start_line, end_line, severity, title, detail };
    });
    return { repo: request.repo, pull_number: request.pull_number, selected_findings: numbers,
      report: { protocol: 1, revision: request.report.revision, findings, scope: request.report.scope, section: request.report.section } };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

function parsePreview(text: string, report: PublicationReport, numbers: number[]): PublicationPreview {
  const preview = JSON.parse(text);
  const invalid = () => new Error('Platform did not return a valid preview for this finding selection and revision.');
  if (preview?.event !== 'COMMENT' || preview.commit_id !== report.revision.head || typeof preview.preview_digest !== 'string' ||
      !digest.test(preview.preview_digest) || typeof preview.body !== 'string' || !sameNumbers(preview.selected_findings, numbers) ||
      !Array.isArray(preview.comments) || preview.comments.length > 20 || !Array.isArray(preview.comment_finding_numbers) ||
      preview.comment_finding_numbers.length !== preview.comments.length || !Array.isArray(preview.withheld) ||
      preview.comments.length + preview.withheld.length !== numbers.length) throw invalid();
  sameRevision(preview.revision, report.revision, invalid);
  const findings = new Map(report.findings.map(finding => [finding.number, finding]));
  const accounted = new Set<number>();
  for (const [i, comment] of preview.comments.entries()) {
    const number = preview.comment_finding_numbers[i];
    const finding = findings.get(number);
    if (!finding || !numbers.includes(number) || accounted.has(number) || comment?.path !== finding.file || comment.side !== 'RIGHT' ||
        comment.line !== finding.endLine || typeof comment.body !== 'string' ||
        (finding.startLine === finding.endLine ? comment.start_line !== undefined || comment.start_side !== undefined :
          comment.start_line !== finding.startLine || comment.start_side !== 'RIGHT')) throw invalid();
    accounted.add(number);
  }
  for (const item of preview.withheld) {
    const number = numbers[item?.index];
    if (!Number.isSafeInteger(item?.index) || number === undefined || accounted.has(number) || !withheldReasons.has(item.reason)) throw invalid();
    accounted.add(number);
  }
  return preview;
}

function renderPreview(preview: PublicationPreview, report: PublicationReport, numbers: number[], endpoint: string) {
  const { repository, number, baseTip } = report.pullRequest;
  const quote = (text: string) => text.split(/\r\n|\r|\n/).map(line => `    ${line}`).join('\n');
  const lines = [`GitHub review for ${repository}#${number}`, `Platform ${endpoint}`, `Comparison base ${report.revision.base}`,
    `Base tip ${baseTip}`, `Head ${report.revision.head}`];
  if (report.revision.pullRequestBase) lines.push(`Original PR merge base ${report.revision.pullRequestBase}`);
  lines.push('', preview.comments.length ? 'Use Publish GitHub Review in the editor toolbar after checking these comments.' :
    'This preview has no comments that can be published.', '', 'Review body', quote(preview.body));
  for (const [i, comment] of preview.comments.entries()) {
    const range = comment.start_line === undefined ? `${comment.line}` : `${comment.start_line}–${comment.line}`;
    lines.push('', `Finding ${preview.comment_finding_numbers[i]} · ${reviewDisplayPath(comment.path)}:${range}`, quote(comment.body));
  }
  if (preview.withheld.length) {
    lines.push('', 'Withheld findings', ...preview.withheld.map(item => `Finding ${numbers[item.index]} · ${withheldReasons.get(item.reason)}`));
  }
  return lines.join('\n');
}

function reviewURL(text: string, state: OpenPreview): string {
  const response = JSON.parse(text);
  const invalid = () => new Error('Platform did not return a matching GitHub review receipt. Retry from this preview to check the outcome.');
  if (!Number.isSafeInteger(response?.review_id) || response.review_id < 1 || typeof response.reused !== 'boolean' ||
      response.inline_comments !== state.preview.comments.length || response.withheld !== state.preview.withheld.length) throw invalid();
  sameRevision(response.revision, state.revision, invalid);
  const url = `https://github.com/${state.request.repo}/pull/${state.request.pull_number}#pullrequestreview-${response.review_id}`;
  if (response.url !== url) throw invalid();
  return url;
}

export function registerReviewPublication(cli: TraceCLI): vscode.Disposable {
  const documents = new Map<string, OpenPreview>();
  const reportError = (error: unknown) => {
    void vscode.window.showErrorMessage(`Trace GitHub review: ${error instanceof Error ? error.message.trim() : String(error)}`);
  };
  return vscode.Disposable.from(
    vscode.workspace.registerTextDocumentContentProvider(scheme, {
      provideTextDocumentContent(uri) { return documents.get(uri.toString())?.content; },
    }),
    vscode.workspace.onDidCloseTextDocument(document => { if (document.uri.scheme === scheme) documents.delete(document.uri.toString()); }),
    vscode.commands.registerCommand('trace.reviewPublicationPreview', async () => {
      try {
        if (!vscode.workspace.isTrusted) throw new Error('Trace requires a trusted workspace.');
        const directory = await cli.chooseWorkspacePath();
        if (!directory) return;
        const [file] = await vscode.window.showOpenDialog({ canSelectMany: false, openLabel: 'Choose review report',
          filters: { 'Trace review JSON': ['json'] } }) ?? [];
        if (!file) return;
        if (file.scheme !== 'file') throw new Error('Choose a local Trace review JSON report.');
        const bytes = await readReport(file.fsPath);
        const report = parsePublicationReport(bytes.toString('utf8'));
        const endpointInput = await vscode.window.showInputBox({ title: 'Trace Platform for GitHub review', value: 'https://usetrace.si',
          prompt: 'Use the endpoint for your saved GitHub connection',
          validateInput: value => platformEndpoint(value) ? undefined : 'Enter an HTTPS endpoint or a loopback HTTP endpoint.' });
        if (endpointInput === undefined) return;
        const endpoint = platformEndpoint(endpointInput);
        if (!endpoint) throw new Error('Enter an HTTPS endpoint or a loopback HTTP endpoint.');
        if (!report.findings.length) throw new Error('This report has no findings with source locations.');
        const choices = report.findings.map(finding => ({ number: finding.number,
          label: `${finding.number}. ${finding.title.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\$\(/g, '$ (')}`,
          description: `${reviewDisplayPath(finding.file)}:${finding.startLine}` }));
        const { repository, number } = report.pullRequest;
        const picked = await vscode.window.showQuickPick(choices, { canPickMany: true, matchOnDescription: true,
          title: `Select findings to preview for ${repository}#${number}`,
          placeHolder: `Only selected findings are sent to ${endpoint} for preview` });
        if (!picked?.length) return;
        const numbers = picked.map(item => item.number).sort((a, b) => a - b);
        const { request, preview } = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification,
          title: 'Preparing GitHub review publication preview' }, async () => {
          const request = await prepareRequest(cli, bytes, numbers, report, directory);
          const text = await cli.sendReviewPublication(endpoint, repository, JSON.stringify(request), directory);
          return { request, preview: parsePreview(text, report, numbers) };
        });
        if (!vscode.workspace.isTrusted) return;
        const uri = vscode.Uri.from({ scheme, path: `/GitHub Review ${number}.txt`, query: randomUUID() });
        const key = uri.toString();
        documents.set(key, { content: renderPreview(preview, report, numbers, endpoint), request, revision: report.revision,
          preview, endpoint, directory, busy: false });
        try {
          await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), { preview: false });
        } catch (error) {
          documents.delete(key);
          throw error;
        }
      } catch (error) { reportError(error); }
    }),
    vscode.commands.registerCommand('trace.reviewPublicationConfirm', async () => {
      const uri = vscode.window.activeTextEditor?.document.uri;
      if (!vscode.workspace.isTrusted || uri?.scheme !== scheme) return;
      const key = uri.toString();
      const state = documents.get(key);
      if (!state || state.busy) return;
      const { request, preview, endpoint, directory } = state;
      if (!preview.comments.length) {
        void vscode.window.showInformationMessage('This preview has no comments that can be published.');
        return;
      }
      state.busy = true;
      let publishedURL: string | undefined;
      try {
        if (!state.reviewURL) {
          const publish = 'Publish review';
          const choice = await vscode.window.showWarningMessage(`Publish ${preview.comments.length} inline comment(s) to ${request.repo}#${request.pull_number}?`,
            { modal: true, detail: `Platform ${endpoint}\nHead ${state.revision.head}\nPeople with access to the pull request can read the comments.` }, publish);
          if (choice !== publish || documents.get(key) !== state || !vscode.workspace.isTrusted) return;
          const output = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Publishing GitHub review' },
            () => cli.sendReviewPublication(endpoint, request.repo, JSON.stringify({ ...request, preview_digest: preview.preview_digest }), directory));
          state.reviewURL = reviewURL(output, state);
        }
        publishedURL = state.reviewURL;
      } catch (error) { reportError(error); }
      finally { state.busy = false; }
      if (publishedURL) {
        const openGitHub = 'Open on GitHub';
        if (await vscode.window.showInformationMessage('GitHub review published.', openGitHub) === openGitHub) {
          await vscode.env.openExternal(vscode.Uri.parse(publishedURL));
        }
      }
    }),
    { dispose: () => documents.clear() },
  );
}
