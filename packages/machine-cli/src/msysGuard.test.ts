import { describe, expect, it } from 'vitest';
import { MSYS_ACK_ENV, msysGuard } from './msysGuard.js';

const TEXT = 'cat C:/Program Files/Git/Users/wadeck/x.txt';

describe('msysGuard', () => {
  it('does nothing for a clean command', () => {
    expect(msysGuard('cat /Users/wadeck/x.txt', { verb: 'run', reference: 'mac', acknowledged: false })).toEqual({ kind: 'ok' });
  });
  it('run only warns, with the retry command holding the original path', () => {
    const r = msysGuard(TEXT, { verb: 'run', reference: 'mac', acknowledged: false });
    expect(r.kind).toBe('warn');
    if (r.kind !== 'warn') return;
    expect(r.text).toMatch(/^\[warn\] /);
    expect(r.text).toContain('MSYS_NO_PATHCONV=1 machine run mac -- cat /Users/wadeck/x.txt');
  });
  it('allow refuses, naming the fix and the way to sign it anyway', () => {
    const r = msysGuard(TEXT, { verb: 'allow', reference: 'mac', acknowledged: false });
    expect(r.kind).toBe('refuse');
    if (r.kind !== 'refuse') return;
    expect(r.cause).toContain('Nothing was signed');
    expect(r.cause).toContain('C:/Program Files/Git/Users/wadeck/x.txt');
    expect(r.fix).toBe('MSYS_NO_PATHCONV=1 machine admin allow mac -- cat /Users/wadeck/x.txt');
    expect(r.cause).toContain(`${MSYS_ACK_ENV}=1`);
  });
  it('allow acknowledged is only a warning', () => {
    expect(msysGuard(TEXT, { verb: 'allow', reference: 'mac', acknowledged: true }).kind).toBe('warn');
  });
});
