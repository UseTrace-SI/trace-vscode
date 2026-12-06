import * as vscode from 'vscode';
import { TraceCliError } from './errors';

export const installDocs = 'https://usetrace.si/docs#install';

const actions = {
  install: 'Install Trace',
  update: 'How to Update',
  setPath: 'Set CLI Path',
  init: 'Run trace init',
  log: 'Show Log',
} as const;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message.trim() : String(error);
}

async function runAction(choice: string | undefined): Promise<void> {
  if (choice === actions.install || choice === actions.update) await vscode.env.openExternal(vscode.Uri.parse(installDocs));
  else if (choice === actions.setPath) await vscode.commands.executeCommand('trace.setupCli');
  else if (choice === actions.init) await vscode.commands.executeCommand('trace.init');
  else if (choice === actions.log) await vscode.commands.executeCommand('trace.showOutput');
}

/** Buttons that lead to the next step for a classified CLI failure. Unclassified errors get none. */
export function errorActions(error: unknown): string[] {
  if (!(error instanceof TraceCliError)) return [];
  switch (error.kind) {
    case 'not-found': return [actions.install, actions.setPath, actions.log];
    case 'not-initialized': return [actions.init, actions.log];
    case 'unsupported': return [actions.update, actions.log];
    case 'timeout':
    case 'failed': return [actions.log];
    default: return [];
  }
}

/** Shows `${prefix}: ${message}` and offers the matching next step. */
export function showTraceError(error: unknown, prefix = 'Trace'): void {
  const message = `${prefix}: ${errorText(error)}`;
  const buttons = errorActions(error);
  const shown = buttons.length ? vscode.window.showErrorMessage(message, ...buttons) : vscode.window.showErrorMessage(message);
  void Promise.resolve(shown).then(runAction, () => undefined);
}

const notified = new Set<string>();

/**
 * Background work (decorations, status) fails quietly, but a missing or outdated CLI is shown
 * once per session so that the user knows why nothing appears.
 */
export function notifyBackgroundFailure(error: unknown): void {
  if (!(error instanceof TraceCliError) || (error.kind !== 'not-found' && error.kind !== 'unsupported')) return;
  const key = `${error.kind}:${error.kind === 'unsupported' ? error.detail : ''}`;
  if (notified.has(key)) return;
  notified.add(key);
  const buttons = errorActions(error);
  void Promise.resolve(vscode.window.showWarningMessage(`Trace: ${error.message}`, ...buttons)).then(runAction, () => undefined);
}

export function resetNotifications(): void {
  notified.clear();
}
