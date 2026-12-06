const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { accessSync, chmodSync, constants, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

const [binary, vsix, ...extra] = process.argv.slice(2);
if (!binary || !vsix || extra.length) {
  console.error('Usage: npm run test:host -- /path/to/code /path/to/trace.vsix');
  process.exit(2);
}
const executable = resolve(binary);
const artifact = resolve(vsix);
accessSync(executable, constants.X_OK);
accessSync(artifact, constants.R_OK);

const root = realpathSync(mkdtempSync(join(tmpdir(), 'trace-vscode-host-')));
try {
  execFileSync('unzip', ['-q', artifact, '-d', root], { stdio: ['ignore', 'ignore', 'inherit'] });
  const extension = join(root, 'extension');
  const manifest = JSON.parse(readFileSync(join(extension, 'package.json'), 'utf8'));
  assert.equal(manifest.name, 'trace-vscode');
  assert.equal(manifest.license, 'Apache-2.0');
  const license = ['LICENSE', 'LICENSE.txt', 'LICENSE.md'].map(name => join(extension, name)).find(existsSync);
  assert.ok(license, 'The packaged extension must include its license.');
  assert.match(readFileSync(license, 'utf8'), /Apache License\s+Version 2\.0/);
  accessSync(join(extension, manifest.main), constants.R_OK);
  assert.equal(existsSync(join(extension, 'test')), false, 'The package must exclude local tests.');

  // Place the runner inside the extracted development extension so it uses the same VS Code API instance.
  const harness = join(extension, 'host-test');
  cpSync(join(__dirname, 'host'), harness, { recursive: true });
  const { fixtureCLI, workspace } = require(join(harness, 'fixture.cjs')).createWorkspace(root);
  chmodSync(fixtureCLI, 0o700);
  // trace.cliPath is machine scoped: VS Code reads it from user settings, never from the workspace.
  mkdirSync(join(root, 'user-data', 'User'), { recursive: true });
  writeFileSync(join(root, 'user-data', 'User', 'settings.json'), JSON.stringify({ 'trace.cliPath': fixtureCLI }));
  const result = spawnSync(executable, [workspace,
    '--extensionDevelopmentPath', extension, '--extensionTestsPath', join(harness, 'review.cjs'),
    '--user-data-dir', join(root, 'user-data'), '--extensions-dir', join(root, 'extensions'),
    '--disable-extensions', '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--disable-updates',
  ], { env: { ...process.env, TRACE_HOST_FIXTURE: root }, stdio: 'inherit', timeout: 180000 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `VS Code exited with ${result.signal ?? result.status}`);
  const completionFile = join(root, 'passed.json');
  assert.ok(existsSync(completionFile), 'The editor exited before the packaged review suite completed.');
  const completed = JSON.parse(readFileSync(completionFile, 'utf8'));
  assert.equal(completed.extension, manifest.version);
  assert.match(completed.vscode, /^1\.\d+\.\d+/);
  console.log(`Trace ${completed.extension} passed the packaged review tests in VS Code ${completed.vscode}.`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
