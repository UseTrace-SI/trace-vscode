import { execFile } from 'child_process';
import { randomUUID } from 'crypto';
import { promisify } from 'util';
import * as vscode from 'vscode';
import type { TraceCLI } from './cli';
import { decisionQueryError, decisionValidityError, normalizeReviewGitHubURL, renderReviewPreview, reviewDisplayPath, reviewRangeError, reviewRulesPathError, reviewSectionLabel,
  type ReviewCatalog, type ReviewPlan, type ReviewPreviewOptions, type ReviewPreviewSource, type ReviewSectionCatalog, type ReviewSourceRevision,
  type ReviewSourceTarget } from './review';

const scheme = 'trace-review-preview';
const sourceScheme = 'trace-review-source';
const execGit = promisify(execFile);
const sourceLabels = { symbol: 'Changed symbol', caller: 'Caller', test: 'Candidate test', http_test: 'HTTP route test (path match)' };

async function defaultRange(directory: string): Promise<string> {
  try {
    const { stdout } = await execGit('git', ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], {
      cwd: directory, timeout: 2000, maxBuffer: 4096,
    });
    const candidate = `${stdout.trim()}...HEAD`;
    if (!reviewRangeError(candidate)) return candidate;
  } catch {
    // A missing local remote HEAD is common in newly cloned repositories.
  }
  return 'origin/main...HEAD';
}

async function previewWithFileSelection(cli: TraceCLI, options: ReviewPreviewOptions, directory: string): Promise<ReviewPlan | undefined> {
  let catalog: ReviewCatalog | undefined;
  let fileIDs: string[] | undefined;
  let chosen: ReviewSectionCatalog['sections'][number] | undefined;
  const sameRevision = (value: Pick<ReviewPlan, 'base' | 'head' | 'pullRequest' | 'pullRequestBase'>) => !catalog ||
    (value.base === catalog.base && value.head === catalog.head && value.pullRequestBase === catalog.pullRequestBase &&
      JSON.stringify(value.pullRequest) === JSON.stringify(catalog.pullRequest));
  for (;;) {
    try {
      const plan = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Preparing Trace review preview' },
        () => cli.previewReview(fileIDs === undefined ? options : { ...options, fileIDs, sectionID: chosen?.id }, directory));
      if (!sameRevision(plan) || (catalog && plan.scope?.selected !== fileIDs?.length) ||
          (chosen && JSON.stringify(plan.section) !== JSON.stringify(chosen.range))) {
        throw new Error('The pull request or selected scope changed. Reopen the review to select files again.');
      }
      if (options.rulesPath !== undefined && !plan.unchanged && !plan.criteria) {
        throw new Error('Update the Trace CLI to a build that identifies the review rules commit.');
      }
      return plan;
    } catch (error) {
      if (chosen || !(error instanceof Error) || !error.message.includes('review diff exceeds 64 KiB')) throw error;
      catalog ??= await cli.listReviewFiles(options, directory);
      if (fileIDs?.length === 1) {
        const sections = await cli.listReviewSections(options, directory, fileIDs[0]);
        if (sections.fileID !== fileIDs[0] || !sameRevision(sections)) {
          throw new Error('The pull request changed. Reopen the review to select a section.');
        }
        const choices = sections.sections.filter(part => part.patchBytes > 0).map(part => ({
          label: `Section ${part.range.number} of ${part.range.total}`, description: reviewSectionLabel(part.range), part,
        }));
        if (!choices.length) throw new Error('This file has no text sections within the review limit.');
        const result = await vscode.window.showQuickPick(choices, {
          title: `Choose a section of ${reviewDisplayPath(sections.path)}`,
          placeHolder: choices.length < sections.sections.length ? 'Some lines exceed the section limit.' : undefined,
        });
        if (!result) return undefined;
        chosen = result.part;
        continue;
      }
      const title = fileIDs ? 'Selected patch is too large. Choose fewer files.' : 'Patch is too large. Choose files to review.';
      const files = await vscode.window.showQuickPick(catalog.files.map(file => ({
        label: reviewDisplayPath(file.path), description: file.binary ? 'Binary' : `+${file.added} −${file.removed}`, id: file.id,
      })), {
        title,
        canPickMany: true,
      });
      if (!files?.length) return undefined;
      fileIDs = files.map(file => file.id);
    }
  }
}

export function registerReviewPreview(cli: TraceCLI): vscode.Disposable {
  const documents = new Map<string, ReturnType<typeof renderReviewPreview> & {
    directory: string; revision: ReviewSourceRevision; sources: ReviewSourceTarget[];
  }>();
  const sourceDocuments = new Map<string, string>();
  const openPreview = async (mode: 'range' | 'github' | 'githubURL' | 'followUp') => {
    try {
      if (!vscode.workspace.isTrusted) throw new Error('Trace requires a trusted workspace.');
      const directory = await cli.chooseWorkspacePath();
      if (!directory) return;
      let inputMode = mode;
      if (mode === 'followUp') {
        const selected = await vscode.window.showQuickPick([
          { label: 'GitHub pull request URL', description: 'Read the current commits with GitHub CLI', mode: 'githubURL' as const },
          { label: 'Saved GitHub pull request JSON', description: 'Use a local snapshot of the pull request', mode: 'github' as const },
        ], { title: 'Select the current pull request' });
        if (!selected) return;
        inputMode = selected.mode;
      }
      let source: ReviewPreviewSource;
      if (inputMode === 'githubURL') {
        const url = await vscode.window.showInputBox({
          title: mode === 'followUp' ? 'Preview a GitHub Pull Request Follow-up' : 'Preview a GitHub Pull Request',
          prompt: 'Enter the PR URL to read its metadata using your GitHub CLI login',
          placeHolder: 'https://github.com/OWNER/REPO/pull/42',
          validateInput: input => normalizeReviewGitHubURL(input) ? undefined : 'Enter a github.com pull request URL.',
        });
        if (url === undefined) return;
        source = { githubPRURL: url };
      } else if (inputMode === 'github') {
        const files = await vscode.window.showOpenDialog({
          canSelectMany: false, filters: { 'GitHub pull request JSON': ['json'] }, openLabel: 'Preview pull request',
        });
        const file = files?.[0];
        if (!file) return;
        if (file.scheme !== 'file') throw new Error('Choose a local GitHub pull request JSON file.');
        source = { githubPR: file.fsPath };
      } else {
        const range = await vscode.window.showInputBox({
          title: 'Trace Pull Request Review',
          prompt: 'Enter a pull request range (BASE...HEAD) or two commits (BASE..HEAD)',
          value: await defaultRange(directory),
          validateInput: reviewRangeError,
        });
        if (range === undefined) return;
        source = { range };
      }
      if (mode === 'followUp' && source.range === undefined) {
        const reports = await vscode.window.showOpenDialog({
          canSelectMany: false, filters: { 'Trace review report': ['json'] }, openLabel: 'Use earlier review',
        });
        const report = reports?.[0];
        if (!report) return;
        if (report.scheme !== 'file') throw new Error('Choose a local Trace review JSON report.');
        source.sinceReview = report.fsPath;
      }
      const evidence = await vscode.window.showQuickPick([
        { id: 'criteria', label: 'Review criteria', description: 'A repository rules file at the review base' },
        { id: 'provenance', label: 'Recorded provenance', description: 'Prompts and checkpoints for changed hunks' },
        { id: 'impact', label: 'Caller impact', description: 'Changed symbols, caller paths, and candidate test files' },
        { id: 'decisions', label: 'Project decisions', description: 'Assertions known and valid at the review base' },
        { id: 'datedDecisions', label: 'Project decisions for a specific date', description: 'Assertions already known at the review base' },
      ], { title: 'Choose optional review evidence', canPickMany: true });
      if (!evidence) return;
      let rulesPath: string | undefined;
      if (evidence.some(item => item.id === 'criteria')) {
        rulesPath = await vscode.window.showInputBox({
          title: 'Review Criteria',
          prompt: 'Enter the repository-relative rules file at the review base',
          value: 'REVIEW.md',
          validateInput: reviewRulesPathError,
        });
        if (rulesPath === undefined) return;
      }
      let decisionQuery: string | undefined;
      let decisionValidAt: string | undefined;
      const datedDecisions = evidence.some(item => item.id === 'datedDecisions');
      if (datedDecisions || evidence.some(item => item.id === 'decisions')) {
        decisionQuery = await vscode.window.showInputBox({
          title: 'Search project decisions',
          prompt: 'Enter the topics to look up in Trace Brain',
          validateInput: decisionQueryError,
        });
        if (decisionQuery === undefined) return;
      }
      if (datedDecisions) {
        decisionValidAt = await vscode.window.showInputBox({
          title: 'When should these decisions apply?',
          prompt: 'Only decisions already recorded at the review base are eligible',
          placeHolder: '2026-06-01T00:00:00Z',
          validateInput: decisionValidityError,
        });
        if (decisionValidAt === undefined) return;
      }
      const plan = await previewWithFileSelection(cli, { ...source, rulesPath, decisionQuery, ...(datedDecisions ? { decisionValidAt } : {}),
        provenance: evidence.some(item => item.id === 'provenance'), impact: evidence.some(item => item.id === 'impact') }, directory);
      if (!plan) return;
      if (mode !== 'range' && !plan.pullRequest) throw new Error('Trace did not return the GitHub pull request identity.');
      if (mode === 'followUp' && !plan.pullRequestBase) throw new Error('Trace did not return follow-up revision metadata.');
      if (plan.unchanged) {
        void vscode.window.showInformationMessage('No reviewable changes since the saved review.');
        return;
      }
      const uri = vscode.Uri.from({ scheme, path: `/Trace Review ${plan.head.slice(0, 8)}.txt`, query: randomUUID() });
      const key = uri.toString();
      documents.set(key, { ...renderReviewPreview(plan), directory,
        revision: { base: plan.base, head: plan.head, pullRequestBase: plan.pullRequestBase }, sources: plan.preview?.source_targets ?? [] });
      try {
        const document = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(document, { preview: true });
      } catch (error) {
        documents.delete(key);
        throw error;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message.trim() : String(error);
      void vscode.window.showErrorMessage(`Trace review preview: ${message}`);
    }
  };
  return vscode.Disposable.from(
    vscode.workspace.registerTextDocumentContentProvider(scheme, {
      provideTextDocumentContent(uri) { return documents.get(uri.toString())?.content; },
    }),
    vscode.workspace.registerTextDocumentContentProvider(sourceScheme, {
      provideTextDocumentContent(uri) { return sourceDocuments.get(uri.toString()); },
    }),
    vscode.workspace.onDidCloseTextDocument(document => {
      if (document.uri.scheme === scheme) documents.delete(document.uri.toString());
      if (document.uri.scheme === sourceScheme) sourceDocuments.delete(document.uri.toString());
    }),
    vscode.commands.registerCommand('trace.reviewPreviewJump', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.uri.scheme !== scheme) return;
      const targets = documents.get(editor.document.uri.toString())?.targets;
      if (!targets?.length) return;
      const target = await vscode.window.showQuickPick(targets, { title: 'Jump to a review section' });
      if (!target || editor.document.isClosed || target.line > editor.document.lineCount) return;
      const position = new vscode.Position(target.line - 1, 0);
      editor.selection = new vscode.Selection(position, position);
      editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.AtTop);
    }),
    vscode.commands.registerCommand('trace.reviewPreviewSource', async () => {
      try {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.uri.scheme !== scheme) return;
        if (!vscode.workspace.isTrusted) throw new Error('Trace requires a trusted workspace.');
        const key = editor.document.uri.toString();
        const preview = documents.get(key);
        if (!preview?.sources.length) {
          void vscode.window.showInformationMessage('Preview a review with Caller impact to open its committed source locations.');
          return;
        }
        const picked = await vscode.window.showQuickPick(preview.sources.map(target => ({
          label: `${reviewDisplayPath(target.path)}:${target.line}`,
          description: `${target.side === 'base' ? 'Base' : 'Head'} ${preview.revision[target.side].slice(0, 12)} · ${sourceLabels[target.kind]}`,
          target,
        })), { title: 'Open committed review source' });
        if (!picked || !documents.has(key)) return;
        const { target } = picked;
        const content = await cli.reviewSource(preview.revision, target, preview.directory);
        if (!documents.has(key)) return;
        const uri = vscode.Uri.from({ scheme: sourceScheme, path: `/${preview.revision[target.side]}/${target.path}`, query: randomUUID() });
        const sourceKey = uri.toString();
        sourceDocuments.set(sourceKey, content);
        try {
          const document = await vscode.workspace.openTextDocument(uri);
          const position = new vscode.Position(target.line - 1, 0);
          await vscode.window.showTextDocument(document, { preview: false, selection: new vscode.Range(position, position) });
        } catch (error) {
          sourceDocuments.delete(sourceKey);
          throw error;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message.trim() : String(error);
        void vscode.window.showErrorMessage(`Trace review source: ${message}`);
      }
    }),
    vscode.commands.registerCommand('trace.reviewPreview', () => openPreview('range')),
    vscode.commands.registerCommand('trace.reviewPreviewGitHub', () => openPreview('github')),
    vscode.commands.registerCommand('trace.reviewPreviewGitHubURL', () => openPreview('githubURL')),
    vscode.commands.registerCommand('trace.reviewPreviewFollowUp', () => openPreview('followUp')),
    { dispose: () => { documents.clear(); sourceDocuments.clear(); } },
  );
}
