import { accessSync, constants, statSync } from 'fs';
import { homedir } from 'os';
import * as path from 'path';

/** The host facts that CLI discovery depends on. Tests pass their own. */
export interface DiscoveryHost {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
  isExecutable(file: string): boolean;
}

export type CliResolution =
  | { path: string; source: 'setting' | 'path' | 'install-dir' }
  | { error: string; searched: string[]; invalidSetting?: boolean };

export function defaultHost(): DiscoveryHost {
  return {
    platform: process.platform,
    env: process.env,
    home: homedir(),
    isExecutable(file: string) {
      try {
        if (!statSync(file).isFile()) return false;
        if (process.platform !== 'win32') accessSync(file, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    },
  };
}

function pathApi(host: DiscoveryHost): typeof path.posix {
  return host.platform === 'win32' ? path.win32 : path.posix;
}

/**
 * Directories that Trace installers and package managers use. They are searched after PATH
 * because editors started from a desktop launcher often do not inherit the login shell's PATH.
 */
export function installDirectories(host: DiscoveryHost): string[] {
  const p = pathApi(host);
  if (host.platform === 'win32') {
    const local = host.env.LOCALAPPDATA;
    return local && p.isAbsolute(local) ? [p.join(local, 'Programs', 'Trace', 'bin')] : [];
  }
  const dirs = [p.join(host.home, '.local', 'bin')];
  if (host.platform === 'darwin') dirs.push('/opt/homebrew/bin', '/usr/local/bin');
  else dirs.push('/home/linuxbrew/.linuxbrew/bin', '/usr/local/bin');
  return dirs;
}

/** Windows can only start .exe and .com files without a shell. */
function executableNames(name: string, host: DiscoveryHost): string[] {
  if (host.platform !== 'win32') return [name];
  if (/\.(exe|com)$/i.test(name)) return [name];
  return [`${name}.exe`, `${name}.com`];
}

/**
 * Finds a bare executable name in absolute PATH entries and then in the install directories.
 * Relative PATH entries and the current directory are skipped so that a repository can never
 * supply the binary.
 */
export function findExecutable(name: string, host: DiscoveryHost, extraDirs: string[] = []):
    { path: string; source: 'path' | 'install-dir' } | { searched: string[] } {
  const p = pathApi(host);
  const pathVar = host.platform === 'win32' ? (host.env.Path ?? host.env.PATH ?? host.env.path) : host.env.PATH;
  const pathDirs = (pathVar ?? '').split(p.delimiter).map(dir => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter(dir => dir && p.isAbsolute(dir));
  const searched: string[] = [];
  const seen = new Set<string>();
  const groups: Array<['path' | 'install-dir', string[]]> = [['path', pathDirs], ['install-dir', [...extraDirs, ...installDirectories(host)]]];
  for (const [source, dirs] of groups) {
    for (const dir of dirs) {
      const key = host.platform === 'win32' ? dir.toLowerCase() : dir;
      if (seen.has(key)) continue;
      seen.add(key);
      searched.push(dir);
      for (const file of executableNames(name, host)) {
        const candidate = p.join(dir, file);
        if (host.isExecutable(candidate)) return { path: candidate, source };
      }
    }
  }
  return { searched };
}

/** Accepts an absolute path, a path under ~, or a bare command name. */
export function resolveCli(setting: string | undefined, host: DiscoveryHost): CliResolution {
  const p = pathApi(host);
  const value = (setting ?? '').trim();
  if (value && value !== 'trace') {
    let candidate = value;
    if (candidate === '~' || candidate.startsWith('~/') || (host.platform === 'win32' && candidate.startsWith('~\\'))) {
      candidate = p.join(host.home, candidate.slice(1));
    }
    if (p.isAbsolute(candidate)) {
      if (host.isExecutable(candidate)) return { path: candidate, source: 'setting' };
      return { error: `trace.cliPath points to "${value}", which is not an executable file.`, searched: [candidate], invalidSetting: true };
    }
    if (/[\\/]/.test(candidate)) {
      return { error: `trace.cliPath must be an absolute path or a command name, not the relative path "${value}".`, searched: [], invalidSetting: true };
    }
    const found = findExecutable(candidate, host);
    if ('path' in found) return found;
    return { error: `Could not find "${value}" from trace.cliPath on PATH or in the usual install directories.`, searched: found.searched, invalidSetting: true };
  }
  const found = findExecutable('trace', host);
  if ('path' in found) return found;
  return { error: 'Could not find the trace CLI on PATH or in the usual install directories.', searched: found.searched };
}

/** Companion executables such as trace-brain are preferred next to the resolved trace binary. */
export function findCompanion(name: string, cliPath: string | undefined, host: DiscoveryHost): string | undefined {
  const extra = cliPath ? [pathApi(host).dirname(cliPath)] : [];
  const p = pathApi(host);
  for (const dir of extra) {
    for (const file of executableNames(name, host)) {
      const candidate = p.join(dir, file);
      if (host.isExecutable(candidate)) return candidate;
    }
  }
  const found = findExecutable(name, host);
  return 'path' in found ? found.path : undefined;
}
