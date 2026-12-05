import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as vscode from 'vscode';
import { undoRewind } from '../src/rewindUndo';

const mock = vi.hoisted(() => ({
  workspace: { isTrusted: true, textDocuments: [] as any[], asRelativePath: (uri: any) => uri.fsPath },
  confirm: vi.fn(), info: vi.fn(), error: vi.fn(),
}));
vi.mock('vscode', () => ({
  workspace: mock.workspace,
  window: { showWarningMessage: mock.confirm, showInformationMessage: mock.info, showErrorMessage: mock.error },
}));

let root: string;
let directory: string;
const plan = 'e'.repeat(64);
beforeEach(async () => {
  vi.resetAllMocks();
  mock.workspace.isTrusted = true;
  mock.workspace.textDocuments = [];
  root = realpathSync(await mkdtemp(join(tmpdir(), 'trace-undo-review-')));
  directory = join(root, 'src');
  await mkdir(directory);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function setup(overrides = {}) {
  const preview = { undo: true, dry_run: true, interrupted: true, repo: root, step: 12, safety_step: 0,
    changed: ['src/first.ts', 'src/second.ts'], plan_id: plan, ...overrides };
  const cli = { chooseWorkspacePath: vi.fn().mockResolvedValue(directory), exec: vi.fn()
    .mockResolvedValueOnce(JSON.stringify(preview))
    .mockResolvedValueOnce(JSON.stringify({ ...preview, safety_step: 13, dry_run: false })) };
  const log = { clear: vi.fn(), appendLine: vi.fn(), show: vi.fn() };
  return { cli, log, run: () => undoRewind(cli, log as unknown as vscode.OutputChannel) };
}

it('shows all affected paths and applies the exact approved undo in the same repository', async () => {
  const { cli, log, run } = setup();
  mock.confirm.mockResolvedValue('Undo Rewind');
  mock.workspace.textDocuments = [{ uri: { scheme: 'file', fsPath: join(root, 'src', 'unrelated.ts') }, isDirty: true }];
  await run();
  expect(log.appendLine).toHaveBeenCalledWith('  "src/first.ts"');
  expect(log.appendLine).toHaveBeenCalledWith('  "src/second.ts"');
  expect(mock.confirm).toHaveBeenCalledWith(expect.stringContaining('interrupted Trace rewind'), expect.objectContaining({ modal: true }), 'Undo Rewind');
  expect(cli.exec.mock.calls).toEqual([
    [['rewind', '--undo', '--json', '--dry-run'], directory, 120000],
    [['rewind', '--undo', '--json', '12', `--expect-plan=${plan}`], directory, 120000],
  ]);
  expect(mock.info).toHaveBeenCalledWith(expect.stringContaining('safety step 13'));
});

it('cancels without writing and rejects a preview from another repository', async () => {
  const cancelled = setup();
  await cancelled.run();
  expect(cancelled.cli.exec).toHaveBeenCalledTimes(1);
  const foreign = setup({ repo: join(root, 'other') });
  await foreign.run();
  expect(foreign.cli.exec).toHaveBeenCalledTimes(1);
  expect(mock.error).toHaveBeenCalledWith(expect.stringContaining('different repository'));
});

it('checks for an unsaved affected editor after confirmation and preserves its buffer', async () => {
  const { cli, run } = setup();
  mock.confirm.mockImplementation(async () => {
    mock.workspace.textDocuments = [{ uri: { scheme: 'file', fsPath: join(root, 'src', 'first.ts') }, isDirty: true }];
    return 'Undo Rewind';
  });
  await run();
  expect(cli.exec).toHaveBeenCalledTimes(1);
  expect(mock.error).toHaveBeenCalledWith(expect.stringContaining('unsaved changes'));
});

it('reports a stale plan from the CLI without retrying the write', async () => {
  const { cli, run } = setup();
  mock.confirm.mockResolvedValue('Undo Rewind');
  cli.exec.mockReset().mockResolvedValueOnce(JSON.stringify({ undo: true, dry_run: true, interrupted: false, repo: root,
    step: 12, safety_step: 0, changed: ['src/first.ts'], plan_id: plan }))
    .mockRejectedValueOnce(new Error('rewind preview is stale'));
  await run();
  expect(cli.exec).toHaveBeenCalledTimes(2);
  expect(mock.error).toHaveBeenCalledWith('Trace: rewind preview is stale');
  expect(mock.info).not.toHaveBeenCalled();
});
