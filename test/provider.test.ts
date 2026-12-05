import { describe, it, expect, vi } from 'vitest';
import { importedAttributionDetails, TraceProvider } from '../src/provider';
import type { TraceCLI } from '../src/cli';
import { parseReviewReport } from '../src/review';

function mockCLI(overrides: Partial<TraceCLI> = {}): TraceCLI {
  return {
    exec: vi.fn().mockResolvedValue('{}'),
    why: vi.fn().mockResolvedValue({ found: false }),
    sessions: vi.fn().mockResolvedValue([]),
    turns: vi.fn().mockResolvedValue([]),
    blame: vi.fn().mockResolvedValue([]),
    ...overrides,
  } as unknown as TraceCLI;
}

describe('TraceProvider', () => {
  describe('why', () => {
    it('returns found result when CLI finds provenance', async () => {
      const cli = mockCLI({
        why: vi.fn().mockResolvedValue({
          step: 7,
          confidence: 'exact',
          agent: 'claude',
          time: 1700000000,
          prompt: 'fix the bug',
        }),
      });
      const provider = new TraceProvider(cli);
      const result = await provider.why('src/main.ts', 42);
      expect(result.found).toBe(true);
      expect(result.step).toBe(7);
      expect(result.confidence).toBe('exact');
      expect(result.agent).toBe('claude');
      expect(result.prompt).toBe('fix the bug');
    });

    it('returns not found on CLI error', async () => {
      const cli = mockCLI({
        why: vi.fn().mockRejectedValue(new Error('CLI not found')),
      });
      const provider = new TraceProvider(cli);
      const result = await provider.why('src/main.ts', 42);
      expect(result.found).toBe(false);
    });

    it('treats an opted-in Git AI note as evidence without creating a Trace checkpoint', async () => {
      const note = { source: 'git-ai', contributor: 'ai', commit: 'a'.repeat(40), path: 'old café.ts', line: 1,
        tool: 'cursor', model: 'claude-sonnet' };
      const cli = mockCLI({ why: vi.fn().mockResolvedValue({ agent: 'baseline', imported: note }) });
      const provider = new TraceProvider(cli);
      expect((await provider.why('src/moved.ts', 12)).imported).toBeUndefined();
      const result = await provider.why('src/moved.ts', 12, true);
      expect(cli.why).toHaveBeenLastCalledWith('src/moved.ts', 12, true);
      expect(result.found).toBe(false);
      expect(result.step).toBeUndefined();
      expect(importedAttributionDetails(result.imported!)).toBe('Git AI note · AI · cursor · claude-sonnet · old café.ts:1 at aaaaaaaaaaaa');
    });
  });

  describe('sessions', () => {
    it('maps snake_case to camelCase', async () => {
      const cli = mockCLI({
        sessions: vi.fn().mockResolvedValue([
          { id: 's1', agent: 'copilot', started_at: 1700000000 },
        ]),
      });
      const provider = new TraceProvider(cli);
      const sessions = await provider.sessions();
      expect(sessions).toHaveLength(1);
      expect(sessions[0].startedAt).toBe(1700000000);
      expect(sessions[0].agent).toBe('copilot');
    });

    it('returns empty on error', async () => {
      const cli = mockCLI({
        sessions: vi.fn().mockRejectedValue(new Error('fail')),
      });
      const provider = new TraceProvider(cli);
      expect(await provider.sessions()).toEqual([]);
    });
  });

  describe('turns', () => {
    it('parses turn data', async () => {
      const cli = mockCLI({
        turns: vi.fn().mockResolvedValue([
          { id: 't1', prompt: 'do thing', tool_calls: 3, started_at: 100 },
        ]),
      });
      const provider = new TraceProvider(cli);
      const turns = await provider.turns('sess-1');
      expect(turns[0].toolCalls).toBe(3);
      expect(turns[0].prompt).toBe('do thing');
    });
  });

  describe('reviewFindings', () => {
    it('maps diagnostic ranges and ignores paths outside the checkout', () => {
      const { findings } = parseReviewReport(JSON.stringify({
        protocol: 1,
        findings: [
          { file: 'a.ts', start_line: 10, end_line: 15, severity: 'high', title: 'Bug', detail: 'details' },
          { file: '../a.ts', start_line: 1, title: 'Outside' },
        ],
      }));
      expect(findings).toHaveLength(1);
      expect(findings[0].startLine).toBe(10);
      expect(findings[0].severity).toBe('high');
    });
  });

  describe('fileProvenance', () => {
    it('maps only eligible Git AI notes and preserves native checkpoints', async () => {
      const note = { source: 'git-ai', contributor: 'human', commit: 'b'.repeat(40), path: 'old.ts', line: 3 };
      const cli = mockCLI({ blame: vi.fn().mockResolvedValue([
        { line: 8, agent: 'baseline', imported: note },
        { line: 9, step: 4, agent: 'codex', confidence: 'exact', imported: note },
        { line: 10, agent: 'unknown', imported: { ...note, path: '../not-a-repo-path' } },
        { line: 11, agent: 'human', imported: note },
      ]) });
      const provider = new TraceProvider(cli);
      expect((await provider.fileProvenance('moved.ts')).map(row => row.line)).toEqual([9]);
      const rows = await provider.fileProvenance('moved.ts', true);
      expect(cli.blame).toHaveBeenLastCalledWith('moved.ts', true);
      expect(rows).toEqual([
        { line: 8, imported: { contributor: 'human', commit: note.commit, path: 'old.ts', line: 3 } },
        { line: 9, step: 4, agent: 'codex', confidence: 'exact', sessionId: '', timestamp: 0 },
      ]);
    });

    it('shows recorded checkpoints and skips uncertain origins', async () => {
      const cli = mockCLI({ blame: vi.fn().mockResolvedValue([
        { line: 1, agent: 'claude', step: 7, confidence: 'exact', time: 100 },
        { line: 2, agent: 'claude', step: 8, confidence: 'uncertain', time: 100 },
      ]) });
      const provider = new TraceProvider(cli);

      const first = await provider.fileProvenance('a.ts');
      expect(first).toHaveLength(1);
      expect(first[0].agent).toBe('claude');

      expect(first[0].step).toBe(7);
      expect(first[0].timestamp).toBe(100);
    });

    it('returns empty on error', async () => {
      const cli = mockCLI({
        blame: vi.fn().mockRejectedValue(new Error('fail')),
      });
      const provider = new TraceProvider(cli);
      expect(await provider.fileProvenance('a.ts')).toEqual([]);
    });
  });
});
