import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TraceCLI } from '../src/cli';
import { parsePublicationReport } from '../src/review';
import { registerReviewPublication } from '../src/reviewPublication';

const mock = vi.hoisted(() => ({
  workspace: { isTrusted: true },
  window: { activeTextEditor: undefined as any },
  openDialog: vi.fn(), input: vi.fn(), pick: vi.fn(), show: vi.fn(), confirm: vi.fn(), info: vi.fn(), error: vi.fn(), openURL: vi.fn(),
  register: vi.fn((_name: string, _callback: () => Promise<void>) => ({ dispose() {} })),
  provider: vi.fn((_scheme: string, _provider: { provideTextDocumentContent: Function }) => ({ dispose() {} })),
  close: vi.fn((_cb: Function) => ({ dispose() {} })),
}));
vi.mock('vscode', () => ({
  Uri: { from: ({ scheme, path, query }: any) => ({ scheme, toString: () => `${scheme}:${path}?${query}` }), parse: (text: string) => text },
  workspace: Object.assign(mock.workspace, {
    registerTextDocumentContentProvider: mock.provider, onDidCloseTextDocument: mock.close, openTextDocument: async (uri: unknown) => ({ uri }),
  }),
  window: Object.assign(mock.window, {
    showOpenDialog: mock.openDialog, showInputBox: mock.input, showQuickPick: mock.pick, showTextDocument: mock.show,
    showWarningMessage: mock.confirm, showInformationMessage: mock.info, showErrorMessage: mock.error,
    withProgress: async (_options: unknown, task: () => Promise<unknown>) => task(),
  }),
  commands: { registerCommand: mock.register }, env: { openExternal: mock.openURL },
  ProgressLocation: { Notification: 15 },
  Disposable: { from: (...items: { dispose(): void }[]) => ({ dispose: () => items.forEach(item => item.dispose()) }) },
}));

const revision = { base: 'a'.repeat(40), head: 'b'.repeat(40), pull_request: { repository: 'org/repo', number: 42, base_tip: 'c'.repeat(40) } };
const endpoint = 'https://staging.trace.example/worker';
const currentFindings = [
  { title: 'Review observation without a line' },
  { file: 'file.ts', start_line: 12, end_line: 13, severity: 'high', title: 'Selected finding' },
  { file: 'file.ts', start_line: 7, severity: 'low', title: 'Selected but withheld' },
  { file: 'file.ts', start_line: 14, severity: 'medium', title: 'LOCAL_ONLY_FINDING' },
];
const report = { protocol: 1, revision, results: [{ status: 'completed', prompt: 'LOCAL_ONLY_PROMPT' }], findings: currentFindings };
const prepared = { repo: 'org/repo', pull_number: 42, selected_findings: [2, 3],
  report: { protocol: 1, revision, findings: currentFindings.slice(1, 3) } };
const preview = { revision, event: 'COMMENT', commit_id: revision.head, body: 'Preview summary', preview_digest: 'd'.repeat(64),
  selected_findings: [2, 3], comment_finding_numbers: [2],
  comments: [{ path: 'file.ts', line: 13, side: 'RIGHT', start_line: 12, start_side: 'RIGHT', body: 'Exact comment body' }],
  withheld: [{ index: 1, reason: 'outside_added_lines' }] };
const url = 'https://github.com/org/repo/pull/42#pullrequestreview-83';
const receipt = { review_id: 83, url, reused: false, revision, inline_comments: 1, withheld: 1 };
let temp: string;

beforeEach(async () => {
  vi.resetAllMocks();
  mock.workspace.isTrusted = true;
  mock.window.activeTextEditor = undefined;
  temp = await mkdtemp(join(tmpdir(), 'trace-review-ui-test-'));
});
afterEach(async () => { await rm(temp, { recursive: true, force: true }); });

async function setup() {
  const file = join(temp, 'report.json');
  await writeFile(file, JSON.stringify(report));
  const cli = new TraceCLI();
  vi.spyOn(cli, 'chooseWorkspacePath').mockResolvedValue('/workspace');
  mock.openDialog.mockResolvedValue([{ scheme: 'file', fsPath: file }]);
  mock.input.mockResolvedValue(endpoint);
  mock.pick.mockImplementation(async (items: { number: number }[]) => {
    expect(items.map(item => item.number)).toEqual([2, 3, 4]);
    await writeFile(file, JSON.stringify({ ...report, findings: [] }));
    return [items[1], items[0]];
  });
  mock.show.mockImplementation(async (document: unknown) => { mock.window.activeTextEditor = { document }; });
  let snapshotPath: string;
  const run = vi.spyOn(cli, 'exec').mockImplementation(async (args, directory, timeout, input) => {
    expect(directory).toBe('/workspace');
    if (args[0] === 'review') {
      expect(args.slice(0, -1)).toEqual(['review', 'github-request', '--finding=2,3', '--']);
      snapshotPath = args.at(-1)!;
      expect(JSON.parse(await readFile(snapshotPath, 'utf8'))).toEqual(report);
      return JSON.stringify(prepared);
    }
    expect(args).toEqual(['api', '/api/github-app/pr-review', '--method=POST', `--endpoint=${endpoint}`, '--remote=org/repo', '--input=-']);
    expect(timeout).toBe(20000);
    await expect(readFile(snapshotPath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(input).not.toMatch(/LOCAL_ONLY/);
    return JSON.stringify(JSON.parse(input!).preview_digest ? receipt : preview);
  });
  const registration = registerReviewPublication(cli);
  const start = mock.register.mock.calls.find(([id]) => id === 'trace.reviewPublicationPreview')![1];
  const publish = mock.register.mock.calls.find(([id]) => id === 'trace.reviewPublicationConfirm')![1];
  const requests = () => run.mock.calls.filter(([args]) => args[0] === 'api').map(call => JSON.parse(call[3]!));
  return { start, publish, requests, registration, run };
}

it('previews only the chosen snapshot findings, confirms once, and opens the verified receipt', async () => {
  const { start, publish, requests, registration } = await setup();
  await start();
  expect(mock.error).not.toHaveBeenCalled();
  expect(requests()).toEqual([prepared]);
  expect(mock.confirm).not.toHaveBeenCalled();
  const uri = mock.window.activeTextEditor.document.uri;
  const content = mock.provider.mock.calls[0][1].provideTextDocumentContent(uri);
  expect(content).toContain('Finding 2 · "file.ts":12–13\n    Exact comment body');
  expect(content).toContain('Finding 3 · Outside verified added lines');
  expect(content).toContain(revision.head);
  expect(mock.show).toHaveBeenCalledWith(expect.anything(), { preview: false });
  await publish();
  expect(requests()).toHaveLength(1);

  mock.confirm.mockResolvedValue('Publish review');
  mock.info.mockResolvedValue('Open on GitHub');
  await publish();
  expect(requests()).toEqual([prepared, { ...prepared, preview_digest: preview.preview_digest }]);
  expect(mock.confirm).toHaveBeenLastCalledWith(expect.stringContaining('org/repo#42'), expect.objectContaining({ modal: true }), 'Publish review');
  expect(mock.openURL).toHaveBeenCalledWith(url);
  await publish();
  expect(requests()).toHaveLength(2);
  registration.dispose();
});

it('keeps original report numbers and Git paths that need no checkout path conversion', () => {
  const findings = [currentFindings[0], { ...currentFindings[1], file: 'pkg/types:generated.ts' },
    { ...currentFindings[1], file: 'pkg/a\u202eb.ts' }];
  const parsed = parsePublicationReport(JSON.stringify({ ...report, findings }));
  expect(parsed.findings.map(({ number, file }) => ({ number, file }))).toEqual([{ number: 2, file: 'pkg/types:generated.ts' }]);
});

it('ignores a closed preview or lost workspace trust during confirmation', async () => {
  const { start, publish, requests } = await setup();
  await start();
  mock.confirm.mockImplementationOnce(async () => {
    mock.workspace.isTrusted = false;
    return 'Publish review';
  });
  await publish();
  expect(requests()).toHaveLength(1);
  mock.workspace.isTrusted = true;
  mock.confirm.mockImplementationOnce(async () => {
    mock.close.mock.calls[0][0](mock.window.activeTextEditor.document);
    return 'Publish review';
  });
  await publish();
  expect(requests()).toHaveLength(1);
});

it('rejects a preview for another line and never opens an approval tab for it', async () => {
  const { start, publish, run } = await setup();
  const original = run.getMockImplementation()!;
  run.mockImplementation((...args) => args[0][0] === 'review' ? original(...args) : Promise.resolve(JSON.stringify({ ...preview,
    comments: [{ ...preview.comments[0], line: 20 }] })));
  await start();
  expect(mock.error).toHaveBeenCalledWith(expect.stringContaining('valid preview'));
  expect(mock.show).not.toHaveBeenCalled();
  await publish();
  expect(mock.confirm).not.toHaveBeenCalled();
});

it('opens a preview with withheld findings and skips publication when every finding is withheld', async () => {
  const { start, publish, requests, run } = await setup();
  const original = run.getMockImplementation()!;
  run.mockImplementation((...args) => args[0][0] === 'review' ? original(...args) : Promise.resolve(JSON.stringify({ ...preview,
    comments: [], comment_finding_numbers: [], withheld: [{ index: 0, reason: 'patch_unavailable' }, ...preview.withheld] })));
  await start();
  await publish();
  expect(requests()).toHaveLength(1);
  expect(mock.confirm).not.toHaveBeenCalled();
  expect(mock.info).toHaveBeenCalledWith('This preview has no comments that can be published.');
});

it('keeps the same approval available when the first publication result is uncertain', async () => {
  const { start, publish, requests, run } = await setup();
  await start();
  mock.confirm.mockResolvedValue('Publish review');
  run.mockRejectedValueOnce(new Error('HTTP 502: pr_review_publication_unconfirmed'));
  await publish();
  await publish();
  expect(requests().slice(1)).toEqual(Array(2).fill({ ...prepared, preview_digest: preview.preview_digest }));
  expect(mock.error).toHaveBeenCalledWith(expect.stringContaining('pr_review_publication_unconfirmed'));
  expect(mock.info).toHaveBeenCalledWith('GitHub review published.', 'Open on GitHub');
});
