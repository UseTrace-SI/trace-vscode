#!/usr/bin/env node
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, writeSync } = require('node:fs');
const { join } = require('node:path');

const file = 'src/server.ts';
const baseText = 'export const route = "/old";\n';
const committed = 'export const route = "/new";\nexport const method = "GET";\n';
const current = 'export const route = "/new";\nexport const dirty = true;\n';
const endpoint = 'https://trace-fixture.invalid';
const repository = 'trace-fixture/app';
const pull = 42;
const reviewURL = `https://github.com/${repository}/pull/${pull}#pullrequestreview-101`;
const digest = 'd'.repeat(64);
const git = (repo, ...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });

function createWorkspace(root) {
  const first = join(root, 'first');
  const checkout = join(root, 'reviewed');
  mkdirSync(first);
  mkdirSync(join(checkout, 'src'), { recursive: true });
  git(checkout, 'init', '--quiet');
  const commit = message => {
    git(checkout, 'add', '--', file);
    git(checkout, '-c', 'user.name=Trace fixture', '-c', 'user.email=trace@example.invalid',
      '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '-m', message);
    return git(checkout, 'rev-parse', 'HEAD').trim();
  };
  writeFileSync(join(checkout, file), baseText);
  const base = commit('Base route');
  writeFileSync(join(checkout, file), committed);
  const head = commit('Change route');
  writeFileSync(join(checkout, file), current);
  mkdirSync(join(checkout, '.trace'));
  const revision = { base, head, pull_request: { repository, number: pull, base_tip: base } };
  const findings = [
    { title: 'Selected route finding', file, start_line: 1, end_line: 2, severity: 'high', detail: 'Fixture review detail' },
    { title: 'Selected finding on context', file, start_line: 1, severity: 'low' },
    { title: 'LOCAL_ONLY_UNSELECTED', file, start_line: 2, severity: 'info' },
  ];
  writeFileSync(join(root, 'report.json'), JSON.stringify({ protocol: 1, revision, findings,
    results: [{ status: 'completed', prompt: 'LOCAL_ONLY_PROMPT' }] }));
  const fixtureCLI = __filename;
  const workspace = join(root, 'fixture.code-workspace');
  writeFileSync(workspace, JSON.stringify({ folders: [{ path: first }, { path: checkout }], settings: {
    'trace.autoDecorate': false, 'trace.autoRefresh': false, 'trace.showStatusBar': false,
    'trace.showImportedAttribution': true,
    'git.enabled': false, 'extensions.autoCheckUpdates': false, 'extensions.autoUpdate': false, 'telemetry.telemetryLevel': 'off',
  } }));
  return { fixtureCLI, workspace };
}

// The capability list the extension reads from `trace version --json`. Flags that are not listed
// would be probed with `--help`, which this fixture does not answer, so the list covers every call.
const capabilities = [
  'status', 'why', 'why --with-imported', 'why --rev',
  'review', 'review --structured', 'review --no-launch', 'review --rev', 'review --with-impact',
  'review source', 'review source --base', 'review source --head', 'review source --side', 'review source --line',
  'review github-request', 'review github-request --finding',
  'api', 'api --method', 'api --endpoint', 'api --remote', 'api --input',
];

function serve(root, args) {
  if (args.length === 2 && args[0] === 'version' && args[1] === '--json') {
    return { version: 'fixture', commit: 'fixture', date: 'fixture', capabilities };
  }
  const [repoFlag, directory, command, target] = args;
  assert.equal(repoFlag, '--repo');
  if (command === 'status') return { repo: directory, active_sessions: 0 };
  const checkout = git(directory, 'rev-parse', '--show-toplevel').trim();
  assert.equal(checkout, join(root, 'reviewed'));
  const report = JSON.parse(readFileSync(join(root, 'report.json'), 'utf8'));
  const { revision } = report;
  if (command === 'why') {
    assert.deepEqual(args.slice(3), ['--json', '--with-imported', '--', join(checkout, file) + ':1']);
    return [{ agent: 'baseline', imported: { source: 'git-ai', contributor: 'ai', commit: revision.head,
      path: file, line: 1, tool: 'cursor', model: 'gpt-5' } }];
  }
  if (command === 'review' && target === 'source') {
    assert.deepEqual(args.slice(4), [`--base=${revision.base}`, `--head=${revision.head}`, '--side=head', '--line=2', '--', file]);
    return { protocol: 1, commit: revision.head, path: file, line: 2, text: git(checkout, 'show', `${revision.head}:${file}`) };
  }
  if (command === 'review' && target === 'github-request') {
    assert.deepEqual(args.slice(4, -1), ['--finding=1,2', '--']);
    assert.deepEqual(JSON.parse(readFileSync(args.at(-1), 'utf8')), report);
    return { repo: repository, pull_number: pull, selected_findings: [1, 2], report: { protocol: 1, revision, findings: report.findings.slice(0, 2) } };
  }
  if (command === 'review') {
    assert.deepEqual(args.slice(3), ['--json', '--structured', '--no-launch', `--rev=${revision.base}...${revision.head}`, '--with-impact']);
    const impact = 'Caller evidence at src/server.ts:2\n';
    const diff = 'diff fixture\n';
    return { protocol: 1, revision: { base: revision.base, head: revision.head },
      results: [{ status: 'planned', prompt: `Review request\n<untrusted_change_impact>\n${impact}</untrusted_change_impact>\n<untrusted_diff>\n${diff}</untrusted_diff>` }],
      preview: { version: 1, file_count: 1, diff_parsed: true, files: [{ path: file, stats: { added: 2, removed: 1, binary: false, deleted: false } }],
        sections: [{ kind: 'impact', line: 3, text: impact }, { kind: 'diff', line: 6, text: diff }],
        source_targets: [{ side: 'head', kind: 'symbol', path: file, line: 2 }] } };
  }
  assert.deepEqual(args.slice(2), ['api', '/api/github-app/pr-review', '--method=POST', `--endpoint=${endpoint}`, `--remote=${repository}`, '--input=-']);
  const data = readFileSync(0, 'utf8');
  assert.doesNotMatch(data, /LOCAL_ONLY/);
  const payload = JSON.parse(data);
  assert.deepEqual(payload.selected_findings, [1, 2]);
  assert.deepEqual(payload.report.findings, report.findings.slice(0, 2));
  assert.deepEqual(payload.report.revision, revision);
  appendFileSync(join(root, 'requests.jsonl'), JSON.stringify(payload) + '\n');
  if (payload.preview_digest === undefined) return { event: 'COMMENT', body: 'Fixture review summary', revision, commit_id: revision.head,
    preview_digest: digest, selected_findings: [1, 2], comment_finding_numbers: [1],
    comments: [{ path: file, start_line: 1, start_side: 'RIGHT', line: 2, side: 'RIGHT', body: 'Exact fixture comment' }],
    withheld: [{ index: 1, reason: 'outside_added_lines' }] };
  assert.equal(payload.preview_digest, digest);
  const receiptFile = join(root, 'published');
  if (!existsSync(receiptFile)) {
    writeFileSync(receiptFile, 'one review');
    writeSync(2, 'HTTP 502: {"error":"pr_review_publication_unconfirmed"}\n');
    process.exitCode = 1;
    return;
  }
  return { review_id: 101, url: reviewURL, reused: true, revision, inline_comments: 1, withheld: 1 };
}

if (require.main === module) {
  const result = serve(process.env.TRACE_HOST_FIXTURE, process.argv.slice(2));
  if (result) writeSync(1, JSON.stringify(result) + '\n');
}

module.exports = { createWorkspace, committed, current, endpoint, file };
