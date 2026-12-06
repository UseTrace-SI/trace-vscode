import * as vscode from 'vscode';
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { importedAttributionDetails, TraceProvider, type Checkpoint, type TraceMessage, type TraceStats } from './provider';
import { resetCliCache, resolveTraceCli, setTraceLog, TraceCLI } from './cli';
import { TraceCliError } from './errors';
import { notifyBackgroundFailure, resetNotifications, showTraceError } from './feedback';
import { ProvenanceDecorator } from './decorator';
import { parseReviewReport } from './review';
import { registerReviewFindingActions } from './reviewFindings';
import { registerReviewPreview } from './reviewPreview';
import { registerReviewPublication } from './reviewPublication';
import { undoRewind } from './rewindUndo';

const execFileAsync = promisify(execFile);

let decorator: ProvenanceDecorator | undefined;
let diagnosticCollection: vscode.DiagnosticCollection | undefined;
let decorateTimer: ReturnType<typeof setTimeout> | undefined;
let statusBarItem: vscode.StatusBarItem | undefined;
let refreshTimer: ReturnType<typeof setTimeout> | undefined;

let transcriptPanel: vscode.WebviewPanel | undefined;
let transcriptProvider: TraceProvider | undefined;
let checkpointPanel: vscode.WebviewPanel | undefined;
let checkpointContext: { provider: TraceProvider; step: number } | undefined;
let dashboardPanel: vscode.WebviewPanel | undefined;

function scheduleDecorate(editor: vscode.TextEditor) {
  if (decorateTimer) clearTimeout(decorateTimer);
  decorateTimer = setTimeout(() => {
    if (decorator) decorator.decorate(editor);
  }, 500);
}

function safeJson(value: unknown): string {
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

function webviewNonce(): string {
  return randomBytes(16).toString('base64');
}

function transcriptHtml(sessionId: string, messages: TraceMessage[]): string {
  const data = safeJson({ sessionId, messages });
  const nonce = webviewNonce();
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); margin: 1rem; background: var(--vscode-editor-background); color: var(--vscode-editor-foreground); }
h1 { color: var(--vscode-textLink-foreground); }
button { font: inherit; color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: 1px solid var(--vscode-button-border, transparent); padding: .25rem .75rem; cursor: pointer; }
button:hover { background: var(--vscode-button-hoverBackground); }
button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
.entry { border-left: 4px solid var(--vscode-panel-border); padding: .5rem .75rem; margin: .5rem 0; background: var(--vscode-textBlockQuote-background); border-radius: .25rem; }
.role { font-weight: bold; text-transform: uppercase; font-size: .75rem; margin-bottom: .25rem; }
.user { border-color: var(--vscode-charts-blue); }
.user .role { color: var(--vscode-charts-blue); }
.assistant { border-color: var(--vscode-charts-green); }
.assistant .role { color: var(--vscode-charts-green); }
.tool { border-color: var(--vscode-charts-orange); }
.tool .role { color: var(--vscode-charts-orange); }
.thinking { border-color: var(--vscode-charts-purple); }
.thinking .role { color: var(--vscode-charts-purple); }
.content { white-space: pre-wrap; word-break: break-word; }
.meta { font-size: .7rem; color: var(--vscode-descriptionForeground); margin-top: .25rem; }
</style>
</head>
<body>
<h1 id="title">Transcript</h1>
<div id="timeline"></div>
<script nonce="${nonce}">
const data = ${data};
const api = acquireVsCodeApi();
document.getElementById('title').textContent = 'Transcript · ' + data.sessionId;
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
    const button = document.createElement('button');
    button.textContent = 'Open checkpoint ' + m.step;
    button.addEventListener('click', () => api.postMessage({ type: 'selectTurn', step: m.step }));
    el.appendChild(button);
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

function checkpointHtml(checkpoint: Checkpoint): string {
  const data = safeJson(checkpoint);
  const nonce = webviewNonce();
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); margin: 1rem; background: var(--vscode-editor-background); color: var(--vscode-editor-foreground); }
h1 { color: var(--vscode-textLink-foreground); }
button { font: inherit; color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: 1px solid var(--vscode-button-border, transparent); padding: .25rem .75rem; cursor: pointer; }
button:hover { background: var(--vscode-button-hoverBackground); }
button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
.section { margin: 1rem 0; }
.label { color: var(--vscode-textLink-foreground); font-weight: bold; }
pre { font-family: var(--vscode-editor-font-family); background: var(--vscode-textCodeBlock-background); border: 1px solid var(--vscode-panel-border); padding: .75rem; border-radius: .25rem; white-space: pre-wrap; word-break: break-word; }
ul { padding-left: 1.25rem; }
</style>
</head>
<body>
<h1>Checkpoint / Turn View</h1>
<button type="button" id="preview">Preview restore</button>
<div id="restore" role="status" aria-live="polite"></div>
<div id="content"></div>
<script nonce="${nonce}">
const cp = ${data};
const preview = document.getElementById('preview');
const status = document.getElementById('restore');
const api = acquireVsCodeApi();
preview.addEventListener('click', () => {
  preview.disabled = true;
  status.textContent = 'Checking files…';
  api.postMessage({ type: 'previewRestore', step: cp.step });
});
window.addEventListener('message', ({ data }) => {
  if (data?.type !== 'restorePreview' || data.step !== cp.step) return;
  preview.disabled = false;
  if (data.error) {
    status.textContent = data.error;
    return;
  }
  status.textContent = data.files.length ? 'Files that would change' : 'The working tree already matches this checkpoint.';
  if (data.files.length) {
    const list = document.createElement('ul');
    for (const file of data.files) {
      const item = document.createElement('li');
      item.textContent = file;
      list.appendChild(item);
    }
    status.appendChild(list);
  }
});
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

function dashboardHtml(stats: TraceStats): string {
  const data = safeJson(stats);
  const nonce = webviewNonce();
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); margin: 1rem; background: var(--vscode-editor-background); color: var(--vscode-editor-foreground); }
h1 { color: var(--vscode-textLink-foreground); }
button { font: inherit; color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: 1px solid var(--vscode-button-border, transparent); padding: .25rem .75rem; cursor: pointer; }
button:hover { background: var(--vscode-button-hoverBackground); }
button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
.stat { display: inline-block; margin: .5rem; padding: .75rem; background: var(--vscode-textBlockQuote-background); border: 1px solid var(--vscode-panel-border); border-radius: .5rem; }
.stat .k { color: var(--vscode-textLink-foreground); font-weight: bold; }
ul { padding-left: 1.25rem; }
</style>
</head>
<body>
<h1>Trace Dashboard</h1>
<div id="stats"></div>
<h2>Per-agent sessions</h2>
<ul id="agents"></ul>
<script nonce="${nonce}">
const s = ${data};
const stats = document.getElementById('stats');
const keys = ['sessions','turns','keyframes','ops','messages','commits','storageBytes','tokensIn','tokensOut'];
for (const k of keys) {
  const el = document.createElement('div');
  el.className = 'stat';
  const label = document.createElement('span');
  label.className = 'k';
  label.textContent = k;
  el.append(label, ': ' + (s[k] ?? 0));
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
  const messages = await provider.messages(sessionId, undefined, 200);
  transcriptProvider = provider;
  if (!transcriptPanel) {
    transcriptPanel = makeWebviewPanel('trace.transcriptTimeline', 'Trace Transcript Timeline');
    transcriptPanel.onDidDispose(() => {
      transcriptPanel = undefined;
      transcriptProvider = undefined;
    });
    transcriptPanel.webview.onDidReceiveMessage(async (msg: { type?: unknown; step?: unknown } | undefined) => {
      const step = msg?.step;
      if (msg?.type === 'selectTurn' && typeof step === 'number' && Number.isSafeInteger(step) && step > 0 && transcriptProvider) {
        await openCheckpointPanel(context, transcriptProvider, step);
      }
    });
  }
  transcriptPanel.reveal();
  transcriptPanel.webview.html = transcriptHtml(sessionId, messages);
}

async function openCheckpointPanel(context: vscode.ExtensionContext, provider: TraceProvider, step: number) {
  const checkpoint = await provider.show(step);
  checkpointContext = { provider, step };
  if (!checkpointPanel) {
    checkpointPanel = makeWebviewPanel('trace.checkpointView', 'Trace Checkpoint / Turn View');
    const panel = checkpointPanel;
    panel.onDidDispose(() => {
      checkpointPanel = undefined;
      checkpointContext = undefined;
    });
    panel.webview.onDidReceiveMessage(async msg => {
      const active = checkpointContext;
      if (!active || msg?.type !== 'previewRestore' || msg.step !== active.step) return;
      const result = { type: 'restorePreview', step: active.step };
      try {
        const files = await active.provider.previewRestore(active.step);
        if (checkpointContext === active) await panel.webview.postMessage({ ...result, files });
      } catch (error) {
        if (checkpointContext === active) await panel.webview.postMessage({ ...result, error: String(error) });
      }
    });
  }
  checkpointPanel.reveal();
  checkpointPanel.webview.html = checkpointHtml(checkpoint);
}

async function openDashboard(context: vscode.ExtensionContext, provider: TraceProvider) {
  const stats = await provider.stats();
  if (!dashboardPanel) {
    dashboardPanel = makeWebviewPanel('trace.dashboard', 'Trace Dashboard');
    dashboardPanel.onDidDispose(() => { dashboardPanel = undefined; });
  }
  dashboardPanel.reveal();
  dashboardPanel.webview.html = dashboardHtml(stats);
}

function hasTraceDirectory(folder: vscode.WorkspaceFolder): boolean {
  if (folder.uri.scheme !== 'file') return false;
  try { return fs.statSync(path.join(folder.uri.fsPath, '.trace')).isDirectory(); } catch { return false; }
}

async function runTraceInit(): Promise<void> {
  if (!vscode.workspace.isTrusted) {
    void vscode.window.showErrorMessage('Trace requires a trusted workspace.');
    return;
  }
  const resolution = resolveTraceCli();
  if (!('path' in resolution)) {
    showTraceError(new TraceCliError(resolution.error, 'not-found'));
    return;
  }
  const folders = (vscode.workspace.workspaceFolders ?? []).filter(folder => folder.uri.scheme === 'file');
  const candidates = folders.filter(folder => !hasTraceDirectory(folder));
  let folder: vscode.WorkspaceFolder | undefined;
  if (!folders.length) {
    void vscode.window.showErrorMessage('Trace: Open a local Git repository in VS Code.');
    return;
  } else if (candidates.length === 1) {
    folder = candidates[0];
  } else {
    const picked = await vscode.window.showQuickPick((candidates.length ? candidates : folders)
      .map(f => ({ label: f.name, description: f.uri.fsPath, folder: f })), { title: 'Select the repository to initialize with Trace' });
    folder = picked?.folder;
  }
  if (!folder) return;
  // A process execution needs no shell quoting and works the same in every terminal profile.
  const task = new vscode.Task({ type: 'trace', command: 'init' }, folder, 'init', 'trace',
    new vscode.ProcessExecution(resolution.path, ['init'], { cwd: folder.uri.fsPath }));
  task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, clear: true };
  await vscode.tasks.executeTask(task);
}

async function setupCli(cli: TraceCLI, output: vscode.LogOutputChannel): Promise<void> {
  const choose = 'Choose Executable…';
  const install = 'Install Trace';
  const showLog = 'Show Log';
  resetCliCache();
  const resolution = resolveTraceCli();
  let choice: string | undefined;
  if ('path' in resolution) {
    try {
      const info = await cli.version();
      const capabilities = info.capabilities ? ` It reports ${info.capabilities} capabilities.` : '';
      choice = await vscode.window.showInformationMessage(
        `Trace: Using Trace CLI ${info.version ?? '(unknown version)'} at ${info.path}.${capabilities}`, choose, showLog);
    } catch (error) {
      showTraceError(error);
      return;
    }
  } else {
    output.info(`Searched for trace in: ${resolution.searched.join(', ') || 'nothing'}`);
    choice = await vscode.window.showWarningMessage(`Trace: ${resolution.error}`, install, choose, showLog);
  }
  if (choice === install) {
    await vscode.env.openExternal(vscode.Uri.parse('https://usetrace.si/docs#install'));
  } else if (choice === showLog) {
    output.show(true);
  } else if (choice === choose) {
    const [file] = await vscode.window.showOpenDialog({ title: 'Select the trace executable', canSelectMany: false, canSelectFolders: false,
      openLabel: 'Use this Trace CLI' }) ?? [];
    if (!file || file.scheme !== 'file') return;
    // trace.cliPath is machine scoped, so it is stored in user settings only.
    await vscode.workspace.getConfiguration('trace').update('cliPath', file.fsPath, vscode.ConfigurationTarget.Global);
    resetCliCache();
    const updated = resolveTraceCli();
    if (!('path' in updated)) void vscode.window.showErrorMessage(`Trace: ${updated.error}`);
    else void vscode.window.showInformationMessage(`Trace: Saved trace.cliPath = ${updated.path} in your user settings.`);
  }
}

export function activate(context: vscode.ExtensionContext) {
  const output = vscode.window.createOutputChannel('Trace', { log: true });
  context.subscriptions.push(output, { dispose: () => setTraceLog(undefined) });
  setTraceLog(output);
  const cli = new TraceCLI();
  context.subscriptions.push(registerReviewPreview(cli));
  context.subscriptions.push(registerReviewPublication(cli));
  const provider = new TraceProvider(cli, notifyBackgroundFailure);
  decorator = new ProvenanceDecorator(provider);
  context.subscriptions.push(decorator);
  diagnosticCollection = vscode.languages.createDiagnosticCollection('trace-review');
  context.subscriptions.push(diagnosticCollection);
  const reviewFindingActions = registerReviewFindingActions(cli, (repo, step) =>
    openCheckpointPanel(context, new TraceProvider(new TraceCLI(repo)), step));
  context.subscriptions.push(reviewFindingActions);

  statusBarItem = vscode.window.createStatusBarItem('trace.status', vscode.StatusBarAlignment.Left, 100);
  statusBarItem.name = 'Trace';
  context.subscriptions.push(statusBarItem);

  const updateStatusBar = async () => {
    const item = statusBarItem;
    if (!item) return;
    const config = vscode.workspace.getConfiguration('trace');
    if (!config.get('showStatusBar', true)) {
      item.hide();
      return;
    }
    try {
      const status = await cli.status();
      const count = Number(status?.active_sessions ?? 0);
      if (status?.daemon_up === false) {
        item.text = '$(circle-slash) Trace: daemon off';
        item.tooltip = 'Trace: the local daemon for this repository is not running.';
      } else {
        item.text = count > 0 ? `$(record) Trace: ${count} active` : 'Trace: idle';
        item.tooltip = `Trace status: ${count} active session${count === 1 ? '' : 's'}`;
      }
      item.command = 'trace.sessionHistory';
    } catch (error) {
      notifyBackgroundFailure(error);
      const kind = error instanceof TraceCliError ? error.kind : undefined;
      if (kind === 'not-found') {
        item.text = '$(warning) Trace: CLI not found';
        item.tooltip = 'Trace: set up the trace CLI';
        item.command = 'trace.setupCli';
      } else if (kind === 'not-initialized') {
        item.text = 'Trace: not initialized';
        item.tooltip = 'Trace: run trace init in this repository';
        item.command = 'trace.init';
      } else {
        item.text = 'Trace: unavailable';
        item.tooltip = 'Trace: show the log';
        item.command = 'trace.showOutput';
      }
    }
    item.show();
  };

  const reposProvider = new RepositoriesTreeProvider(cli);
  let statusFolder: string | undefined;
  let refreshPending = false;
  const refreshNow = () => {
    refreshPending = false;
    void updateStatusBar();
    reposProvider.refresh();
  };
  // History changes arrive as writes to the SQLite database and its WAL file. Coalesce bursts and
  // wait for the window to be focused instead of polling the CLI.
  const scheduleRefresh = () => {
    refreshPending = true;
    if (!vscode.window.state.focused || refreshTimer) return;
    // Throttle rather than debounce: an active agent writes continuously.
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      if (refreshPending) refreshNow();
    }, 2000);
  };
  const watcher = vscode.workspace.createFileSystemWatcher('**/.trace/trace.db*');
  context.subscriptions.push(watcher, watcher.onDidChange(scheduleRefresh), watcher.onDidCreate(scheduleRefresh), watcher.onDidDelete(scheduleRefresh),
    { dispose: () => { if (refreshTimer) clearTimeout(refreshTimer); } });

  const updateWorkspaceContext = () => {
    const folders = vscode.workspace.workspaceFolders ?? [];
    void vscode.commands.executeCommand('setContext', 'trace.workspaceHasTrace', folders.some(hasTraceDirectory));
  };
  updateWorkspaceContext();
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => {
    updateWorkspaceContext();
    refreshNow();
  }), watcher.onDidCreate(updateWorkspaceContext));

  context.subscriptions.push(
    vscode.window.onDidChangeWindowState(state => {
      if (state.focused) {
        if (refreshPending) refreshNow();
        const config = vscode.workspace.getConfiguration('trace');
        if (config.get('autoRefresh', true)) {
          const editor = vscode.window.activeTextEditor;
          if (editor && decorator) decorator.decorate(editor);
        }
      }
    })
  );

  void updateStatusBar();

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('trace.cliPath')) {
        resetCliCache();
        resetNotifications();
        refreshNow();
      }
      if (e.affectsConfiguration('trace.showStatusBar') || e.affectsConfiguration('trace.autoRefresh')) {
        void updateStatusBar();
      }
      if (e.affectsConfiguration('trace.decorationStyle')) {
        decorator?.reset();
      }
      if (e.affectsConfiguration('trace.cliPath') || e.affectsConfiguration('trace.autoDecorate') ||
          e.affectsConfiguration('trace.decorationStyle') || e.affectsConfiguration('trace.showImportedAttribution')) {
        for (const editor of vscode.window.visibleTextEditors) {
          void decorator?.decorate(editor);
        }
      }
    })
  );

  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('trace.repositories', reposProvider),
    vscode.commands.registerCommand('trace.refreshRepositories', () => reposProvider.refresh()),
    vscode.commands.registerCommand('trace.showOutput', () => output.show(true)),
    vscode.commands.registerCommand('trace.setupCli', () => setupCli(cli, output)),
    vscode.commands.registerCommand('trace.init', () => runTraceInit()),
  );
  const rewindOutput = vscode.window.createOutputChannel('Trace Rewind');
  context.subscriptions.push(rewindOutput, vscode.commands.registerCommand('trace.undoRewind', () => undoRewind(cli, rewindOutput)));

  // Onboarding
  const hasTrace = (vscode.workspace.workspaceFolders || []).some(hasTraceDirectory);
  if (!hasTrace) {
    const key = 'trace.onboardingShown';
    if (!context.globalState.get(key)) {
      vscode.window.showInformationMessage(
        'Trace is not initialized in this workspace.',
        'Run trace init',
        'Open docs'
      ).then(choice => {
        if (choice === 'Run trace init') {
          void runTraceInit();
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
      if (editor.document.uri.scheme !== 'file' || editor.document.isDirty) {
        vscode.window.showInformationMessage('Save the file before looking up Trace provenance.');
        return;
      }
      const file = editor.document.uri.fsPath;
      const version = editor.document.version;
      const imported = vscode.workspace.getConfiguration('trace', editor.document.uri).get('showImportedAttribution', false);
      try {
        const result = await provider.why(file, line, imported);
        if (vscode.window.activeTextEditor !== editor || editor.document.isDirty || editor.document.version !== version) return;
        if (result.found) {
          const choice = await vscode.window.showInformationMessage(
            `Line ${line} · ${result.agent} · checkpoint ${result.step} · ${result.confidence}` +
              (result.prompt ? ` · ${result.prompt.slice(0, 100)}` : ''),
            'Open checkpoint'
          );
          if (choice === 'Open checkpoint' && result.step) {
            await openCheckpointPanel(context, new TraceProvider(new TraceCLI(path.dirname(file))), result.step);
          }
        } else if (result.imported) {
          vscode.window.showInformationMessage(`Line ${line} · ${importedAttributionDetails(result.imported)}`);
        } else {
          vscode.window.showInformationMessage(`Line ${line}: no trace provenance found`);
        }
      } catch (err) {
        showTraceError(err);
      }
    }),

    vscode.commands.registerCommand('trace.sessionHistory', async () => {
      try {
        const status = await cli.status();
        const scoped = new TraceProvider(new TraceCLI(status.repo));
        const sessions = await scoped.sessions();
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
          const turns = await scoped.turns(picked.session.id);
          const doc = await vscode.workspace.openTextDocument({
            content: turns.map((t, i) =>
              `Turn ${i + 1}: ${t.prompt.slice(0, 200)}${t.toolCalls ? ` (${t.toolCalls} tool calls)` : ''}`
            ).join('\n\n'),
            language: 'markdown',
          });
          await vscode.window.showTextDocument(doc, { preview: true });
        }
      } catch (err) {
        showTraceError(err);
      }
    }),

    vscode.commands.registerCommand('trace.reviewFindings', async () => {
      try {
        const status = await cli.status();
        const folder = vscode.Uri.file(status.repo);
        const [reportUri] = await vscode.window.showOpenDialog({
          title: 'Select a structured Trace review report',
          canSelectMany: false,
          filters: { 'Trace review JSON': ['json'] },
        }) ?? [];
        if (!reportUri) return;
        if ((await vscode.workspace.fs.stat(reportUri)).size > 2 * 1024 * 1024) throw new Error('Trace review report exceeds 2 MiB.');
        const { head, findings } = parseReviewReport(Buffer.from(await vscode.workspace.fs.readFile(reportUri)).toString('utf8'));
        const changed = new Set<string>();
        if (head) {
          const options = { cwd: status.repo, timeout: 5000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } };
          const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], options);
          if (stdout.trim() !== head) throw new Error('Open the report’s head revision before loading its findings.');
          const diff = await execFileAsync('git', ['-c', 'core.fsmonitor=false', 'diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', 'HEAD', '--'], options);
          for (const file of diff.stdout.split('\0')) changed.add(file);
        }
        diagnosticCollection!.clear();
        reviewFindingActions.clear();
        const byFile = new Map<string, vscode.Diagnostic[]>();
        for (const f of findings) {
          const uri = vscode.Uri.joinPath(folder, f.file);
          if (changed.has(f.file) || vscode.workspace.textDocuments.some(doc => doc.uri.toString() === uri.toString() && doc.isDirty)) continue;
          const range = new vscode.Range(f.startLine - 1, 0, f.endLine - 1, 999);
          const severity = f.severity === 'critical' || f.severity === 'high'
            ? vscode.DiagnosticSeverity.Error
            : f.severity === 'medium'
            ? vscode.DiagnosticSeverity.Warning
            : vscode.DiagnosticSeverity.Information;
          const rawMsg = f.detail ? `${f.title}\n${f.detail}` : f.title;
          const cleanMsg = rawMsg.replace(/[\p{Cc}\p{Cf}]/gu, char => char === '\n' ? '\n' : ' ');
          const diag = new vscode.Diagnostic(range, cleanMsg, severity);
          diag.source = 'trace-review';
          if (head) reviewFindingActions.attach(diag, uri, status.repo, head, f.file, f.startLine);
          const key = uri.toString();
          const existing = byFile.get(key) || [];
          existing.push(diag);
          byFile.set(key, existing);
        }
        for (const [uriStr, diags] of byFile) {
          diagnosticCollection!.set(vscode.Uri.parse(uriStr), diags);
        }
        const count = [...byFile.values()].reduce((total, diagnostics) => total + diagnostics.length, 0);
        vscode.window.showInformationMessage(`${count} review findings loaded` + (count < findings.length ? ` · ${findings.length - count} changed-file findings skipped` : ''));
      } catch (err) {
        showTraceError(err);
      }
    }),

    vscode.commands.registerCommand('trace.transcriptTimeline', async (sessionId?: string) => {
      try {
        const status = await cli.status();
        await openTranscriptTimeline(context, new TraceProvider(new TraceCLI(status.repo)), sessionId);
      } catch (err) {
        showTraceError(err);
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
        if (!Number.isSafeInteger(s) || s < 1) return;
        const status = await cli.status();
        await openCheckpointPanel(context, new TraceProvider(new TraceCLI(status.repo)), s);
      } catch (err) {
        showTraceError(err);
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
        if (!Number.isSafeInteger(s) || s < 1) return;
        const status = await cli.status();
        await openCheckpointPanel(context, new TraceProvider(new TraceCLI(status.repo)), s);
      } catch (err) {
        showTraceError(err);
      }
    }),

    vscode.commands.registerCommand('trace.dashboard', async () => {
      try {
        await openDashboard(context, provider);
      } catch (err) {
        showTraceError(err);
      }
    }),

    vscode.commands.registerCommand('trace.checkStaleFacts', async () => {
      try {
        const cwd = await cli.chooseWorkspacePath('Select the workspace folder to check stale decisions');
        if (!cwd) return;
        const report = await cli.checkStaleFacts(cwd);
        if (!report) return;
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
      } catch (err) {
        showTraceError(err, 'Trace Brain stale check');
      }
    }),

    vscode.window.onDidChangeActiveTextEditor(editor => {
      if (editor && decorator) decorator.decorate(editor);
      const folder = editor && vscode.workspace.getWorkspaceFolder(editor.document.uri)?.uri.toString();
      if (folder && folder !== statusFolder) {
        statusFolder = folder;
        void updateStatusBar();
      }
    }),

    vscode.workspace.onDidChangeTextDocument(event => {
      const editor = vscode.window.activeTextEditor;
      if (editor && editor.document === event.document) {
        void decorator?.decorate(editor);
      }
    }),
    vscode.workspace.onDidSaveTextDocument(document => {
      const editor = vscode.window.activeTextEditor;
      if (editor?.document === document) scheduleDecorate(editor);
    })
  );

  if (vscode.window.activeTextEditor && decorator) {
    decorator.decorate(vscode.window.activeTextEditor);
  }
}

export function deactivate() {
  if (decorateTimer) clearTimeout(decorateTimer);
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = undefined;
  statusBarItem = undefined;
  decorator = undefined;
  transcriptPanel?.dispose();
  checkpointPanel?.dispose();
  dashboardPanel?.dispose();
}
