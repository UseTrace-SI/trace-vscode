import * as vscode from 'vscode';
import type { TraceCLI } from './cli';

const openTurn = 'trace.openReviewFindingTurn';

interface ReviewAnchor {
  repo: string;
  head: string;
  file: string;
  line: number;
}

function anchorKey(uri: vscode.Uri, diagnostic: vscode.Diagnostic) {
  return JSON.stringify([uri.toString(), diagnostic.range.start.line, diagnostic.range.end.line, diagnostic.message]);
}

export function registerReviewFindingActions(cli: TraceCLI, openCheckpoint: (repo: string, step: number) => Promise<void>) {
  const anchors = new Map<string, ReviewAnchor>();
  let generation = 0;
  const registrations = vscode.Disposable.from(
    vscode.languages.registerCodeActionsProvider({ scheme: 'file' }, {
      provideCodeActions(document, _range, context) {
        if (!vscode.workspace.isTrusted) return [];
        return context.diagnostics.flatMap(diagnostic => {
          if (diagnostic.source !== 'trace-review') return [];
          const key = anchorKey(document.uri, diagnostic);
          if (!anchors.has(key)) return [];
          const action = new vscode.CodeAction('Trace: Open recorded turn for this finding', vscode.CodeActionKind.QuickFix);
          action.diagnostics = [diagnostic];
          action.command = { command: openTurn, title: action.title, arguments: [key, generation] };
          return [action];
        });
      },
    }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
    vscode.commands.registerCommand(openTurn, async (key: unknown, reportGeneration: unknown) => {
      if (!vscode.workspace.isTrusted || typeof key !== 'string' || reportGeneration !== generation) return;
      const anchor = anchors.get(key);
      if (!anchor) return;
      try {
        const step = await cli.committedReviewStep(anchor.repo, anchor.head, anchor.file, anchor.line);
        if (reportGeneration !== generation || !vscode.workspace.isTrusted) return;
        if (step === undefined) {
          vscode.window.showInformationMessage('Trace has no exact or formatting-matched recorded turn for this reviewed line.');
          return;
        }
        await openCheckpoint(anchor.repo, step);
      } catch (error) {
        if (reportGeneration === generation && vscode.workspace.isTrusted) {
          vscode.window.showErrorMessage(`Trace: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }),
  );
  return {
    attach(diagnostic: vscode.Diagnostic, uri: vscode.Uri, repo: string, head: string, file: string, line: number) {
      anchors.set(anchorKey(uri, diagnostic), { repo, head, file, line });
    },
    clear() { anchors.clear(); generation++; },
    dispose() { this.clear(); registrations.dispose(); },
  };
}
