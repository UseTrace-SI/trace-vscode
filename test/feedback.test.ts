import { beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyFailure, TraceCliError } from '../src/errors';

const ui = vi.hoisted(() => ({
  error: vi.fn(), warning: vi.fn(), openExternal: vi.fn(), executeCommand: vi.fn(),
}));
vi.mock('vscode', () => ({
  window: { showErrorMessage: ui.error, showWarningMessage: ui.warning },
  env: { openExternal: ui.openExternal },
  commands: { executeCommand: ui.executeCommand },
  Uri: { parse: (value: string) => ({ value }) },
}));

const { errorActions, notifyBackgroundFailure, resetNotifications, showTraceError } = await import('../src/feedback');

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('classifyFailure', () => {
  // These are the exact stderr lines printed by trace 1.0.0, 1.1.0-solo.4 and the development CLI.
  it('maps the CLI messages to next steps', () => {
    expect(classifyFailure('trace is not initialized: stat /r/.trace/trace.db: no such file or directory\n')).toBe('not-initialized');
    expect(classifyFailure('unknown command "blame" for "trace"\n')).toBe('unsupported');
    expect(classifyFailure('unknown flag: --with-imported\n')).toBe('unsupported');
    expect(classifyFailure('Error: unknown shorthand flag: \'x\' in -x\n')).toBe('unsupported');
    expect(classifyFailure('HTTP 502: {"error":"pr_review_publication_unconfirmed"}\n')).toBe('failed');
    expect(classifyFailure('the file mentions unknown command in a sentence')).toBe('failed');
  });
});

describe('showTraceError', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    resetNotifications();
  });

  it('keeps plain errors as a single message without buttons', () => {
    showTraceError(new Error('rewind preview is stale\n'));
    expect(ui.error).toHaveBeenCalledWith('Trace: rewind preview is stale');
  });

  it('offers installation and setup for a missing CLI', async () => {
    ui.error.mockResolvedValue('Install Trace');
    showTraceError(new TraceCliError('The trace CLI was not found.', 'not-found'));
    expect(ui.error).toHaveBeenCalledWith('Trace: The trace CLI was not found.', 'Install Trace', 'Set CLI Path', 'Show Log');
    await settle();
    expect(ui.openExternal).toHaveBeenCalledWith({ value: 'https://usetrace.si/docs#install' });
  });

  it('offers trace init for an uninitialized repository', async () => {
    ui.error.mockResolvedValue('Run trace init');
    showTraceError(new TraceCliError('trace is not initialized', 'not-initialized'), 'Trace review preview');
    expect(ui.error).toHaveBeenCalledWith('Trace review preview: trace is not initialized', 'Run trace init', 'Show Log');
    await settle();
    expect(ui.executeCommand).toHaveBeenCalledWith('trace.init');
  });

  it('offers update instructions for an unsupported command and the log for other failures', async () => {
    expect(errorActions(new TraceCliError('x', 'unsupported'))).toEqual(['How to Update', 'Show Log']);
    expect(errorActions(new TraceCliError('x', 'failed'))).toEqual(['Show Log']);
    expect(errorActions(new TraceCliError('x', 'timeout'))).toEqual(['Show Log']);
    expect(errorActions(new TraceCliError('x', 'untrusted'))).toEqual([]);
    ui.error.mockResolvedValue('Show Log');
    showTraceError(new TraceCliError('boom', 'failed'));
    await settle();
    expect(ui.executeCommand).toHaveBeenCalledWith('trace.showOutput');
  });

  it('notifies background failures once per missing feature', () => {
    const blame = new TraceCliError('needs blame', 'unsupported', 'trace blame');
    notifyBackgroundFailure(blame);
    notifyBackgroundFailure(blame);
    notifyBackgroundFailure(new TraceCliError('needs why flag', 'unsupported', 'trace why --with-imported'));
    notifyBackgroundFailure(new TraceCliError('not initialized', 'not-initialized'));
    notifyBackgroundFailure(new Error('parse error'));
    expect(ui.warning).toHaveBeenCalledTimes(2);
    expect(ui.warning).toHaveBeenCalledWith('Trace: needs blame', 'How to Update', 'Show Log');
  });
});
