import { describe, expect, it } from 'vitest';
import { findCompanion, installDirectories, resolveCli, type DiscoveryHost } from '../src/discovery';

function host(platform: NodeJS.Platform, files: string[], env: NodeJS.ProcessEnv = {}, home = '/home/dev'): DiscoveryHost & { checked: string[] } {
  const checked: string[] = [];
  return {
    platform, env, home, checked,
    isExecutable(file: string) {
      checked.push(file);
      return files.includes(file);
    },
  };
}

describe('CLI discovery', () => {
  it('prefers PATH and skips relative PATH entries', () => {
    const h = host('linux', ['bin/trace', '/usr/bin/trace', '/home/dev/.local/bin/trace'], { PATH: ['', '.', 'bin', '/usr/bin'].join(':') });
    expect(resolveCli(undefined, h)).toEqual({ path: '/usr/bin/trace', source: 'path' });
    expect(h.checked).not.toContain('bin/trace');
    expect(h.checked.some(file => !file.startsWith('/'))).toBe(false);
  });

  it('falls back to ~/.local/bin when PATH does not contain trace', () => {
    const h = host('linux', ['/home/dev/.local/bin/trace'], { PATH: '/usr/bin:/bin' });
    expect(resolveCli('', h)).toEqual({ path: '/home/dev/.local/bin/trace', source: 'install-dir' });
  });

  it('searches the Homebrew prefixes on macOS', () => {
    const h = host('darwin', ['/opt/homebrew/bin/trace'], { PATH: '/usr/bin' });
    expect(resolveCli(undefined, h)).toEqual({ path: '/opt/homebrew/bin/trace', source: 'install-dir' });
    expect(installDirectories(h)).toEqual(['/home/dev/.local/bin', '/opt/homebrew/bin', '/usr/local/bin']);
    expect(installDirectories(host('linux', []))).toContain('/home/linuxbrew/.linuxbrew/bin');
  });

  it('treats the old default "trace" as automatic discovery', () => {
    const h = host('linux', ['/usr/local/bin/trace'], { PATH: '' });
    expect(resolveCli('trace', h)).toEqual({ path: '/usr/local/bin/trace', source: 'install-dir' });
  });

  it('uses an absolute or home-relative setting as given', () => {
    const h = host('linux', ['/opt/trace/trace', '/home/dev/tools/trace'], { PATH: '/usr/bin' });
    expect(resolveCli('/opt/trace/trace', h)).toEqual({ path: '/opt/trace/trace', source: 'setting' });
    expect(resolveCli('~/tools/trace', h)).toEqual({ path: '/home/dev/tools/trace', source: 'setting' });
  });

  it('refuses relative paths that would resolve inside the repository', () => {
    const h = host('linux', ['./bin/trace'], { PATH: '/usr/bin' });
    const result = resolveCli('./bin/trace', h);
    expect(result).toMatchObject({ invalidSetting: true });
    expect('error' in result && result.error).toMatch(/absolute path/);
    expect(h.checked).toEqual([]);
  });

  it('reports a missing configured executable without falling back', () => {
    const h = host('linux', ['/usr/bin/trace'], { PATH: '/usr/bin' });
    expect(resolveCli('/missing/trace', h)).toMatchObject({ invalidSetting: true, searched: ['/missing/trace'] });
  });

  it('lists every searched directory when nothing is found', () => {
    const h = host('linux', [], { PATH: '/usr/bin' });
    const result = resolveCli(undefined, h);
    expect(result).toMatchObject({ searched: ['/usr/bin', '/home/dev/.local/bin', '/home/linuxbrew/.linuxbrew/bin', '/usr/local/bin'] });
  });

  it('looks for trace.exe on Windows and in the installer directory', () => {
    const local = 'C:\\Users\\dev\\AppData\\Local';
    const installed = `${local}\\Programs\\Trace\\bin\\trace.exe`;
    const h = host('win32', [installed, 'C:\\tools\\trace.cmd'], { Path: 'C:\\tools;.\\bin', LOCALAPPDATA: local }, 'C:\\Users\\dev');
    expect(resolveCli(undefined, h)).toEqual({ path: installed, source: 'install-dir' });
    expect(h.checked).not.toContain('C:\\tools\\trace.cmd');
    expect(h.checked.some(file => file.startsWith('.'))).toBe(false);
  });

  it('finds companions next to the resolved CLI first', () => {
    const h = host('linux', ['/opt/trace/trace-brain', '/usr/bin/trace-brain'], { PATH: '/usr/bin' });
    expect(findCompanion('trace-brain', '/opt/trace/trace', h)).toBe('/opt/trace/trace-brain');
    expect(findCompanion('trace-brain', undefined, h)).toBe('/usr/bin/trace-brain');
    expect(findCompanion('trace-graph', '/opt/trace/trace', h)).toBeUndefined();
  });
});
