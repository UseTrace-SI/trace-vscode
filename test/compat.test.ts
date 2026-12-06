import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CapabilityProbe, helpShowsCommand, helpShowsFlag, parseVersion, requirementFor, type ProbeResult } from '../src/compat';
import { TraceCliError } from '../src/errors';

const settings = vi.hoisted(() => ({ cliPath: { globalValue: undefined as string | undefined, workspaceValue: undefined as string | undefined } }));
const workspace = vi.hoisted(() => ({ isTrusted: true }));
vi.mock('vscode', () => ({
  workspace: {
    get isTrusted() { return workspace.isTrusted; },
    workspaceFolders: [],
    getConfiguration: () => ({ inspect: () => settings.cliPath }),
    getWorkspaceFolder: () => undefined,
  },
  window: { activeTextEditor: undefined },
}));

// Import after the mock so that the module sees the fake vscode API.
const { TraceCLI, resetCliCache, setDiscoveryHost, setTraceLog } = await import('../src/cli');
const { defaultHost } = await import('../src/discovery');

const fakeCLI = resolve(__dirname, 'fixtures', 'fake-trace.cjs');

describe('requirementFor', () => {
  it('derives the command path and flags from an argument list', () => {
    expect(requirementFor(['why', '--json', '--with-imported', '--', 'a.ts:1'])).toEqual({ command: ['why'], flags: ['--with-imported'] });
    expect(requirementFor(['review', 'source', '--base=a', '--head=b', '--side=head', '--line=2', '--', '--not-a-flag']))
      .toEqual({ command: ['review', 'source'], flags: ['--base', '--head', '--line', '--side'] });
    expect(requirementFor(['rewind', '--undo', '--json', '12', '--expect-plan=abc'])).toEqual({ command: ['rewind'], flags: ['--expect-plan', '--undo'] });
    expect(requirementFor(['show', '--json', '5'])).toEqual({ command: ['show'], flags: [] });
    expect(requirementFor(['--repo', '/r', 'status', '--json'])).toEqual({ command: ['status'], flags: [] });
    expect(requirementFor([])).toBeUndefined();
  });
});

describe('help and version parsing', () => {
  it('recognizes only the exact command in cobra usage', () => {
    const parent = 'Review changes\n\nUsage:\n  trace review [flags]\n  trace review [command]\n';
    expect(helpShowsCommand(parent, ['review'])).toBe(true);
    expect(helpShowsCommand(parent, ['review', 'source'])).toBe(false);
    expect(helpShowsCommand('Usage:\n  trace review source --base COMMIT -- FILE [flags]\n', ['review', 'source'])).toBe(true);
    expect(helpShowsFlag('      --with-impact   include callers\n', '--with-impact')).toBe(true);
    expect(helpShowsFlag('      --with-impact-x   include callers\n', '--with-impact')).toBe(false);
  });

  it('accepts a capability list only when it looks like command paths', () => {
    expect(parseVersion('{"version":"0.0.1","capabilities":["trace why","blame","why  --rev"],"editor_protocol":1}'))
      .toEqual({ version: '0.0.1', capabilities: ['why', 'blame', 'why --rev'], editorProtocol: 1 });
    expect(parseVersion('{"version":"0.0.1","capabilities":["cmd.why"]}')).toEqual({ version: '0.0.1' });
    expect(parseVersion('{"version":"0.0.1","capabilities":[1]}')).toEqual({ version: '0.0.1' });
    expect(parseVersion('not json')).toEqual({});
  });
});

describe('CapabilityProbe', () => {
  function runner(responses: Record<string, ProbeResult>) {
    return vi.fn(async (args: string[]) => responses[args.join(' ')] ?? { code: 1, stdout: '', stderr: `unknown command "${args[0]}" for "trace"` });
  }

  it('uses the capability list without probing listed commands and flags', async () => {
    const run = runner({ 'version --json': { code: 0, stdout: JSON.stringify({ version: '0.0.1', capabilities: ['why', 'why --rev', 'review'] }), stderr: '' } });
    const probe = new CapabilityProbe(run);
    expect(await probe.check({ command: ['why'], flags: ['--rev'] })).toEqual({ supported: true });
    expect(await probe.check({ command: ['blame'], flags: [] })).toEqual({ supported: false, missing: 'trace blame' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('probes help for flags missing from the capability list, once per command', async () => {
    const run = runner({
      'version --json': { code: 0, stdout: JSON.stringify({ capabilities: ['why', 'review'] }), stderr: '' },
      'review --help': { code: 0, stdout: 'Usage:\n  trace review [flags]\n\nFlags:\n      --with-impact   callers\n', stderr: '' },
    });
    const probe = new CapabilityProbe(run);
    expect(await probe.check({ command: ['review'], flags: ['--with-impact'] })).toEqual({ supported: true });
    expect(await probe.check({ command: ['review'], flags: ['--judge'] })).toEqual({ supported: false, missing: 'trace review --judge' });
    expect(run.mock.calls.map(call => call[0].join(' '))).toEqual(['version --json', 'review --help']);
  });

  it('reports an unknown result instead of blocking when help cannot run', async () => {
    const probe = new CapabilityProbe(async args => {
      if (args[0] === 'version') return { code: 0, stdout: '{}', stderr: '' };
      throw new Error('spawn failed');
    });
    expect(await probe.check({ command: ['why'], flags: [] })).toMatchObject({ supported: 'unknown' });
  });
});

describe('TraceCLI with a fake CLI', () => {
  let repo: string;
  let logFile: string;
  const logs: string[] = [];

  beforeEach(async () => {
    repo = realpathSync(await mkdtemp(join(tmpdir(), 'trace-compat-')));
    logFile = join(repo, 'calls.jsonl');
    process.env.FAKE_TRACE_LOG = logFile;
    delete process.env.FAKE_TRACE_UNINITIALIZED;
    process.env.FAKE_TRACE_MODE = 'legacy';
    workspace.isTrusted = true;
    settings.cliPath = { globalValue: fakeCLI, workspaceValue: undefined };
    setDiscoveryHost(defaultHost());
    resetCliCache();
    logs.length = 0;
    const record = (level: string) => (message: string) => { logs.push(`${level} ${message}`); };
    setTraceLog({ trace: record('trace'), info: record('info'), warn: record('warn'), error: record('error') });
  });
  afterEach(async () => {
    setTraceLog(undefined);
    await rm(repo, { recursive: true, force: true });
  });

  async function calls(): Promise<string[][]> {
    try {
      return (await readFile(logFile, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    } catch {
      return [];
    }
  }

  it('refuses a command the CLI lacks with an update message and never runs it', async () => {
    const cli = new TraceCLI(repo);
    const error = await cli.blame(join(repo, 'a.ts')).catch(e => e);
    expect(error).toBeInstanceOf(TraceCliError);
    expect(error.kind).toBe('unsupported');
    expect(error.message).toBe('This feature needs `trace blame`, which the installed Trace CLI (version 1.1.0-solo.4) does not support. Update Trace to use it.');
    expect((await calls()).some(args => args.includes('blame') && !args.includes('--help'))).toBe(false);
    expect(logs.some(line => line.startsWith('warn') && line.includes('lacks trace blame'))).toBe(true);
  });

  it('refuses a flag the CLI lacks and runs supported commands', async () => {
    const cli = new TraceCLI(repo);
    const error = await cli.why(join(repo, 'a.ts'), 1, true).catch(e => e);
    expect(error).toMatchObject({ kind: 'unsupported', detail: 'trace why --with-imported' });
    expect(await cli.why(join(repo, 'a.ts'), 1)).toMatchObject({ step: 3 });
    expect(await cli.status()).toMatchObject({ active_sessions: 2 });
    const help = (await calls()).filter(args => args.includes('--help'));
    expect(help).toEqual([['why', '--help'], ['status', '--help']]);
    expect(logs.some(line => line.startsWith(`info trace --repo ${repo} status --json -> exit 0 (`))).toBe(true);
  });

  it('trusts the capability list from trace version --json', async () => {
    process.env.FAKE_TRACE_MODE = 'capabilities';
    const cli = new TraceCLI(repo);
    expect(await cli.blame(join(repo, 'a.ts'), true)).toEqual([{ line: 1, step: 3, agent: 'claude', confidence: 'exact' }]);
    expect((await calls()).filter(args => args.includes('--help'))).toEqual([]);
  });

  it('classifies an uninitialized repository and logs stderr', async () => {
    process.env.FAKE_TRACE_UNINITIALIZED = '1';
    const error = await new TraceCLI(repo).status().catch(e => e);
    expect(error).toMatchObject({ kind: 'not-initialized' });
    expect(error.message).toMatch(/^trace is not initialized/);
    expect(logs.some(line => line.startsWith('error') && line.includes('exit 1') && line.includes('trace is not initialized'))).toBe(true);
  });

  it('ignores a workspace cliPath and never runs it', async () => {
    settings.cliPath = { globalValue: undefined, workspaceValue: fakeCLI };
    const checked: string[] = [];
    setDiscoveryHost({ platform: 'linux', env: { PATH: '' }, home: repo, isExecutable: file => { checked.push(file); return false; } });
    const error = await new TraceCLI(repo).status().catch(e => e);
    expect(error).toMatchObject({ kind: 'not-found' });
    expect(checked).not.toContain(fakeCLI);
    expect(await calls()).toEqual([]);
    expect(logs.some(line => line.startsWith('warn') && line.includes('Ignoring trace.cliPath from workspace settings'))).toBe(true);
  });

  it('does not run anything in an untrusted workspace', async () => {
    workspace.isTrusted = false;
    await expect(new TraceCLI(repo).status()).rejects.toMatchObject({ kind: 'untrusted' });
    expect(await calls()).toEqual([]);
  });
});
