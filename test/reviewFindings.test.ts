import { expect, it, vi } from 'vitest';
import { TraceCLI } from '../src/cli';
import { registerReviewFindingActions } from '../src/reviewFindings';

const mock = vi.hoisted(() => ({
  workspace: { isTrusted: true },
  registerCommand: vi.fn((_name: string, _callback: Function) => ({ dispose() {} })),
  registerProvider: vi.fn((_selector: unknown, _provider: { provideCodeActions: Function }) => ({ dispose() {} })),
  info: vi.fn(),
  error: vi.fn(),
}));
vi.mock('vscode', () => ({
  workspace: mock.workspace,
  commands: { registerCommand: mock.registerCommand },
  languages: { registerCodeActionsProvider: mock.registerProvider },
  window: { showInformationMessage: mock.info, showErrorMessage: mock.error },
  Disposable: { from: (...subscriptions: { dispose(): void }[]) => ({ dispose: () => subscriptions.forEach(d => d.dispose()) }) },
  CodeActionKind: { QuickFix: 'quickfix' },
  CodeAction: class { constructor(readonly title: string, readonly kind: string) {} },
}));

it('opens the scoped checkpoint from the imported revision and ignores untrusted or stale actions', async () => {
  const cli = new TraceCLI();
  const head = 'b'.repeat(40);
  const exec = vi.spyOn(cli, 'exec').mockResolvedValue(JSON.stringify([{ revision: head, step: 14, confidence: 'exact' }]));
  const open = vi.fn(async (_repo: string, _step: number) => {});
  const actions = registerReviewFindingActions(cli, open);
  const provide = mock.registerProvider.mock.calls[0][1].provideCodeActions;
  const invoke = mock.registerCommand.mock.calls[0][1];
  const uri = { toString: () => 'file:///workspace/project/file.go' };
  const doc = { uri };
  const diagnostic = { source: 'trace-review', message: 'Review finding', range: { start: { line: 10 }, end: { line: 11 } } };

  expect(provide(doc, undefined, { diagnostics: [diagnostic] })).toEqual([]);
  actions.attach(diagnostic as any, uri as any, '/workspace/project', head, 'file.go', 11);
  const [action] = provide(doc, undefined, { diagnostics: [{ ...diagnostic }] });
  expect(provide({ uri: { toString: () => 'file:///other/file.go' } }, undefined, { diagnostics: [diagnostic] })).toEqual([]);
  mock.workspace.isTrusted = false;
  await invoke(...action.command.arguments);
  expect(exec).not.toHaveBeenCalled();
  mock.workspace.isTrusted = true;
  await invoke(...action.command.arguments);
  expect(exec).toHaveBeenCalledWith(['why', '--json', '--rev=' + head, '--', 'file.go:11'], '/workspace/project');
  expect(open).toHaveBeenCalledWith('/workspace/project', 14);

  for (const confidence of ['inferred', 'uncertain']) {
    exec.mockResolvedValueOnce(JSON.stringify([{ revision: head, step: 14, confidence }]));
    await invoke(...action.command.arguments);
  }
  expect(mock.info).toHaveBeenCalledTimes(2);
  exec.mockResolvedValueOnce(JSON.stringify([{ revision: 'a'.repeat(40), step: 14, confidence: 'exact' }]));
  await invoke(...action.command.arguments);
  expect(mock.error).toHaveBeenCalledWith(expect.stringContaining('different revision'));
  expect(open).toHaveBeenCalledTimes(1);
  actions.clear();
  actions.attach(diagnostic as any, uri as any, '/workspace/project', head, 'file.go', 11);
  await invoke(...action.command.arguments);
  expect(exec).toHaveBeenCalledTimes(4);

  const [currentAction] = provide(doc, undefined, { diagnostics: [diagnostic] });
  let completeLookup!: (output: string) => void;
  exec.mockReturnValueOnce(new Promise<string>(resolve => { completeLookup = resolve; }));
  const pending = invoke(...currentAction.command.arguments);
  actions.clear();
  completeLookup(JSON.stringify([{ revision: head, step: 15, confidence: 'exact' }]));
  await pending;
  expect(open).toHaveBeenCalledTimes(1);
  actions.dispose();
});
