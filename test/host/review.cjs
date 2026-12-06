const assert = require('node:assert/strict');
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const vscode = require('vscode');
const { committed, current, endpoint, file } = require('./fixture.cjs');

async function run() {
  const root = process.env.TRACE_HOST_FIXTURE;
  const reportFile = join(root, 'report.json');
  const sourceFile = join(root, 'reviewed', file);
  const { revision } = JSON.parse(readFileSync(reportFile, 'utf8'));
  const extension = vscode.extensions.getExtension('UseTrace.trace-vscode');
  assert.ok(extension, 'The packaged Trace extension must be available.');
  assert.equal(vscode.workspace.isTrusted, true);
  assert.equal(vscode.workspace.workspaceFolders.length, 2);

  const errors = [];
  const notifications = [];
  const confirmations = [];
  let allowPublication = false;
  const responses = {
    showOpenDialog: async () => [vscode.Uri.file(reportFile)],
    showInputBox: async options => {
      if (options.title === 'Trace Pull Request Review') return `${revision.base}...${revision.head}`;
      assert.equal(options.title, 'Trace Platform for GitHub review');
      assert.equal(options.validateInput(endpoint), undefined);
      return endpoint;
    },
    showQuickPick: async (items, options) => {
      if (options.title === 'Select the workspace folder to review') return items.find(item => item.description === join(root, 'reviewed'));
      if (options.title === 'Choose optional review evidence') return items.filter(item => item.id === 'impact');
      if (options.title === 'Open committed review source') return items[0];
      assert.match(options.title, /^Select findings to preview for /);
      assert.deepEqual(items.map(item => item.number), [1, 2, 3]);
      return [items[1], items[0]];
    },
    showErrorMessage: async message => { errors.push(message); },
    showInformationMessage: async message => { notifications.push(message); },
    showWarningMessage: async (message, options, action) => {
      assert.equal(options.modal, true);
      assert.match(options.detail, new RegExp(revision.head));
      assert.equal(action, 'Publish review');
      confirmations.push(message);
      return allowPublication ? action : undefined;
    },
  };
  // Script just the user responses. VS Code runs the commands, progress, editors and document provider.
  const originals = Object.fromEntries(Object.keys(responses).map(name => [name, vscode.window[name]]));
  Object.assign(vscode.window, responses);
  try {
    await extension.activate();
    const commands = await vscode.commands.getCommands();
    for (const command of ['trace.reviewPreview', 'trace.reviewPreviewSource', 'trace.reviewPublicationPreview', 'trace.reviewPublicationConfirm']) {
      assert.ok(commands.includes(command), `${command} is registered`);
    }
    await vscode.window.showTextDocument(vscode.Uri.file(sourceFile));
    await vscode.commands.executeCommand('trace.why');
    assert.deepEqual(errors, []);
    assert.ok(notifications.includes(`Line 1 · Git AI note · AI · cursor · gpt-5 · ${file}:1 at ${revision.head.slice(0, 12)}`));
    await vscode.commands.executeCommand('trace.reviewPreview');
    assert.deepEqual(errors, []);
    assert.match(vscode.window.activeTextEditor.document.getText(), /Caller evidence at src\/server\.ts:2/);
    await vscode.commands.executeCommand('trace.reviewPreviewSource');
    assert.deepEqual(errors, []);
    const source = vscode.window.activeTextEditor;
    assert.equal(source.document.uri.scheme, 'trace-review-source');
    assert.equal(source.document.getText(), committed);
    assert.equal(source.selection.active.line, 1);
    assert.equal(readFileSync(sourceFile, 'utf8'), current);

    const requests = () => readFileSync(join(root, 'requests.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    const receiptFile = join(root, 'published');
    await vscode.commands.executeCommand('trace.reviewPublicationPreview');
    assert.deepEqual(errors, []);
    const publication = vscode.window.activeTextEditor;
    assert.equal(publication.document.uri.scheme, 'trace-review-publication');
    const content = publication.document.getText();
    assert.match(content, /Finding 1 · "src\/server.ts":1–2\n {4}Exact fixture comment/);
    assert.match(content, /Finding 2 · Outside verified added lines/);
    await vscode.commands.executeCommand('type', { text: 'unapproved edit\n' });
    assert.equal(publication.document.getText(), content);
    assert.equal(requests().length, 1);
    assert.equal(requests()[0].preview_digest, undefined);
    assert.equal(existsSync(receiptFile), false);

    await vscode.commands.executeCommand('trace.reviewPublicationConfirm');
    assert.equal(requests().length, 1);
    assert.equal(existsSync(receiptFile), false);
    allowPublication = true;
    await vscode.commands.executeCommand('trace.reviewPublicationConfirm');
    assert.equal(requests().length, 2);
    assert.match(errors.at(-1), /pr_review_publication_unconfirmed/);
    assert.equal(existsSync(receiptFile), true);
    await vscode.commands.executeCommand('trace.reviewPublicationConfirm');
    const sent = requests();
    assert.equal(sent.length, 3);
    assert.deepEqual(sent[1], sent[2]);
    assert.equal(typeof sent[1].preview_digest, 'string');
    assert.equal(confirmations.length, 3);
    assert.equal(errors.length, 1);
    assert.ok(notifications.includes('GitHub review published.'));
    writeFileSync(join(root, 'passed.json'), JSON.stringify({ extension: extension.packageJSON.version, vscode: vscode.version }));
  } finally {
    Object.assign(vscode.window, originals);
  }
}

module.exports = { run };
