import { describe, expect, it } from 'vitest';
import { findMsysRewrites, msysRewriteLines } from './msysPathRewrite.js';

describe('findMsysRewrites (Git Bash rewrote a /path argument)', () => {
  it('finds the Git prefix and gives back the path as typed', () => {
    expect(findMsysRewrites('cat C:/Program Files/Git/Users/wadeck/x.txt')).toEqual([
      { found: 'C:/Program Files/Git/Users/wadeck/x.txt', original: '/Users/wadeck/x.txt' },
    ]);
  });
  it('accepts backslashes, any case and the x86 folder', () => {
    expect(findMsysRewrites('type C:\\Program Files\\Git\\tmp\\a')[0]?.original).toBe('/tmp/a');
    expect(findMsysRewrites('ls c:/program files/git/usr/bin')[0]?.original).toBe('/usr/bin');
    expect(findMsysRewrites('ls C:/Program Files (x86)/Git/etc')[0]?.original).toBe('/etc');
  });
  it('finds it after an option equal sign and quotes, and each occurrence', () => {
    const r = findMsysRewrites('tool --out=C:/Program Files/Git/a "C:/Program Files/Git/b"');
    expect(r.map((x) => x.original)).toEqual(['/a', '/b']);
  });
  it('the bare prefix means a lone slash', () => {
    expect(findMsysRewrites('ls C:/Program Files/Git/')[0]?.original).toBe('/');
  });
  it('ignores ordinary text and a real Git path that is not a prefix of an argument', () => {
    expect(findMsysRewrites('ls /Users/wadeck')).toEqual([]);
    expect(findMsysRewrites('ls C:/Program Files/Other/x')).toEqual([]);
    expect(findMsysRewrites('echo notC:/Program Files/Git/x')).toEqual([]);
  });
});

describe('msysRewriteLines', () => {
  const finds = findMsysRewrites('cat C:/Program Files/Git/Users/wadeck/x.txt');
  it('says what happened, why and the exact fixes with the real value', () => {
    const text = msysRewriteLines(finds, 'machine run mac -- cat /Users/wadeck/x.txt').join('\n');
    expect(text).toContain('C:/Program Files/Git/Users/wadeck/x.txt');
    expect(text).toContain('/Users/wadeck/x.txt');
    expect(text).toContain('MSYS_NO_PATHCONV=1 machine run mac -- cat /Users/wadeck/x.txt');
    expect(text).toContain('//Users/wadeck/x.txt');
  });
  it('is empty when nothing was rewritten', () => {
    expect(msysRewriteLines([], 'x')).toEqual([]);
  });
});
