import { realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import * as vscode from 'vscode';
import type { TraceCLI } from './cli';

type RewindCLI = Pick<TraceCLI, 'chooseWorkspacePath' | 'exec'>;
type RewindResult = {
  repo: string;
  step: number;
  safety_step: number;
  interrupted: boolean;
  plan_id: string;
  changed: string[];
};

function parseUndoResult(output: string, dryRun: boolean): RewindResult {
  const result = JSON.parse(output);
  if (result?.undo !== true || result.dry_run !== dryRun || typeof result.interrupted !== 'boolean' ||
      typeof result.repo !== 'string' || !isAbsolute(result.repo) || /[\x00-\x1f\x7f]/.test(result.repo) ||
      !Number.isSafeInteger(result.step) || result.step < 1 || !Number.isSafeInteger(result.safety_step) ||
      (dryRun ? result.safety_step !== 0 : result.safety_step < 1) ||
      typeof result.plan_id !== 'string' || !/^[a-f0-9]{64}$/.test(result.plan_id)) {
    throw new Error('Unexpected rewind response from the Trace CLI.');
  }
  const changed = result.changed === null ? [] : result.changed;
  if (!Array.isArray(changed) || changed.some(file => typeof file !== 'string' || /[\\\x00-\x1f\x7f]/.test(file) ||
      file.split('/').some(part => !part || part === '.' || part === '..') || /^[a-z]:/i.test(file)) ||
      new Set(changed).size !== changed.length) {
    throw new Error('Unexpected affected paths from the Trace CLI.');
  }
  return { ...result, changed };
}

function within(root: string, file: string): boolean {
  const subpath = relative(root, file);
  return !isAbsolute(subpath) && subpath !== '..' && !subpath.startsWith(`..${sep}`);
}

function canonical(path: string): string {
  try { return realpathSync.native(path); } catch { return resolve(path); }
}

function requireSavedFiles(repo: string, files: string[]): void {
  const dirty = vscode.workspace.textDocuments.filter(document => document.uri.scheme === 'file' && document.isDirty);
  if (dirty.length === 0) return;
  const affected = files.map(file => canonical(join(repo, file)));
  for (const document of dirty) {
    const file = canonical(document.uri.fsPath);
    if (affected.some(path => within(path, file) || within(file, path))) {
      throw new Error(`Save or discard the unsaved changes in ${vscode.workspace.asRelativePath(document.uri)} before undoing the rewind.`);
    }
  }
}

export async function undoRewind(cli: RewindCLI, log: vscode.OutputChannel): Promise<void> {
  try {
    if (!vscode.workspace.isTrusted) throw new Error('Trace requires a trusted workspace.');
    const picked = await cli.chooseWorkspacePath('Select the repository with the rewind');
    if (!picked) return;
    const directory = canonical(picked);
    const preview = parseUndoResult(await cli.exec(['rewind', '--undo', '--json', '--dry-run'], directory, 120000), true);
    const repo = canonical(preview.repo);
    if (!within(repo, directory)) throw new Error('The rewind preview belongs to a different repository.');
    if (preview.changed.length === 0) {
      await vscode.window.showInformationMessage(`Trace rewind at safety step ${preview.step} has no files to undo.`);
      return;
    }

    requireSavedFiles(repo, preview.changed);
    log.clear();
    log.appendLine(`Repository ${repo}`);
    log.appendLine(`Undo ${preview.interrupted ? 'interrupted ' : ''}rewind at safety step ${preview.step}`);
    for (const file of preview.changed) log.appendLine(`  ${JSON.stringify(file)}`);
    log.show(true);
    const apply = 'Undo Rewind';
    const confirmed = await vscode.window.showWarningMessage(
      `Undo the ${preview.interrupted ? 'interrupted ' : ''}Trace rewind at safety step ${preview.step}?`,
      { modal: true, detail: `${repo}\n${preview.changed.length} file(s) will change. See the Trace Rewind output for the full list.` }, apply);
    if (confirmed !== apply) return;

    requireSavedFiles(repo, preview.changed);
    const result = parseUndoResult(await cli.exec(
      ['rewind', '--undo', '--json', String(preview.step), `--expect-plan=${preview.plan_id}`], directory, 120000), false);
    if (result.plan_id !== preview.plan_id || result.step !== preview.step || canonical(result.repo) !== repo ||
        result.changed.length !== preview.changed.length || result.changed.some((file, i) => file !== preview.changed[i])) {
      throw new Error('The Trace CLI returned an unexpected undo result. Check the working tree before trying again.');
    }
    log.appendLine(`Saved safety step ${result.safety_step}`);
    await vscode.window.showInformationMessage(`Trace undid the rewind. New safety step ${result.safety_step}.`);
  } catch (err: unknown) {
    await vscode.window.showErrorMessage(`Trace: ${err instanceof Error ? err.message : String(err)}`);
  }
}
