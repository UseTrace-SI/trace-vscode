/**
 * Checks whether the installed Trace CLI supports a command before the extension runs it.
 *
 * A CLI that prints a "capabilities" list from `trace version --json` is trusted for the
 * command paths it lists. Older CLIs are probed with `trace <command> --help`, which every
 * released CLI supports. Results are cached per CLI binary for the session.
 */

export interface ProbeResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs the CLI with the given arguments and never rejects for a non-zero exit. */
export type ProbeRunner = (args: string[]) => Promise<ProbeResult>;

export interface Requirement {
  /** Subcommand path, for example ['review', 'source']. */
  command: string[];
  /** Long flags without values, for example ['--with-imported']. */
  flags: string[];
}

/** Commands with subcommands that the extension calls. Everything else is a one-word command. */
const nestedCommands = new Set(['review source', 'review github-request', 'daemon start', 'daemon stop']);
/** Persistent root flags present in every released CLI. */
const globalFlags = new Set(['--json', '--repo', '--help']);

/** Derives the command path and the long flags used by an argument list. */
export function requirementFor(args: readonly string[]): Requirement | undefined {
  const end = args.indexOf('--');
  const head = end === -1 ? args : args.slice(0, end);
  const words: string[] = [];
  let i = 0;
  // Skip global flags that come before the command.
  while (i < head.length && head[i].startsWith('-')) {
    i += head[i] === '--repo' ? 2 : 1;
  }
  if (i >= head.length) return undefined;
  words.push(head[i]);
  if (i + 1 < head.length && nestedCommands.has(`${head[i]} ${head[i + 1]}`)) words.push(head[i + 1]);
  const flags = new Set<string>();
  for (let j = i + words.length; j < head.length; j++) {
    const arg = head[j];
    if (!arg.startsWith('--') || arg === '--') continue;
    const name = arg.split('=', 1)[0];
    if (!globalFlags.has(name)) flags.add(name);
  }
  return { command: words, flags: [...flags].sort() };
}

export function describeRequirement(requirement: Requirement): string {
  return ['trace', ...requirement.command, ...requirement.flags].join(' ');
}

export interface VersionInfo {
  version?: string;
  capabilities?: string[];
  editorProtocol?: number;
}

export function parseVersion(stdout: string): VersionInfo {
  try {
    const parsed = JSON.parse(stdout);
    if (!parsed || typeof parsed !== 'object') return {};
    const info: VersionInfo = {};
    if (typeof parsed.version === 'string' && parsed.version.length <= 100) info.version = parsed.version;
    if (Array.isArray(parsed.capabilities) && parsed.capabilities.every((c: unknown) => typeof c === 'string')) {
      const normalized = (parsed.capabilities as string[]).map(c => c.trim().replace(/^trace\s+/, '').replace(/\s+/g, ' '));
      // Treat a list that omits `why`, which every CLI has, as a format we do not understand.
      if (normalized.includes('why')) info.capabilities = normalized;
    }
    if (Number.isSafeInteger(parsed.editor_protocol)) info.editorProtocol = parsed.editor_protocol;
    return info;
  } catch {
    return {};
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** True when cobra's help output documents exactly this command (not a parent command). */
export function helpShowsCommand(help: string, command: string[]): boolean {
  const usage = new RegExp(`^\\s*trace ${command.map(escapeRegExp).join(' ')}(?=\\s|$)`, 'm');
  return usage.test(help);
}

export function helpShowsFlag(help: string, flag: string): boolean {
  return new RegExp(`(^|[\\s,])${escapeRegExp(flag)}(?=[\\s=]|$)`, 'm').test(help);
}

export type Support = { supported: true } | { supported: false; missing: string } | { supported: 'unknown'; reason: string };

export class CapabilityProbe {
  private version?: Promise<VersionInfo>;
  private readonly help = new Map<string, Promise<ProbeResult | undefined>>();

  constructor(private readonly run: ProbeRunner) {}

  versionInfo(): Promise<VersionInfo> {
    this.version ??= this.run(['version', '--json']).then(
      result => (result.code === 0 ? parseVersion(result.stdout) : {}),
      () => ({}),
    );
    return this.version;
  }

  private helpFor(command: string[]): Promise<ProbeResult | undefined> {
    const key = command.join(' ');
    let pending = this.help.get(key);
    if (!pending) {
      pending = this.run([...command, '--help']).catch(() => undefined);
      this.help.set(key, pending);
    }
    return pending;
  }

  async check(requirement: Requirement): Promise<Support> {
    const info = await this.versionInfo();
    const path = requirement.command.join(' ');
    let flags = requirement.flags;
    if (info.capabilities) {
      if (!info.capabilities.includes(path)) return { supported: false, missing: `trace ${path}` };
      flags = flags.filter(flag => !info.capabilities!.includes(`${path} ${flag}`));
      if (!flags.length) return { supported: true };
    }
    const help = await this.helpFor(requirement.command);
    if (!help) return { supported: 'unknown', reason: `could not run trace ${path} --help` };
    const text = `${help.stdout}\n${help.stderr}`;
    if (help.code !== 0 || !helpShowsCommand(help.stdout, requirement.command)) {
      if (/unknown command/i.test(text) || help.code === 0) return { supported: false, missing: `trace ${path}` };
      return { supported: 'unknown', reason: `trace ${path} --help exited with ${help.code}` };
    }
    const missing = flags.find(flag => !helpShowsFlag(help.stdout, flag));
    if (missing) return { supported: false, missing: `trace ${path} ${missing}` };
    return { supported: true };
  }
}
