import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { TraceProvider } from './provider';
import { TraceCLI } from './cli';
import { ProvenanceDecorator } from './decorator';

let decorator: ProvenanceDecorator | undefined;
let diagnosticCollection: vscode.DiagnosticCollection | undefined;
let decorateTimer: ReturnType<typeof setTimeout> | undefined;
let statusBarItem: vscode.StatusBarItem | undefined;
let statusInterval: ReturnType<typeof setInterval> | undefined;

let transcriptPanel: vscode.WebviewPanel | undefined;
let checkpointPanel: vscode.WebviewPanel | undefined;
let dashboardPanel: vscode.WebviewPanel | undefined;

function scheduleDecorate(editor: vscode.TextEditor) {
  if (decorateTimer) clearTimeout(decorateTimer);
  decorateTimer = setTimeout(() => {
    if (decorator) decorator.decorate(editor);
  }, 500);
}

function safeJson(value: any): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

function makeWebviewPanel(id: string, title: string): vscode.WebviewPanel {
  const panel = vscode.window.createWebviewPanel(id, title, vscode.ViewColumn.One, {
    enableScripts: true,
    retainContextWhenHidden: true,
  });
  return panel;
}

class RepositoriesTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<vscode.TreeItem | undefined | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(private cli: TraceCLI) {}

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  async getChildren(): Promise<vscode.TreeItem[]> {
    const folders = vscode.workspace.workspaceFolders || [];
    const items: vscode.TreeItem[] = [];
    for (const folder of folders) {
      const item = new vscode.TreeItem(folder.name, vscode.TreeItemCollapsibleState.None);
      item.description = folder.uri.fsPath;
      item.tooltip = folder.uri.fsPath;
      item.iconPath = new vscode.ThemeIcon('repo');
      item.contextValue = 'repository';
      try {
        const raw = await this.cli.status(folder.uri.fsPath);
        const active = raw?.active_sessions ?? 0;
        item.description = `${active} active · ${folder.uri.fsPath}`;
      } catch {
        item.description = `not initialized · ${folder.uri.fsPath}`;
      }
      items.push(item);
    }
    if (!items.length) {
      const item = new vscode.TreeItem('No repositories in workspace', vscode.TreeItemCollapsibleState.None);
      items.push(item);
    }
    return items;
  }
}

function transcriptHtml(sessionId: string, messages: any[]): string {
  const data = safeJson({ sessionId, messages });
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<style>
body { font-family: system-ui, sans-serif; margin: 1rem; background: #111; color: #eee; }
h1 { color: #7cf; }
.entry { border-left: 4px solid #444; padding: .5rem .75rem; margin: .5rem 0; background: #1a1a1a; border-radius: .25rem; }
.role { font-weight: bold; text-transform: uppercase; font-size: .75rem; margin-bottom: .25rem; }
.user { border-color: #4a90d9; }
.user .role { color: #4a90d9; }
.assistant { border-color: #4caf50; }
.assistant .role { color: #4caf50; }
.tool { border-color: #ff9800; }
.tool .role { color: #ff9800; }
.thinking { border-color: #9c27b0; }
.thinking .role { color: #9c27b0; }
.content { white-space: pre-wrap; word-break: break-word; }
.meta { font-size: .7rem; color: #888; margin-top: .25rem; }
</style>
</head>
<body>
<h1>Transcript: ${sessionId}</h1>
<div id="timeline"></div>
<script>
const data = ${data};
const timeline = document.getElementById('timeline');
for (const m of (data.messages || [])) {
  const role = (m.role || 'assistant').toLowerCase();
  const cls = ['user','assistant','tool','thinking'].includes(role) ? role : 'assistant';
  const el = document.createElement('div');
  el.className = 'entry ' + cls;
  const roleEl = document.createElement('div');
  roleEl.className = 'role';
  roleEl.textContent = role + (m.agent ? ' · ' + m.agent : '');
  el.appendChild(roleEl);
  const content = document.createElement('div');
  content.className = 'content';
  content.textContent = m.content || '';
  el.appendChild(content);
  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.textContent = (m.at ? new Date(m.at).toLocaleString() : '') + (m.step ? ' · step ' + m.step : '');
  el.appendChild(meta);
  if (m.step) {
    el.style.cursor = 'pointer';
    el.addEventListener('click', () => {
      if (window.acquireVsCodeApi) {}
    });
  }
  timeline.appendChild(el);
}
if (!(data.messages || []).length) {
  const empty = document.createElement('div');
  empty.textContent = 'No messages recorded for this session.';
  timeline.appendChild(empty);
}
</script>
</body>
</html>`;
}

function checkpointHtml(checkpoint: any): string {
  const data = safeJson(checkpoint);
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<style>
body { font-family: system-ui, sans-serif; margin: 1rem; background: #111; color: #eee; }
h1 { color: #7cf; }
.section { margin: 1rem 0; }
.label { color: #7cf; font-weight: bold; }
pre { background: #1a1a1a; padding: .75rem; border-radius: .25rem; white-space: pre-wrap; word-break: break-word; }
ul { padding-left: 1.25rem; }
</style>
</head>
<body>
<h1>Checkpoint / Turn View</h1>
<div id="content"></div>
<script>
const cp = ${data};
const c = document.getElementById('content');
function add(label, value) {
  const d = document.createElement('div');
  d.className = 'section';
  const l = document.createElement('div');
  l.className = 'label';
  l.textContent = label;
  d.appendChild(l);
  const v = document.createElement('div');
  v.textContent = value == null ? '' : String(value);
  d.appendChild(v);
  c.appendChild(d);
}
add('Step', cp.step);
add('Tag', cp.tag);
add('Agent', cp.agent);
add('Prompt', cp.prompt);
add('Intent', cp.intent || cp.reasoning);
const fu = document.createElement('div'); fu.className='section';
const fl = document.createElement('div'); fl.className='label'; fl.textContent='Files'; fu.appendChild(fl);
const ul = document.createElement('ul');
for (const f of (cp.files || [])) { const li=document.createElement('li'); li.textContent=f; ul.appendChild(li); }
if (!(cp.files||[]).length) { const li=document.createElement('li'); li.textContent='(none)'; ul.appendChild(li); }
fu.appendChild(ul); c.appendChild(fu);
const su = document.createElement('div'); su.className='section';
const sl = document.createElement('div'); sl.className='label'; sl.textContent='Symbols'; su.appendChild(sl);
const sul = document.createElement('ul');
for (const s of (cp.symbols || [])) { const li=document.createElement('li'); li.textContent=s; sul.appendChild(li); }
if (!(cp.symbols||[]).length) { const li=document.createElement('li'); li.textContent='(none)'; sul.appendChild(li); }
su.appendChild(sul); c.appendChild(su);
add('Token usage (in/out)', (cp.tokensIn || 0) + ' / ' + (cp.tokensOut || 0));
if (cp.diff) {
  const d = document.createElement('div'); d.className='section';
  const l = document.createElement('div'); l.className='label'; l.textContent='Diff'; d.appendChild(l);
  const pre = document.createElement('pre'); pre.textContent = cp.diff; d.appendChild(pre);
  c.appendChild(d);
}
</script>
</body>
</html>`;
}

function dashboardHtml(stats: any): string {
  const data = safeJson(stats);
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<style>
body { font-family: system-ui, sans-serif; margin: 1rem; background: #111; color: #eee; }
h1 { color: #7cf; }
.stat { display: inline-block; margin: .5rem; padding: .75rem; background: #222; border-radius: .5rem; }
.stat .k { color: #7cf; font-weight: bold; }
ul { padding-left: 1.25rem; }
</style>
</head>
<body>
<h1>Trace Dashboard</h1>
<div id="stats"></div>
<h2>Per-agent sessions</h2>
<ul id="agents"></ul>
<script>
const s = ${data};
const stats = document.getElementById('stats');
const keys = ['sessions','turns','keyframes','ops','messages','commits','storageBytes','tokensIn','tokensOut'];
for (const k of keys) {
  const el = document.createElement('div');
  el.className = 'stat';
  el.innerHTML = '<span class="k">' + k + '</span>: ' + (s[k] != null ? s[k] : 0);
  stats.appendChild(el);
}
const agents = document.getElementById('agents');
for (const [k,v] of Object.entries(s.agents || {})) {
  const li = document.createElement('li');
  li.textContent = k + ': ' + v;
  agents.appendChild(li);
}
if (!Object.keys(s.agents || {}).length) {
  const li = document.createElement('li');
  li.textContent = '(none)';
  agents.appendChild(li);
}
</script>
</body>
</html>`;
}

async function openTranscriptTimeline(context: vscode.ExtensionContext, provider: TraceProvider, sessionIdArg?: string) {
  let sessionId = sessionIdArg;
  if (!sessionId) {
    const sessions = await provider.sessions();
    if (!sessions.length) {
      vscode.window.showInformationMessage('No trace sessions found');
      return;
    }
    const items = sessions.map(s => ({
      label: `${s.agent} — ${s.id.slice(0, 8)}`,
      description: `${new Date(s.startedAt).toLocaleString()}${s.tokens != null ? ` · ${s.tokens} tokens` : ''}`,
      session: s,
    }));
    const picked = await vscode.window.showQuickPick(items, { title: 'Select session for transcript timeline' });
    if (!picked) return;
    sessionId = picked.session.id;
  }
  if (!transcriptPanel) {
    transcriptPanel = makeWebviewPanel('trace.transcriptTimeline', 'Trace Transcript Timeline');
    transcriptPanel.onDidDispose(() => { transcriptPanel = undefined; });
    transcriptPanel.webview.onDidReceiveMessage(async (msg: any) => {
      if (msg?.type === 'selectTurn' && msg.step) {
        await openCheckpointPanel(context, provider, Number(msg.step));
      }
    });
  }
  transcriptPanel.reveal();
  const messages = await provider.messages(sessionId!);
  transcriptPanel.webview.html = transcriptHtml(sessionId!, messages);
}

async function openCheckpointPanel(context: vscode.ExtensionContext, provider: TraceProvider, step: number) {
  if (!checkpointPanel) {
    checkpointPanel = makeWebviewPanel('trace.checkpointView', 'Trace Checkpoint / Turn View');
    checkpointPanel.onDidDispose(() => { checkpointPanel = undefined; });
  }
  checkpointPanel.reveal();
  const checkpoint = await provider.show(step);
  checkpointPanel.webview.html = checkpointHtml(checkpoint);
}

async function openDashboard(context: vscode.ExtensionContext, provider: TraceProvider) {
  if (!dashboardPanel) {
    dashboardPanel = makeWebviewPanel('trace.dashboard', 'Trace Dashboard');
    dashboardPanel.onDidDispose(() => { dashboardPanel = undefined; });
  }
  dashboardPanel.reveal();
  const stats = await provider.stats();
  dashboardPanel.webview.html = dashboardHtml(stats);
}

export function activate(context: vscode.ExtensionContext) {
  const cli = new TraceCLI();
  const provider = new TraceProvider(cli);
  decorator = new ProvenanceDecorator(provider);
  diagnosticCollection = vscode.languages.createDiagnosticCollection('trace-review');
  context.subscriptions.push(diagnosticCollection);

  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBarItem.name = 'Trace';
  context.subscriptions.push(statusBarItem);

  const updateStatusBar = async () => {
    if (!statusBarItem) return;
    const config = vscode.workspace.getConfiguration('trace');
    if (!config.get('showStatusBar', true)) {
      statusBarItem.hide();
      return;
    }
    try {
      const status = await provider.status();
      const count = status.activeSessions ?? 0;
      statusBarItem.text = count > 0 ? `Trace: ${count} active` : 'Trace: idle';
      statusBarItem.tooltip = `Trace status: ${count} active session${count === 1 ? '' : 's'}`;
      statusBarItem.show();
    } catch {
      statusBarItem.text = 'Trace: unavailable';
      statusBarItem.show();
    }
  };

  context.subscriptions.push(
    vscode.window.onDidChangeWindowState(state => {
      if (state.focused) {
        updateStatusBar();
        const config = vscode.workspace.getConfiguration('trace');
        if (config.get('autoRefresh', true)) {
          const editor = vscode.window.activeTextEditor;
          if (editor && decorator) decorator.decorate(editor);
        }
      }
    })
  );

  statusInterval = setInterval(() => {
    updateStatusBar();
  }, 30000);
  context.subscriptions.push({ dispose: () => { if (statusInterval) clearInterval(statusInterval); } });

  updateStatusBar();

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('trace.showStatusBar') || e.affectsConfiguration('trace.autoRefresh')) {
        updateStatusBar();
      }
    })
  );

  const reposProvider = new RepositoriesTreeProvider(cli);
  vscode.window.registerTreeDataProvider('trace.repositories', reposProvider);
  context.subscriptions.push(vscode.commands.registerCommand('trace.refreshRepositories', () => reposProvider.refresh()));

  // Onboarding
  const hasTrace = (vscode.workspace.workspaceFolders || []).some(f => {
    try { return fs.existsSync(path.join(f.uri.fsPath, '.trace')); } catch { return false; }
  });
  if (!hasTrace) {
    const key = 'trace.onboardingShown';
    if (!context.globalState.get(key)) {
      vscode.window.showInformationMessage(
        'Trace is not initialized in this workspace.',
        'Run trace init',
        'Open docs'
      ).then(choice => {
        if (choice === 'Run trace init') {
          const terminal = vscode.window.createTerminal('Trace Init');
          terminal.show();
          const cliPath = vscode.workspace.getConfiguration('trace').get('cliPath', 'trace');
          terminal.sendText(`${cliPath} init`);
        } else if (choice === 'Open docs') {
          vscode.env.openExternal(vscode.Uri.parse('https://usetrace.si/docs'));
        }
      });
      context.globalState.update(key, true);
    }
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('trace.why', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const line = editor.selection.active.line + 1;
      const file = vscode.workspace.asRelativePath(editor.document.uri);
      try {
        const result = await provider.why(file, line);
        if (result.found) {
          vscode.window.showInformationMessage(
            `Line ${line}: written by ${result.agent} in session ${result.sessionId?.slice(0, 8)} (${result.prompt?.slice(0, 100)})`
          );
        } else {
          vscode.window.showInformationMessage(`Line ${line}: no trace provenance found`);
        }
      } catch (err: any) {
        vscode.window.showErrorMessage(`Trace: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('trace.sessionHistory', async () => {
      try {
        const sessions = await provider.sessions();
        if (!sessions.length) {
          vscode.window.showInformationMessage('No trace sessions found');
          return;
        }
        const items = sessions.map(s => ({
          label: `${s.agent} — ${s.id.slice(0, 8)}`,
          description: `${new Date(s.startedAt).toLocaleString()}${s.tokens != null ? ` · ${s.tokens} tokens` : ''}`,
          detail: `Session ${s.id}`,
          session: s,
        }));
        const picked = await vscode.window.showQuickPick(items, { title: 'Trace Sessions' });
        if (picked) {
          const turns = await provider.turns(picked.session.id);
          const doc = await vscode.workspace.openTextDocument({
            content: turns.map((t, i) =>
              `Turn ${i + 1}: ${t.prompt.slice(0, 200)}${t.toolCalls ? ` (${t.toolCalls} tool calls)` : ''}`
            ).join('\n\n'),
            language: 'markdown',
          });
          await vscode.window.showTextDocument(doc, { preview: true });
        }
      } catch (err: any) {
        vscode.window.showErrorMessage(`Trace: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('trace.reviewFindings', async () => {
      try {
        const findings = await provider.reviewFindings();
        if (!findings.length) {
          vscode.window.showInformationMessage('No review findings');
          return;
        }
        diagnosticCollection!.clear();
        const wsFolder = vscode.workspace.workspaceFolders?.[0]?.uri;
        const byFile = new Map<string, vscode.Diagnostic[]>();
        for (const f of findings) {
          const uri = wsFolder
            ? vscode.Uri.joinPath(wsFolder, f.file)
            : vscode.Uri.file(f.file);
          const range = new vscode.Range(
            Math.max(0, f.startLine - 1), 0,
            Math.max(0, (f.endLine || f.startLine) - 1), 999
          );
          const severity = f.severity === 'critical' || f.severity === 'high'
            ? vscode.DiagnosticSeverity.Error
            : f.severity === 'medium'
            ? vscode.DiagnosticSeverity.Warning
            : vscode.DiagnosticSeverity.Information;
          const diag = new vscode.Diagnostic(range, `[Trace] ${f.title}`, severity);
          diag.source = 'trace-review';
          const key = uri.toString();
          const existing = byFile.get(key) || [];
          existing.push(diag);
          byFile.set(key, existing);
        }
        for (const [uriStr, diags] of byFile) {
          diagnosticCollection!.set(vscode.Uri.parse(uriStr), diags);
        }
        vscode.window.showInformationMessage(`${findings.length} review findings loaded as diagnostics`);
      } catch (err: any) {
        vscode.window.showErrorMessage(`Trace: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('trace.transcriptTimeline', async (sessionId?: string) => {
      try {
        await openTranscriptTimeline(context, provider, sessionId);
      } catch (err: any) {
        vscode.window.showErrorMessage(`Trace: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('trace.turnView', async (step?: number) => {
      try {
        let s = step;
        if (s == null) {
          const input = await vscode.window.showInputBox({ prompt: 'Step number to view' });
          if (!input) return;
          s = Number(input);
        }
        if (Number.isNaN(s)) return;
        await openCheckpointPanel(context, provider, s as number);
      } catch (err: any) {
        vscode.window.showErrorMessage(`Trace: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('trace.checkpointView', async (step?: number) => {
      try {
        let s = step;
        if (s == null) {
          const input = await vscode.window.showInputBox({ prompt: 'Step number to view' });
          if (!input) return;
          s = Number(input);
        }
        if (Number.isNaN(s)) return;
        await openCheckpointPanel(context, provider, s as number);
      } catch (err: any) {
        vscode.window.showErrorMessage(`Trace: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('trace.dashboard', async () => {
      try {
        await openDashboard(context, provider);
      } catch (err: any) {
        vscode.window.showErrorMessage(`Trace: ${err.message}`);
      }
    }),

    vscode.commands.registerCommand('trace.cloneRepository', async () => {
      const url = await vscode.window.showInputBox({ prompt: 'Repository URL to clone (placeholder)' });
      if (url) {
        vscode.window.showInformationMessage(`Clone placeholder: would clone ${url}`);
      }
    }),

    vscode.commands.registerCommand('trace.checkStaleFacts', async () => {
      try {
        const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        const report = await cli.checkStaleFacts(cwd);
        const stale = report?.stale_missing ?? 0;
        const poisoned = report?.poisoned ?? 0;
        const verified = report?.verified ?? 0;
        if (stale > 0 || poisoned > 0) {
          vscode.window.showWarningMessage(
            `Trace Brain: ${stale} stale decision(s), ${poisoned} memory-poisoning warning(s), ${verified} verified.`
          );
        } else {
          vscode.window.showInformationMessage(
            `Trace Brain: all ${verified} code-linked decisions verified (0 stale, 0 poisoned).`
          );
        }
      } catch (err: any) {
        vscode.window.showErrorMessage(`Trace Brain stale check: ${err.message}`);
      }
    }),

    vscode.window.onDidChangeActiveTextEditor(editor => {
      if (editor && decorator) decorator.decorate(editor);
    }),

    vscode.workspace.onDidChangeTextDocument(event => {
      const editor = vscode.window.activeTextEditor;
      if (editor && editor.document === event.document) {
        scheduleDecorate(editor);
      }
    })
  );

  if (vscode.window.activeTextEditor && decorator) {
    decorator.decorate(vscode.window.activeTextEditor);
  }
}

export function deactivate() {
  if (decorateTimer) clearTimeout(decorateTimer);
  if (statusInterval) clearInterval(statusInterval);
  statusInterval = undefined;
  statusBarItem = undefined;
  decorator = undefined;
  transcriptPanel?.dispose();
  checkpointPanel?.dispose();
  dashboardPanel?.dispose();
}
