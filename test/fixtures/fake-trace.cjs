#!/usr/bin/env node
// A stand-in for the trace CLI used by the compatibility tests.
// FAKE_TRACE_MODE selects the behaviour:
//   legacy        - a CLI without `blame` or `why --with-imported`, and no capability list
//   capabilities  - `trace version --json` lists the supported commands and flags
// Every invocation is appended to FAKE_TRACE_LOG as one JSON line.
const { appendFileSync } = require('node:fs');

const args = process.argv.slice(2);
if (process.env.FAKE_TRACE_LOG) appendFileSync(process.env.FAKE_TRACE_LOG, JSON.stringify(args) + '\n');
const mode = process.env.FAKE_TRACE_MODE || 'legacy';
const commands = {
  why: ['--rev'],
  status: [],
  sessions: ['--limit'],
};
if (mode === 'capabilities') {
  commands.blame = ['--with-imported'];
  commands.why.push('--with-imported');
}

function out(text) { process.stdout.write(text); }
function fail(text) { process.stderr.write(text + '\n'); process.exit(1); }

const rest = args[0] === '--repo' ? args.slice(2) : args;
const [command] = rest;
if (command === 'version') {
  const info = { version: mode === 'legacy' ? '1.1.0-solo.4' : '0.0.1', commit: 'fake', date: 'fake' };
  if (mode === 'capabilities') {
    info.capabilities = Object.entries(commands).flatMap(([name, flags]) => [name, ...flags.map(flag => `${name} ${flag}`)]).sort();
    info.editor_protocol = 1;
  }
  out(JSON.stringify(info) + '\n');
  process.exit(0);
}
if (!(command in commands)) fail(`unknown command "${command}" for "trace"`);
if (rest.includes('--help')) {
  out(`Usage:\n  trace ${command} [flags]\n\nFlags:\n${commands[command].map(flag => `      ${flag} string   fake flag\n`).join('')}  -h, --help   help for ${command}\n\nGlobal Flags:\n      --json          machine-readable output\n      --repo string   repository root\n`);
  process.exit(0);
}
for (const arg of rest.slice(1)) {
  if (arg === '--') break;
  const name = arg.split('=', 1)[0];
  if (arg.startsWith('--') && name !== '--json' && !commands[command].includes(name)) fail(`unknown flag: ${name}`);
}
if (process.env.FAKE_TRACE_UNINITIALIZED) fail(`trace is not initialized: stat ${process.cwd()}/.trace/trace.db: no such file or directory`);
if (command === 'status') out(JSON.stringify({ repo: process.cwd(), active_sessions: 2, daemon_up: true }) + '\n');
else if (command === 'why') out(JSON.stringify([{ step: 3, agent: 'claude', confidence: 'exact' }]) + '\n');
else if (command === 'blame') out(JSON.stringify({ lines: [{ line: 1, step: 3, agent: 'claude', confidence: 'exact' }] }) + '\n');
else out(JSON.stringify({ sessions: [] }) + '\n');
