import { describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { CapabilityProbe, requirementFor, type ProbeResult } from '../src/compat';
import { committedReviewSourceArgs, reviewCatalogArgs, reviewPreviewArgs, reviewSectionsArgs } from '../src/review';

// Runs only when TRACE_CONTRACT_CLI names a real trace binary, as in the CI contract job.
// TRACE_CONTRACT_EXPECT=all (default) requires every call the extension makes to be supported;
// TRACE_CONTRACT_EXPECT=legacy checks that an older CLI is detected as lacking `trace blame`.
const binary = process.env.TRACE_CONTRACT_CLI;
const expectation = process.env.TRACE_CONTRACT_EXPECT ?? 'all';

const commit = (c: string) => c.repeat(40);
const id = 'f'.repeat(64);
/** Every argument list the extension sends, built by the same helpers where they exist. */
export const extensionCalls: string[][] = [
  ['why', '--json', '--with-imported', '--', 'a.ts:1'],
  ['why', '--json', `--rev=${commit('a')}`, '--', 'a.ts:1'],
  ['blame', '--json', '--with-imported', '--', 'a.ts'],
  ['sessions', '--json', '--limit', '20'],
  ['turns', '--json', '--session', 's', '--limit', '50'],
  ['messages', '--json', '--session', 's', '--step', '1', '--limit', '1', '--offset', '1'],
  ['show', '--json', '1'],
  ['rewind', '--json', '--dry-run', '--code-only', '1'],
  ['rewind', '--undo', '--json', '--dry-run'],
  ['rewind', '--undo', '--json', '1', `--expect-plan=${id}`],
  ['stats', '--json'],
  ['log', '--json'],
  ['tokens', '--json'],
  ['status', '--json'],
  reviewPreviewArgs({ range: 'main...HEAD', provenance: true, impact: true, decisionQuery: 'auth', decisionValidAt: '2026-01-01T00:00:00Z',
    rulesPath: 'REVIEW.md', fileIDs: [id], sectionID: id }),
  reviewPreviewArgs({ githubPRURL: 'https://github.com/o/r/pull/1', sinceReview: '/tmp/review.json' }),
  reviewPreviewArgs({ githubPR: '/tmp/pr.json' }),
  reviewCatalogArgs({ range: 'main...HEAD' }),
  reviewSectionsArgs({ range: 'main...HEAD' }, id),
  committedReviewSourceArgs({ base: commit('a'), head: commit('b'), pullRequestBase: commit('c') }, { side: 'head', kind: 'symbol', path: 'a.ts', line: 1 }),
  ['review', 'github-request', '--finding=1,2', '--', '/tmp/report.json'],
  ['api', '/api/github-app/pr-review', '--method=POST', '--endpoint=https://usetrace.si', '--remote=o/r', '--input=-'],
];

function run(args: string[]): Promise<ProbeResult> {
  return new Promise(resolve => {
    execFile(binary!, args, { timeout: 20000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : null) : 0, stdout, stderr });
    });
  });
}

describe.runIf(binary)('CLI contract', () => {
  it(`matches the expectation "${expectation}" for ${binary}`, async () => {
    const probe = new CapabilityProbe(run);
    const results = await Promise.all(extensionCalls.map(async args => [args.join(' '), await probe.check(requirementFor(args)!)] as const));
    if (expectation === 'legacy') {
      expect(Object.fromEntries(results)['blame --json --with-imported -- a.ts']).toEqual({ supported: false, missing: 'trace blame' });
      expect(results.every(([, support]) => support.supported !== 'unknown')).toBe(true);
    } else {
      expect(results.filter(([, support]) => support.supported !== true)).toEqual([]);
    }
  }, 120000);
});
