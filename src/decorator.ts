import * as vscode from 'vscode';
import { importedAttributionDetails, TraceProvider } from './provider';

const agentColors: Record<string, string> = {
  claude: 'rgba(100, 149, 237, 0.15)',
  copilot: 'rgba(144, 238, 144, 0.15)',
  codex: 'rgba(255, 165, 0, 0.15)',
  cursor: 'rgba(186, 85, 211, 0.15)',
  default: 'rgba(128, 128, 128, 0.1)',
};

export class ProvenanceDecorator {
  private provider: TraceProvider;
  private decorationTypes = new Map<string, vscode.TextEditorDecorationType>();
  private pending = new Set<vscode.TextEditor>();

  constructor(provider: TraceProvider) {
    this.provider = provider;
  }

  private getDecorationType(agent: string, style: string): vscode.TextEditorDecorationType {
    const cacheKey = `${agent.toLowerCase()}:${style}`;
    let type = this.decorationTypes.get(cacheKey);
    if (type) return type;

    const color = agentColors[agent.toLowerCase()] || agentColors.default;
    type = vscode.window.createTextEditorDecorationType({
      backgroundColor: style === 'inline' ? undefined : color,
      overviewRulerColor: style === 'inline' ? undefined : color,
      overviewRulerLane: style === 'inline' ? undefined : vscode.OverviewRulerLane.Right,
      after: style === 'gutter' ? undefined : {
        margin: '0 0 0 2em',
        color: new vscode.ThemeColor('editorCodeLens.foreground'),
        fontStyle: 'italic',
      },
      isWholeLine: true,
    });
    this.decorationTypes.set(cacheKey, type);
    return type;
  }

  reset(): void {
    for (const type of this.decorationTypes.values()) type.dispose();
    this.decorationTypes.clear();
  }

  async decorate(editor: vscode.TextEditor): Promise<void> {
    const { document } = editor;
    const config = vscode.workspace.getConfiguration('trace', document.uri);
    const style = config.get<'inline' | 'gutter' | 'both'>('decorationStyle', 'inline');
    if (!config.get('autoDecorate', true) || document.isDirty) {
      if (!document.isClosed) {
        for (const type of this.decorationTypes.values()) editor.setDecorations(type, []);
      }
      return;
    }
    if (document.uri.scheme !== 'file' || !vscode.workspace.getWorkspaceFolder(document.uri) || this.pending.has(editor)) return;
    this.pending.add(editor);
    const version = document.version;
    const imports = config.get('showImportedAttribution', false);
    const settingChanged = () => {
      const latest = vscode.workspace.getConfiguration('trace', document.uri);
      return latest.get('showImportedAttribution', false) !== imports ||
        latest.get('decorationStyle', 'inline') !== style;
    };

    try {
      const lines = await this.provider.fileProvenance(document.uri.fsPath, imports);
      if (document.isClosed || document.isDirty || document.version !== version || settingChanged()) return;

      const byTypeKey = new Map<string, vscode.DecorationOptions[]>();

      for (const line of lines) {
        const agent = line.imported ? 'git-ai' : line.agent.toLowerCase();
        const lineIdx = line.line - 1;
        if (lineIdx < 0 || lineIdx >= editor.document.lineCount) continue;
        const typeKey = `${agent}:${style}`;
        if (!byTypeKey.has(typeKey)) {
          this.getDecorationType(agent, style);
          byTypeKey.set(typeKey, []);
        }

        const range = editor.document.lineAt(lineIdx).range;
        const hoverMessage = new vscode.MarkdownString();
        let label: string;
        if (line.imported) {
          hoverMessage.appendText(importedAttributionDetails(line.imported));
          label = `${line.imported.tool || line.imported.contributor} · Git AI note`;
        } else {
          const when = line.timestamp ? new Date(line.timestamp).toLocaleDateString() : '';
          hoverMessage.appendText([line.agent, 'checkpoint ' + line.step, line.confidence].join(' · '));
          label = line.agent + (when ? ` · ${when}` : '');
        }
        const option: vscode.DecorationOptions = { range, hoverMessage };
        if (style !== 'gutter') {
          option.renderOptions = { after: { contentText: `  ${label}` } };
        }
        byTypeKey.get(typeKey)!.push(option);
      }

      if (!document.isClosed) {
        for (const [typeKey, type] of this.decorationTypes) {
          editor.setDecorations(type, byTypeKey.get(typeKey) ?? []);
        }
      }
    } finally {
      this.pending.delete(editor);
      if (!document.isClosed && !document.isDirty && (document.version !== version || settingChanged())) void this.decorate(editor);
    }
  }

  dispose(): void {
    for (const type of this.decorationTypes.values()) type.dispose();
    this.decorationTypes.clear();
  }
}
