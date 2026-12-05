import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TraceCLI } from '../src/cli';
import { committedReviewSourceArgs, decisionQueryError, decisionValidityError, parseReviewCatalog, parseReviewPlan, parseReviewSource, renderReviewPreview, reviewPreviewArgs, reviewRangeError } from '../src/review';
import { registerReviewPreview } from '../src/reviewPreview';

const ui = vi.hoisted(() => {
  const register = () => vi.fn((..._args: unknown[]) => ({ dispose() {} }));
  return {
    workspace: {
      isTrusted: true,
      workspaceFolders: [] as unknown[],
      openTextDocument: vi.fn(),
      registerTextDocumentContentProvider: register(),
      onDidCloseTextDocument: register(),
    },
    registerCommand: register(),
    activeTextEditor: undefined as unknown,
    showQuickPick: vi.fn(),
    showInputBox: vi.fn(),
    showOpenDialog: vi.fn(),
    showTextDocument: vi.fn(),
    showErrorMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    withProgress: vi.fn((_options: unknown, run: () => Promise<unknown>) => run()),
  };
});

vi.mock('vscode', () => ({
  workspace: ui.workspace,
  window: ui,
  commands: { registerCommand: ui.registerCommand },
  Disposable: { from: (...subscriptions: { dispose(): void }[]) => ({ dispose: () => subscriptions.forEach(d => d.dispose()) }) },
  ProgressLocation: { Notification: 15 },
  Position: class { constructor(readonly line: number, readonly character: number) {} },
  Selection: class { constructor(readonly anchor: unknown, readonly active: unknown) {} },
  Range: class { constructor(readonly start: unknown, readonly end: unknown) {} },
  TextEditorRevealType: { AtTop: 2 },
  Uri: { from: (uri: { scheme: string; path: string; query: string }) => ({ ...uri, toString: () => `${uri.scheme}:${uri.path}?${uri.query}` }) },
}));

vi.mock('child_process', () => ({
  execFile: vi.fn((_program: string, _args: string[], _options: unknown, callback: (error: null, result: { stdout: string }) => void) =>
    callback(null, { stdout: 'origin/trunk\n' })),
}));

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const prompt = 'Review the diff\n\n<untrusted_diff>\n+changed code\n</untrusted_diff>';
const response = JSON.stringify({ protocol: 1, revision: { base, head }, results: [{ status: 'planned', prompt }] });
const baseTip = 'c'.repeat(40);
const responseWithPR = JSON.stringify({
  ...JSON.parse(response),
  revision: { base, head, pull_request: { repository: 'owner/repo', number: 42, base_tip: baseTip } },
});
const evidence = {
  version: 1, file_count: 2, diff_parsed: true,
  files: [{ path: 'folder/test\nname.ts', stats: { added: 1, removed: 0, binary: false, deleted: false } }],
  sections: [{ kind: 'diff', line: 4, text: '+changed code\n' }],
};
const responseWithEvidence = (preview: unknown, output = response): string => JSON.stringify({ ...JSON.parse(output), preview });
const criteriaText = 'Check API compatibility.\n';
const responseWithCriteria = {
  ...JSON.parse(response), criteria: { path: 'docs/Team Rules.md', commit: base },
  results: [{ status: 'planned', prompt: `Review the diff\n\n<untrusted_review_criteria>\n${criteriaText}</untrusted_review_criteria>\n\n<untrusted_diff>\n+changed code\n</untrusted_diff>` }],
  preview: { ...evidence, sections: [{ kind: 'criteria', line: 4, text: criteriaText }, { ...evidence.sections[0], line: 8 }] },
};
const sourceTarget = { side: 'head', kind: 'http_test', path: 'test/spec with space.ts', line: 2 } as const;
const sourceText = 'first line\r\nexact committed request\r\n';
const sourceResponse = JSON.stringify({ protocol: 1, commit: head, path: sourceTarget.path, line: sourceTarget.line, text: sourceText });
const callerImpact = 'Candidate test request\n';
const responseWithSources = JSON.stringify({
  ...JSON.parse(response),
  results: [{ status: 'planned', prompt: `Review the diff\n\n<untrusted_change_impact>\n${callerImpact}</untrusted_change_impact>\n\n<untrusted_diff>\n+changed code\n</untrusted_diff>` }],
  preview: { ...evidence, sections: [
    { kind: 'impact', line: 4, text: callerImpact }, { kind: 'diff', line: 8, text: '+changed code\n' },
  ], source_targets: [sourceTarget] },
});

describe('review preview CLI contract', () => {
  it('accepts bounded source locations and checks the returned Git identity', () => {
    const plan = parseReviewPlan(responseWithSources);
    expect(plan.preview?.source_targets).toEqual([sourceTarget]);
    expect(committedReviewSourceArgs({ ...plan, pullRequestBase: baseTip }, sourceTarget)).toEqual([
      'review', 'source', `--base=${base}`, `--head=${head}`, `--review-policy-rev=${baseTip}`,
      '--side=head', '--line=2', '--', sourceTarget.path,
    ]);
    expect(parseReviewSource(sourceResponse, plan, sourceTarget)).toBe(sourceText);
    expect(() => parseReviewSource(sourceResponse, plan, { ...sourceTarget, side: 'base' })).toThrow('invalid committed review source');
    expect(() => parseReviewSource(sourceResponse, plan, { ...sourceTarget, line: 1 })).toThrow('invalid committed review source');
    for (const path of ['../outside.ts', 'C:/absolute.ts', 'test//file.ts', '/tmp/path.ts', 'dir/\nfoo']) {
      const invalid = JSON.parse(responseWithSources);
      invalid.preview.source_targets[0].path = path;
      expect(() => parseReviewPlan(JSON.stringify(invalid))).toThrow('invalid review evidence');
    }
    expect(() => parseReviewPlan(responseWithEvidence({ ...evidence, source_targets: [sourceTarget] })))
      .toThrow('invalid review evidence');
  });

  it('builds a local preview with independently selected evidence', async () => {
    expect(reviewPreviewArgs({ range: ' origin/trunk...HEAD ' })).toEqual([
      'review', '--json', '--structured', '--no-launch', '--rev=origin/trunk...HEAD',
    ]);
    const cli = new TraceCLI();
    const exec = vi.spyOn(cli, 'exec').mockResolvedValue(response);
    const options = { range: 'base..topic', impact: true, provenance: true, decisionQuery: 'storage migrations' };
    expect(await cli.previewReview(options, '/root/repository')).toEqual({ base, head, prompt });
    expect(exec).toHaveBeenCalledWith([
      'review', '--json', '--structured', '--no-launch', '--rev=base..topic',
      '--with-provenance', '--with-impact', '--decision-query=storage migrations',
    ], '/root/repository', 150000);
    expect(reviewPreviewArgs({ githubPR: '/projects/pull request.json' })).toEqual([
      'review', '--json', '--structured', '--no-launch', '--github-pr=/projects/pull request.json',
    ]);
  });

  it('rejects invalid ranges, empty or oversized queries, and mismatched preview reports', () => {
    for (const range of ['HEAD', '...HEAD', 'main..', 'main....topic', 'main..topic..end', '--help..HEAD', 'base\x00..HEAD']) {
      expect(reviewRangeError(range)).toBeDefined();
    }
    expect(decisionQueryError('?!')).toBeDefined();
    expect(decisionQueryError('é'.repeat(2050))).toBeDefined();
    expect(decisionQueryError('Écriture')).toBeUndefined();
    for (const bad of [
      { protocol: 2, revision: { base, head }, results: [{ status: 'planned', prompt }] },
      { protocol: 1, revision: { base, head: '../../secret' }, results: [{ status: 'planned', prompt }] },
      { protocol: 1, revision: { base, head }, results: [{ status: 'completed', prompt }] },
      { protocol: 1, revision: { base, head }, results: [{ status: 'planned', prompt: 'x'.repeat(256 * 1024 + 1) }] },
    ]) {
      expect(() => parseReviewPlan(JSON.stringify(bad))).toThrow('invalid committed review preview');
    }
    const invalid = JSON.parse(responseWithPR);
    invalid.revision.pull_request.repository = 'github.com/../other';
    expect(() => parseReviewPlan(JSON.stringify(invalid))).toThrow('invalid GitHub pull request identity');
  });

  it('uses the canonical PR URL for lookup and keeps URL extras out of the subprocess', () => {
    expect(reviewPreviewArgs({
      githubPRURL: ' https://GITHUB.com/Owner/repo/pull/42/files?view=split#diff-a ',
      sinceReview: '/projects/saved review.json',
    })).toEqual([
      'review', '--json', '--structured', '--no-launch',
      '--github-pr-url=https://github.com/Owner/repo/pull/42', '--since-review=/projects/saved review.json',
    ]);
    for (const githubPRURL of [
      'http://github.com/owner/repo/pull/42', 'https://github.com.example/owner/repo/pull/42',
      'https://owner@github.com/owner/repo/pull/42', 'https://github.com/owner/repo/pull/9007199254740992',
    ]) expect(() => reviewPreviewArgs({ githubPRURL })).toThrow('Enter a github.com pull request URL.');
  });

  it('passes rules paths literally and verifies the reported criteria revision and section', () => {
    expect(reviewPreviewArgs({ range: 'base...head', rulesPath: 'docs/Team Rules.md' })).toContain('--rules=docs/Team Rules.md');
    for (const rulesPath of ['../REVIEW.md', '/REVIEW.md', 'docs/../../REVIEW.md', 'C:REVIEW.md', 'C:\\REVIEW.md', '.', 'docs/', '']) {
      expect(() => reviewPreviewArgs({ range: 'base...head', rulesPath })).toThrow('relative to the repository root');
    }
    const plan = parseReviewPlan(JSON.stringify(responseWithCriteria));
    expect(plan.criteria).toEqual({ path: 'docs/Team Rules.md', commit: base });
    const rendered = renderReviewPreview(plan);
    const target = rendered.targets.find(item => item.label === 'Review criteria');
    expect(rendered.content.split('\n')[target!.line - 1]).toBe('Check API compatibility.');
    expect(() => parseReviewPlan(JSON.stringify({
      ...responseWithCriteria, criteria: { path: 'docs/Team Rules.md', commit: head },
    }))).toThrow('invalid review criteria source');
    expect(() => parseReviewPlan(JSON.stringify({ ...responseWithCriteria, preview: undefined })))
      .toThrow('invalid review criteria source');
    const followUp = {
      ...responseWithCriteria,
      revision: { ...JSON.parse(responseWithPR).revision, base: 'd'.repeat(40), follow_up: { pull_request_base: base } },
    };
    expect(parseReviewPlan(JSON.stringify(followUp)).criteria?.commit).toBe(base);
  });

  it('indexes sections from the CLI manifest and preserves legacy previews', () => {
    const rendered = renderReviewPreview(parseReviewPlan(responseWithEvidence(evidence)));
    expect(rendered.content).toContain('"folder/test\\nname.ts"  +1 −0');
    expect(rendered.content).toContain('1 more file in the patch');
    expect(rendered.content.endsWith(prompt)).toBe(true);
    expect(rendered.targets.map(({ label, line }) => [label, rendered.content.split('\n')[line - 1]])).toEqual([
      ['Changed files', 'Changed files (2)'], ['Patch', '+changed code'],
    ]);
    expect(renderReviewPreview(parseReviewPlan(response)).targets).toEqual([{ label: 'Reviewer prompt', line: 5 }]);
    expect(parseReviewPlan(responseWithEvidence({ version: 2 })).preview).toBeUndefined();
    for (const malformed of [
      { ...evidence, file_count: 0 },
      { ...evidence, sections: [{ kind: 'diff', line: 2, text: '+changed code\n' }] },
      { ...evidence, sections: [{ kind: 'diff', line: 4, text: '+changed' }] },
    ]) expect(() => parseReviewPlan(responseWithEvidence(malformed))).toThrow('invalid review evidence');
  });
});

describe('review preview command', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ui.workspace.isTrusted = true;
    ui.workspace.workspaceFolders = [];
    ui.activeTextEditor = undefined;
  });

  function register(cli: TraceCLI) {
    const registered = registerReviewPreview(cli);
    const callback = (name: string) => ui.registerCommand.mock.calls.find(([id]) => id === name)![1] as () => Promise<void>;
    const provider = ui.workspace.registerTextDocumentContentProvider.mock.calls[0][1] as {
      provideTextDocumentContent(uri: unknown): string | undefined;
    };
    const sourceProvider = ui.workspace.registerTextDocumentContentProvider.mock.calls[1][1] as typeof provider;
    const close = ui.workspace.onDidCloseTextDocument.mock.calls[0][0] as (document: unknown) => void;
    return { registered, run: callback('trace.reviewPreview'), openGitHub: callback('trace.reviewPreviewGitHub'),
      openGitHubURL: callback('trace.reviewPreviewGitHubURL'),
      followUp: callback('trace.reviewPreviewFollowUp'),
      jump: callback('trace.reviewPreviewJump'), openSource: callback('trace.reviewPreviewSource'), provider, sourceProvider, close };
  }

  it('opens the committed evidence source at the exact line in the original repository', async () => {
    const cli = new TraceCLI();
    const workspace = vi.spyOn(cli, 'workspacePath').mockReturnValue('/projects/reviewed repo');
    const exec = vi.spyOn(cli, 'exec').mockResolvedValueOnce(responseWithSources).mockResolvedValueOnce(sourceResponse);
    ui.showInputBox.mockResolvedValueOnce('origin/trunk...HEAD');
    ui.showQuickPick.mockResolvedValueOnce([{ id: 'impact' }]).mockImplementationOnce(async items => items[0]);
    ui.workspace.openTextDocument.mockImplementation(async uri => ({ uri }));
    const { registered, run, openSource, sourceProvider, close } = register(cli);
    await run();
    ui.activeTextEditor = { document: ui.showTextDocument.mock.calls[0][0] };
    workspace.mockReturnValue('/projects/another repo');
    await openSource();
    expect(exec).toHaveBeenNthCalledWith(2, ['review', 'source', `--base=${base}`, `--head=${head}`, '--side=head', '--line=2', '--', sourceTarget.path],
      '/projects/reviewed repo');
    const [document, options] = ui.showTextDocument.mock.calls[1];
    expect(document.uri).toMatchObject({ scheme: 'trace-review-source', path: `/${head}/${sourceTarget.path}` });
    expect(sourceProvider.provideTextDocumentContent(document.uri)).toBe(sourceText);
    expect(options.preview).toBe(false);
    expect(options.selection).toMatchObject({ start: { line: 1, character: 0 }, end: { line: 1, character: 0 } });
    close(document);
    expect(sourceProvider.provideTextDocumentContent(document.uri)).toBeUndefined();
    registered.dispose();
  });

  it('previews the pasted PR URL using the trusted local checkout', async () => {
    const cli = new TraceCLI();
    vi.spyOn(cli, 'workspacePath').mockReturnValue('/projects/repo');
    const exec = vi.spyOn(cli, 'exec').mockResolvedValue(responseWithPR);
    ui.showInputBox.mockResolvedValueOnce('https://github.com/owner/repo/pull/42/files#diff');
    ui.showQuickPick.mockResolvedValueOnce([]);
    ui.workspace.openTextDocument.mockImplementation(async uri => ({ uri }));
    const { registered, openGitHubURL, provider } = register(cli);
    await openGitHubURL();
    expect(exec).toHaveBeenCalledWith([
      'review', '--json', '--structured', '--no-launch', '--github-pr-url=https://github.com/owner/repo/pull/42',
    ], '/projects/repo', 20000);
    const uri = ui.showTextDocument.mock.calls[0][0].uri;
    expect(provider.provideTextDocumentContent(uri)).toContain(`GitHub pull request owner/repo#42\nBase tip ${baseTip}\nMerge base ${base}\nHead ${head}`);
    registered.dispose();
  });

  it('lets a reviewer choose the shared rules file and displays its verified base commit', async () => {
    const cli = new TraceCLI();
    vi.spyOn(cli, 'workspacePath').mockReturnValue('/projects/repo');
    const exec = vi.spyOn(cli, 'exec').mockResolvedValueOnce(JSON.stringify(responseWithCriteria)).mockResolvedValueOnce(response);
    ui.showInputBox.mockResolvedValueOnce('origin/trunk...HEAD').mockResolvedValueOnce('docs/Team Rules.md')
      .mockResolvedValueOnce('origin/trunk...HEAD').mockResolvedValueOnce('docs/Team Rules.md');
    ui.showQuickPick.mockResolvedValueOnce([{ id: 'criteria' }]).mockResolvedValueOnce([{ id: 'criteria' }]);
    ui.workspace.openTextDocument.mockImplementation(async uri => ({ uri }));
    const { registered, run, provider } = register(cli);
    await run();
    expect(ui.showInputBox.mock.calls[1][0].value).toBe('REVIEW.md');
    expect(exec).toHaveBeenNthCalledWith(1, [
      'review', '--json', '--structured', '--no-launch', '--rev=origin/trunk...HEAD', '--rules=docs/Team Rules.md',
    ], '/projects/repo', 20000);
    const uri = ui.showTextDocument.mock.calls[0][0].uri;
    expect(provider.provideTextDocumentContent(uri)).toContain(`Review criteria "docs/Team Rules.md" at ${base}`);
    await run();
    expect(ui.showTextDocument).toHaveBeenCalledTimes(1);
    expect(ui.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('Update the Trace CLI'));
    registered.dispose();
  });

  it('pins the selected workspace folder and releases its read-only preview when closed', async () => {
    const cli = new TraceCLI();
    vi.spyOn(cli, 'workspacePath').mockReturnValue(undefined);
    const preview = vi.spyOn(cli, 'previewReview').mockResolvedValue({ base, head, prompt });
    ui.workspace.workspaceFolders = [
      { name: 'one', uri: { scheme: 'file', fsPath: '/projects/one' } },
      { name: 'two', uri: { scheme: 'file', fsPath: '/projects/two' } },
    ];
    ui.showQuickPick.mockResolvedValueOnce({ label: 'two', description: '/projects/two' }).mockResolvedValueOnce([{ id: 'impact' }, { id: 'decisions' }]);
    ui.showInputBox.mockResolvedValueOnce('origin/trunk...HEAD').mockResolvedValueOnce('storage migrations');
    ui.workspace.openTextDocument.mockImplementation(async uri => ({ uri }));
    const { registered, run, provider, close } = register(cli);
    await run();
    expect(preview).toHaveBeenCalledWith({ range: 'origin/trunk...HEAD', decisionQuery: 'storage migrations', provenance: false, impact: true }, '/projects/two');
    expect(ui.showInputBox.mock.calls[0][0].value).toBe('origin/trunk...HEAD');
    const document = ui.showTextDocument.mock.calls[0][0];
    expect(document.uri.scheme).toBe('trace-review-preview');
    expect(provider.provideTextDocumentContent(document.uri)).toBe(`Trace review preview\nBase ${base}\nHead ${head}\n\n${prompt}`);
    close(document);
    expect(provider.provideTextDocumentContent(document.uri)).toBeUndefined();
    registered.dispose();
  });

  it('passes a separate decision validity time only when the user chooses it', async () => {
    const cli = new TraceCLI();
    vi.spyOn(cli, 'workspacePath').mockReturnValue('/projects/one');
    const exec = vi.spyOn(cli, 'exec').mockResolvedValue(response);
    ui.showQuickPick.mockResolvedValueOnce([{ id: 'datedDecisions' }]).mockResolvedValueOnce([{ id: 'datedDecisions' }]);
    const date = '2028-02-29T12:00:00+01:00';
    ui.showInputBox.mockResolvedValueOnce('base..topic').mockResolvedValueOnce('rollout retention').mockResolvedValueOnce(date)
      .mockResolvedValueOnce('base..topic').mockResolvedValueOnce('rollout retention').mockResolvedValueOnce(undefined);
    ui.workspace.openTextDocument.mockImplementation(async uri => ({ uri }));
    const { registered, run } = register(cli);
    await run();
    expect(exec).toHaveBeenCalledExactlyOnceWith([
      'review', '--json', '--structured', '--no-launch', '--rev=base..topic', '--decision-query=rollout retention', `--decision-valid-at=${date}`,
    ], '/projects/one', 20000);
    const validation = ui.showInputBox.mock.calls[2][0].validateInput;
    expect(validation(date)).toBeUndefined();
    expect(validation('2027-02-29T12:00:00Z')).toMatch(/RFC3339/);
    expect(decisionValidityError('1969-12-31T23:59:59Z')).toMatch(/1970/);
    await run();
    expect(exec).toHaveBeenCalledTimes(1);
    expect(ui.showErrorMessage).not.toHaveBeenCalled();
    registered.dispose();
  });

  it('honors trust and cancelled evidence selection before previewing', async () => {
    const cli = new TraceCLI();
    vi.spyOn(cli, 'workspacePath').mockReturnValue('/projects/one');
    const preview = vi.spyOn(cli, 'previewReview').mockResolvedValue({ base, head, prompt });
    const { registered, run } = register(cli);
    ui.workspace.isTrusted = false;
    await run();
    expect(ui.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('trusted workspace'));
    expect(ui.showInputBox).not.toHaveBeenCalled();
    ui.workspace.isTrusted = true;
    ui.showInputBox.mockResolvedValueOnce('origin/trunk...HEAD');
    ui.showQuickPick.mockResolvedValueOnce(undefined);
    await run();
    expect(preview).not.toHaveBeenCalled();
    expect(ui.workspace.openTextDocument).not.toHaveBeenCalled();
    registered.dispose();
  });

  it('uses local PR metadata and keeps evidence navigation aligned in the rendered preview', async () => {
    const cli = new TraceCLI();
    vi.spyOn(cli, 'workspacePath').mockReturnValue('/projects/one');
    const exec = vi.spyOn(cli, 'exec').mockResolvedValue(responseWithEvidence(evidence, responseWithPR));
    ui.showOpenDialog.mockResolvedValueOnce([{ scheme: 'file', fsPath: '/tmp/pull request.json' }]);
    ui.showQuickPick.mockResolvedValueOnce([{ id: 'impact' }]);
    ui.workspace.openTextDocument.mockImplementation(async uri => ({ uri }));
    const { registered, openGitHub, provider } = register(cli);
    await openGitHub();
    expect(ui.showInputBox).not.toHaveBeenCalled();
    expect(exec).toHaveBeenCalledWith(expect.arrayContaining(['--github-pr=/tmp/pull request.json', '--with-impact']), '/projects/one', 150000);
    const { uri } = ui.showTextDocument.mock.calls[0][0];
    expect(provider.provideTextDocumentContent(uri)).toContain(`GitHub pull request owner/repo#42\nBase tip ${baseTip}\nMerge base ${base}\nHead ${head}`);
    const rendered = renderReviewPreview(parseReviewPlan(responseWithEvidence(evidence, responseWithPR)));
    const patch = rendered.targets.find(target => target.label === 'Patch')!;
    expect(rendered.content.split('\n')[patch.line - 1]).toBe('+changed code');
    registered.dispose();
  });

  it('reveals an evidence section in the currently open preview', async () => {
    const cli = new TraceCLI();
    vi.spyOn(cli, 'workspacePath').mockReturnValue('/projects/one');
    vi.spyOn(cli, 'previewReview').mockResolvedValue(parseReviewPlan(responseWithEvidence(evidence)));
    ui.showInputBox.mockResolvedValueOnce('origin/trunk...HEAD');
    ui.showQuickPick.mockResolvedValueOnce([]);
    ui.workspace.openTextDocument.mockImplementation(async uri => ({ uri }));
    const { registered, run, jump, provider } = register(cli);
    await run();
    const document = ui.showTextDocument.mock.calls[0][0];
    const lines = provider.provideTextDocumentContent(document.uri)!.split('\n');
    document.lineCount = lines.length;
    const editor = { document, selection: undefined, revealRange: vi.fn() };
    ui.activeTextEditor = editor;
    ui.showQuickPick.mockImplementationOnce(async items => items.find((item: { label: string }) => item.label === 'Patch'));
    await jump();
    const line = lines.indexOf('+changed code');
    expect(line).toBeGreaterThan(0);
    expect(editor.selection).toMatchObject({ active: { line, character: 0 } });
    expect(editor.revealRange).toHaveBeenCalledWith(expect.objectContaining({ start: expect.objectContaining({ line }) }), 2);
    registered.dispose();
  });

  it('reopens selected files with their rules after an oversized patch', async () => {
    const cli = new TraceCLI();
    vi.spyOn(cli, 'workspacePath').mockReturnValue('/projects/one');
    const fileID = '3'.repeat(64);
    const catalog = {
      protocol: 1, revision: { base, head }, files: [
        { id: fileID, path: 'src/literal[1],part.ts', added: 3, removed: 1, binary: false },
        { id: '4'.repeat(64), path: 'large.ts', added: 5000, removed: 1, binary: false },
      ],
    };
    const preview = { ...responseWithCriteria, preview: { ...responseWithCriteria.preview, file_count: 1 },
      scope: { selected: 1, available: 2 } };
    const exec = vi.spyOn(cli, 'exec')
      .mockRejectedValueOnce(new Error('review diff exceeds 64 KiB'))
      .mockResolvedValueOnce(JSON.stringify(catalog))
      .mockResolvedValueOnce(JSON.stringify(preview));
    ui.showInputBox.mockResolvedValueOnce('origin/trunk...HEAD').mockResolvedValueOnce('docs/Team Rules.md');
    ui.showQuickPick.mockResolvedValueOnce([{ id: 'criteria' }]).mockImplementationOnce(async items => {
      expect(items).toContainEqual({ label: '"src/literal[1],part.ts"', description: '+3 −1', id: fileID });
      return [items[0]];
    });
    ui.workspace.openTextDocument.mockImplementation(async uri => ({ uri }));
    const { registered, run, provider } = register(cli);
    await run();
    expect(exec).toHaveBeenNthCalledWith(2, ['review', '--json', '--list-files', '--rev=origin/trunk...HEAD'], '/projects/one', 20000);
    expect(exec).toHaveBeenNthCalledWith(3, ['review', '--json', '--structured', '--no-launch', '--rev=origin/trunk...HEAD',
      `--file-id=${fileID}`, '--rules=docs/Team Rules.md'], '/projects/one', 20000);
    const text = provider.provideTextDocumentContent(ui.showTextDocument.mock.calls[0][0].uri);
    expect(text).toContain('Review covers 1 of 2 reviewable changed files');
    expect(text).toContain(`Review criteria "docs/Team Rules.md" at ${base}`);
    expect(() => parseReviewCatalog(JSON.stringify({ ...catalog, files: [catalog.files[0], catalog.files[0]] }))).toThrow('invalid changed-file list');
    registered.dispose();
  });

  it('rejects a PR that moves while selecting files from a URL', async () => {
    const cli = new TraceCLI();
    vi.spyOn(cli, 'workspacePath').mockReturnValue('/projects/one');
    const fileID = '3'.repeat(64);
    const pr = JSON.parse(responseWithPR);
    const catalog = {
      protocol: 1, revision: pr.revision,
      files: [{ id: fileID, path: 'changed.ts', added: 3, removed: 1, binary: false }],
    };
    const moved = { ...pr, revision: { ...pr.revision, head: 'd'.repeat(40) }, scope: { selected: 1, available: 1 } };
    const exec = vi.spyOn(cli, 'exec')
      .mockRejectedValueOnce(new Error('review diff exceeds 64 KiB'))
      .mockResolvedValueOnce(JSON.stringify(catalog))
      .mockResolvedValueOnce(JSON.stringify(moved));
    ui.showInputBox.mockResolvedValueOnce('https://github.com/owner/repo/pull/42');
    ui.showQuickPick.mockResolvedValueOnce([]).mockImplementationOnce(async items => [items[0]]);
    const { registered, openGitHubURL } = register(cli);
    await openGitHubURL();
    expect(exec).toHaveBeenNthCalledWith(3, [
      'review', '--json', '--structured', '--no-launch', '--github-pr-url=https://github.com/owner/repo/pull/42', `--file-id=${fileID}`,
    ], '/projects/one', 20000);
    expect(ui.showTextDocument).not.toHaveBeenCalled();
    expect(ui.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('pull request or selected scope changed'));
    registered.dispose();
  });

  it('offers sections when one selected file exceeds the patch limit', async () => {
    const cli = new TraceCLI();
    vi.spyOn(cli, 'workspacePath').mockReturnValue('/projects/one');
    const fileID = '5'.repeat(64);
    const sectionID = '6'.repeat(64);
    const file = { id: fileID, path: 'large.ts', added: 512, removed: 0, binary: false };
    const range = { number: 1, total: 2, old_start: 0, old_count: 0, new_start: 1, new_count: 256 };
    const large = new Error('review diff exceeds 64 KiB');
    const files = { protocol: 1, revision: { base, head }, files: [file] };
    const sections = { protocol: 1, revision: { base, head }, path: file.path, file_id: fileID,
      sections: [{ id: sectionID, patch_bytes: 38000, ...range },
        { id: '7'.repeat(64), patch_bytes: 38000, ...range, number: 2, new_start: 257 }] };
    const plan = { ...JSON.parse(response), scope: { selected: 1, available: 1 }, section: range };
    const exec = vi.spyOn(cli, 'exec').mockRejectedValueOnce(large).mockResolvedValueOnce(JSON.stringify(files))
      .mockRejectedValueOnce(large).mockResolvedValueOnce(JSON.stringify(sections)).mockResolvedValueOnce(JSON.stringify(plan));
    ui.showInputBox.mockResolvedValueOnce('origin/trunk...HEAD');
    ui.showQuickPick.mockResolvedValueOnce([]).mockImplementationOnce(async items => [items[0]])
      .mockImplementationOnce(async items => items[0]);
    ui.workspace.openTextDocument.mockImplementation(async uri => ({ uri }));
    const { registered, run, provider } = register(cli);
    await run();
    expect(exec).toHaveBeenNthCalledWith(4, ['review', '--json', '--list-sections', '--rev=origin/trunk...HEAD',
      `--file-id=${fileID}`], '/projects/one', 20000);
    expect(exec).toHaveBeenNthCalledWith(5, ['review', '--json', '--structured', '--no-launch', '--rev=origin/trunk...HEAD',
      `--file-id=${fileID}`, `--section-id=${sectionID}`], '/projects/one', 20000);
    const text = provider.provideTextDocumentContent(ui.showTextDocument.mock.calls[0][0].uri);
    expect(text).toContain('File section 1 of 2\nBase start of file · Head lines 1–256');
    registered.dispose();
  });

  it('uses the saved review as the previous head and displays the separate PR merge base', async () => {
    const cli = new TraceCLI();
    vi.spyOn(cli, 'workspacePath').mockReturnValue('/projects/one');
    const report = JSON.parse(responseWithPR);
    const originalBase = 'f'.repeat(40);
    report.revision.follow_up = { pull_request_base: originalBase };
    const exec = vi.spyOn(cli, 'exec').mockResolvedValueOnce(JSON.stringify(report));
    const selectInputs = () => {
      ui.showQuickPick.mockImplementationOnce(async items => items[1]).mockResolvedValueOnce([]);
      ui.showOpenDialog.mockResolvedValueOnce([{ scheme: 'file', fsPath: '/tmp/pull.json' }])
        .mockResolvedValueOnce([{ scheme: 'file', fsPath: '/tmp/earlier review.json' }]);
    };
    selectInputs();
    ui.workspace.openTextDocument.mockImplementation(async uri => ({ uri }));
    const { registered, followUp, provider } = register(cli);
    await followUp();
    expect(exec).toHaveBeenCalledWith(['review', '--json', '--structured', '--no-launch', '--github-pr=/tmp/pull.json',
      '--since-review=/tmp/earlier review.json'], '/projects/one', 20000);
    expect(provider.provideTextDocumentContent(ui.showTextDocument.mock.calls[0][0].uri))
      .toContain(`Merge base ${originalBase}\nPreviously reviewed head ${base}\nHead ${head}`);
    exec.mockResolvedValueOnce(JSON.stringify({ ...report, status: 'unchanged', results: [] }));
    selectInputs();
    await followUp();
    expect(ui.showInformationMessage).toHaveBeenCalledWith('No reviewable changes since the saved review.');
    expect(ui.showTextDocument).toHaveBeenCalledTimes(1);
    registered.dispose();
  });

  it('previews a follow-up from the current PR URL and one saved Trace report', async () => {
    const cli = new TraceCLI();
    vi.spyOn(cli, 'workspacePath').mockReturnValue('/projects/one');
    const report = JSON.parse(responseWithPR);
    const originalBase = 'f'.repeat(40);
    report.revision.follow_up = { pull_request_base: originalBase };
    const exec = vi.spyOn(cli, 'exec').mockResolvedValueOnce(JSON.stringify(report));
    ui.showQuickPick.mockImplementationOnce(async items => items[0]).mockResolvedValueOnce([]);
    ui.showInputBox.mockResolvedValueOnce('https://github.com/owner/repo/pull/42/commits#example');
    ui.showOpenDialog.mockResolvedValueOnce([{ scheme: 'file', fsPath: '/tmp/earlier review.json' }]);
    ui.workspace.openTextDocument.mockImplementation(async uri => ({ uri }));
    const { registered, followUp, provider } = register(cli);
    await followUp();
    expect(ui.showOpenDialog).toHaveBeenCalledTimes(1);
    expect(exec).toHaveBeenCalledExactlyOnceWith(['review', '--json', '--structured', '--no-launch',
      '--github-pr-url=https://github.com/owner/repo/pull/42', '--since-review=/tmp/earlier review.json'], '/projects/one', 20000);
    expect(provider.provideTextDocumentContent(ui.showTextDocument.mock.calls[0][0].uri))
      .toContain(`Merge base ${originalBase}\nPreviously reviewed head ${base}\nHead ${head}`);
    registered.dispose();
  });
});
