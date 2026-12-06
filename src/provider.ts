import { TraceCLI } from './cli';
import { TraceCliError } from './errors';

/** CLI failures (missing CLI, unsupported command, uninitialized repository) reach the caller. */
function rethrowCliError(error: unknown): void {
  if (error instanceof TraceCliError) throw error;
}

export interface WhyResult {
  found: boolean;
  step?: number;
  confidence?: string;
  sessionId?: string;
  turnId?: string;
  agent?: string;
  timestamp?: number;
  prompt?: string;
  imported?: ImportedAttribution;
}

export interface Session {
  id: string;
  agent: string;
  startedAt: number;
  tokens?: number;
  tokenCount?: number;
  totalTokens?: number;
  tokenUsage?: number;
  tokensIn?: number;
  tokensOut?: number;
}

export interface TraceStatus {
  repo?: string;
  repoName?: string;
  daemonUp?: boolean;
  activeSessions?: number;
  latestStep?: number;
  sizeBytes?: number;
  pendingEvents?: number;
}

export interface Turn {
  id: string;
  step?: number;
  prompt: string;
  toolCalls: number;
  startedAt: number;
  tokensIn?: number;
  tokensOut?: number;
  tokens?: number;
}

export interface TraceMessage {
  role: string;
  agent?: string;
  content: string;
  at: number;
  step?: number;
  sessionId?: string;
}

export interface Checkpoint {
  step: number;
  tag?: string;
  agent?: string;
  prompt?: string;
  reasoning?: string;
  intent?: string;
  toolCalls?: string | number;
  files?: string[];
  symbols?: string[];
  diff?: string;
  truncated?: boolean;
  tokensIn?: number;
  tokensOut?: number;
  totalTokens?: number;
}

export interface TraceStats {
  root?: string;
  sessions: number;
  turns: number;
  keyframes: number;
  ops: number;
  messages: number;
  commits: number;
  agents: Record<string, number>;
  oldestStep?: number;
  newestStep?: number;
  storageBytes: number;
  tokensIn: number;
  tokensOut: number;
}

export interface Repository {
  name: string;
  path: string;
  status?: TraceStatus;
}

interface RecordedLine {
  agent: string;
  sessionId: string;
  timestamp: number;
  step: number;
  confidence: string;
  imported?: never;
}

interface ImportedAttribution {
  contributor: 'ai' | 'human';
  commit: string;
  path: string;
  line: number;
  tool?: string;
  model?: string;
}

export type LineProvenance = { line: number } & (RecordedLine | { imported: ImportedAttribution });

function importedAttribution(result: any): ImportedAttribution | undefined {
  const note = result?.imported;
  const text = (value: unknown, limit: number): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= limit && !/[\p{Cc}\p{Cf}]/u.test(value);
  if ((result?.agent !== 'unknown' && result?.agent !== 'baseline') || result.step || note?.source !== 'git-ai' ||
      (note.contributor !== 'ai' && note.contributor !== 'human') ||
      typeof note.commit !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(note.commit) ||
      !Number.isSafeInteger(note.line) || note.line < 1 || !text(note.path, 4096) || note.path.includes('\\') ||
      note.path.split('/').some((part: string) => !part || part === '.' || part === '..')) return;
  return { contributor: note.contributor, commit: note.commit, path: note.path, line: note.line,
    tool: text(note.tool, 250) ? note.tool : undefined, model: text(note.model, 250) ? note.model : undefined };
}

export function importedAttributionDetails(note: ImportedAttribution): string {
  return ['Git AI note', note.contributor === 'human' ? 'human' : 'AI', note.tool, note.model,
    `${note.path}:${note.line} at ${note.commit.slice(0, 12)}`].filter(Boolean).join(' · ');
}

export class TraceProvider {
  private cli: TraceCLI;

  constructor(cli: TraceCLI, private readonly onBackgroundError?: (error: unknown) => void) {
    this.cli = cli;
  }

  async why(file: string, line: number, includeImported = false): Promise<WhyResult> {
    try {
      const result = await this.cli.why(file, line, includeImported);
      return {
        found: Boolean(result?.step && result.confidence !== 'uncertain'),
        step: result?.step,
        confidence: result?.confidence,
        agent: result?.agent,
        timestamp: result?.time,
        prompt: result?.prompt,
        imported: includeImported ? importedAttribution(result) : undefined,
      };
    } catch (error) {
      rethrowCliError(error);
      return { found: false };
    }
  }

  async sessions(): Promise<Session[]> {
    try {
      const raw = await this.cli.sessions();
      return raw.map((s: any) => {
        const tokensIn = s.tokens_in ?? s.tokensIn ?? s.tokensInbound;
        const tokensOut = s.tokens_out ?? s.tokensOut ?? s.tokensOutbound;
        let total: number | undefined;
        if (s.tokens != null) total = Number(s.tokens);
        else if (s.token_count != null) total = Number(s.token_count);
        else if (s.total_tokens != null) total = Number(s.total_tokens);
        else if (s.tokenCount != null) total = Number(s.tokenCount);
        else if (s.totalTokens != null) total = Number(s.totalTokens);
        else if (s.token_usage != null) total = Number(s.token_usage);
        else if (tokensIn != null || tokensOut != null) total = Number(tokensIn || 0) + Number(tokensOut || 0);
        const session: Session = {
          id: s.id,
          agent: s.agent || 'unknown',
          startedAt: s.started_at || 0,
        };
        if (total != null && !Number.isNaN(total)) {
          session.tokens = total;
          session.tokenCount = total;
          session.totalTokens = total;
          session.tokenUsage = total;
        }
        if (tokensIn != null) session.tokensIn = Number(tokensIn);
        if (tokensOut != null) session.tokensOut = Number(tokensOut);
        return session;
      });
    } catch (error) {
      rethrowCliError(error);
      return [];
    }
  }

  async status(): Promise<TraceStatus> {
    try {
      const fn = (this.cli as any).status;
      if (typeof fn !== 'function') return {};
      const raw = await fn.call(this.cli);
      return {
        repo: raw?.repo,
        repoName: raw?.repo_name,
        daemonUp: raw?.daemon_up,
        activeSessions: raw?.active_sessions,
        latestStep: raw?.latest_step,
        sizeBytes: raw?.size_bytes,
        pendingEvents: raw?.pending_events,
      };
    } catch {
      return {};
    }
  }

  async turns(sessionId: string): Promise<Turn[]> {
    try {
      const raw = await this.cli.turns(sessionId);
      return raw.map((t: any) => ({
        id: t.id,
        step: t.step,
        prompt: t.prompt || '',
        toolCalls: t.tool_calls || 0,
        startedAt: t.started_at || 0,
        tokensIn: t.tokens_in ?? t.tokensIn,
        tokensOut: t.tokens_out ?? t.tokensOut,
        tokens: t.tokens ?? t.token_count ?? t.total_tokens,
      }));
    } catch (error) {
      rethrowCliError(error);
      return [];
    }
  }

  async messages(sessionId?: string, step?: number, limit?: number): Promise<TraceMessage[]> {
    try {
      const raw = await this.cli.messages(sessionId, step, limit);
      return (raw || []).map((m: any) => ({
        role: m.role || 'assistant',
        agent: m.agent,
        content: m.content || '',
        at: m.at || 0,
        step: m.step,
        sessionId: m.session_id || m.sessionId || sessionId,
      }));
    } catch (error) {
      rethrowCliError(error);
      return [];
    }
  }

  async show(step: number): Promise<Checkpoint> {
    try {
      const raw = await this.cli.show(step);
      return this.mapCheckpoint(raw, step);
    } catch (error) {
      rethrowCliError(error);
      return { step };
    }
  }

  async stats(): Promise<TraceStats> {
    try {
      const raw = await this.cli.stats();
      return this.mapStats(raw);
    } catch (error) {
      rethrowCliError(error);
      return { sessions: 0, turns: 0, keyframes: 0, ops: 0, messages: 0, commits: 0, agents: {}, storageBytes: 0, tokensIn: 0, tokensOut: 0 };
    }
  }

  async log(): Promise<any[]> {
    try {
      return await this.cli.log();
    } catch {
      return [];
    }
  }

  async repositories(): Promise<Repository[]> {
    try {
      const status = await this.status();
      if (status.repo) {
        return [{ name: status.repoName || String(status.repo).split('/').pop() || 'repo', path: status.repo, status }];
      }
    } catch {}
    return [];
  }

  async transcript(sessionId?: string, step?: number, limit?: number): Promise<TraceMessage[]> {
    const fn = (this.cli as any).transcript;
    try {
      if (typeof fn === 'function') {
        const raw = await fn.call(this.cli, sessionId, step, limit);
        return (raw || []).map((m: any) => ({
          role: m.role || 'assistant',
          agent: m.agent,
          content: m.content || '',
          at: m.at || 0,
          step: m.step,
          sessionId: m.session_id || m.sessionId || sessionId,
        }));
      }
    } catch {}
    return this.messages(sessionId, step, limit);
  }

  async turn(step: number): Promise<Checkpoint> {
    const fn = (this.cli as any).turn;
    try {
      if (typeof fn === 'function') {
        const raw = await fn.call(this.cli, step);
        return this.mapCheckpoint(raw, step);
      }
    } catch {}
    return this.show(step);
  }

  async checkpoint(step: number): Promise<Checkpoint> {
    const fn = (this.cli as any).checkpoint;
    try {
      if (typeof fn === 'function') {
        const raw = await fn.call(this.cli, step);
        return this.mapCheckpoint(raw, step);
      }
    } catch {}
    return this.show(step);
  }

  private mapCheckpoint(raw: any, step: number): Checkpoint {
    return {
      step: raw?.step ?? step,
      tag: raw?.tag,
      agent: raw?.agent,
      prompt: raw?.prompt,
      reasoning: raw?.reasoning,
      intent: raw?.reasoning || raw?.prompt,
      toolCalls: raw?.tool_calls ?? raw?.toolCalls,
      files: raw?.files,
      symbols: raw?.symbols,
      diff: raw?.diff,
      truncated: raw?.truncated,
      tokensIn: raw?.tokens_in ?? raw?.tokensIn,
      tokensOut: raw?.tokens_out ?? raw?.tokensOut,
      totalTokens: raw?.tokens ?? raw?.total_tokens ?? raw?.totalTokens,
    };
  }

  async dashboard(): Promise<TraceStats> {
    const fn = (this.cli as any).dashboard;
    try {
      if (typeof fn === 'function') {
        const raw = await fn.call(this.cli);
        return this.mapStats(raw);
      }
    } catch {}
    return this.stats();
  }

  private mapStats(raw: any): TraceStats {
    const agents = raw?.agents || {};
    const agentMap: Record<string, number> = {};
    for (const k of Object.keys(agents)) agentMap[k] = Number(agents[k]);
    return {
      root: raw?.root,
      sessions: Number(raw?.sessions || 0),
      turns: Number(raw?.turns || 0),
      keyframes: Number(raw?.keyframes || 0),
      ops: Number(raw?.ops || 0),
      messages: Number(raw?.messages || 0),
      commits: Number(raw?.commits || 0),
      agents: agentMap,
      oldestStep: raw?.oldest_step ?? raw?.oldestStep,
      newestStep: raw?.newest_step ?? raw?.newestStep,
      storageBytes: Number(raw?.storage_bytes ?? raw?.storageBytes ?? 0),
      tokensIn: Number(raw?.tokens_in ?? raw?.tokensIn ?? 0),
      tokensOut: Number(raw?.tokens_out ?? raw?.tokensOut ?? 0),
    };
  }

  async repos(): Promise<Repository[]> {
    const fn = (this.cli as any).repos;
    try {
      if (typeof fn === 'function') {
        const raw = await fn.call(this.cli);
        // if status-like single object
        if (raw && raw.repo) {
          return [{ name: raw.repoName || String(raw.repo).split('/').pop() || 'repo', path: raw.repo, status: raw }];
        }
        if (Array.isArray(raw)) return raw;
      }
    } catch {}
    return this.repositories();
  }

  async fileProvenance(file: string, includeImported = false): Promise<LineProvenance[]> {
    try {
      const lines = await this.cli.blame(file, includeImported);
      return lines.flatMap((line): LineProvenance[] => {
        if (!Number.isSafeInteger(line?.line) || line.line < 1) return [];
        if (line.step > 0 && line.agent && line.confidence !== 'uncertain') {
          return [{ line: line.line, agent: line.agent, sessionId: line.session_id || '',
            timestamp: line.time || 0, step: line.step, confidence: line.confidence }];
        }
        const imported = includeImported ? importedAttribution(line) : undefined;
        return imported ? [{ line: line.line, imported }] : [];
      });
    } catch (error) {
      this.onBackgroundError?.(error);
      return [];
    }
  }

  previewRestore(step: number): Promise<string[]> {
    return this.cli.previewRestore(step);
  }
}
