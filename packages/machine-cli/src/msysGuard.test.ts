import { describe, expect, it } from 'vitest';
import { MSYS_ACK_FLAG, msysGuard } from './msysGuard.js';

const TEXT = 'cat C:/Program Files/Git/Users/wadeck/x.txt';

describe('msysGuard', () => {
  it('does nothing for a clean command', () => {
    expect(msysGuard('cat /Users/wadeck/x.txt', { verb: 'run', reference: 'mac', acknowledged: false })).toEqual({ kind: 'ok' });
  });
  it('run only warns, with the retry command holding the original path', () => {
    const r = msysGuard(TEXT, { verb: 'run', reference: 'mac', acknowledged: false });
    expect(r.kind).toBe('warn');
    if (r.kind !== 'warn') {
      return;
    }
    expect(r.text).toMatch(/^\[warn\] /);
    expect(r.text).toContain('MSYS_NO_PATHCONV=1 machine run mac -- cat /Users/wadeck/x.txt');
  });
  it('allow refuses, naming the fix and the flag that signs it anyway', () => {
    const r = msysGuard(TEXT, { verb: 'allow', reference: 'mac', acknowledged: false });
    expect(r.kind).toBe('refuse');
    if (r.kind !== 'refuse') {
      return;
    }
    expect(r.cause).toContain('Nothing was signed');
    expect(r.cause).toContain('C:/Program Files/Git/Users/wadeck/x.txt');
    expect(r.fix).toBe('MSYS_NO_PATHCONV=1 machine admin allow mac -- cat /Users/wadeck/x.txt');
    expect(MSYS_ACK_FLAG).toBe('--allow-msys-paths');
    expect(r.cause).toContain(`add ${MSYS_ACK_FLAG}`);
    expect(r.cause).not.toContain('MACHINE_ALLOW_MSYS_PATHS');
  });
  it('allow acknowledged is only a warning', () => {
    expect(msysGuard(TEXT, { verb: 'allow', reference: 'mac', acknowledged: true }).kind).toBe('warn');
  });
  it.each([
    ['block', 'machine admin block mac -- cat /Users/wadeck/x.txt'],
    ['policy-allow', 'machine policy allow -- cat /Users/wadeck/x.txt'],
    ['policy-block', 'machine policy block -- cat /Users/wadeck/x.txt'],
  ] as const)('%s refuses like allow, with its own retry command', (verb, retry) => {
    const r = msysGuard(TEXT, { verb, reference: 'mac', acknowledged: false });
    expect(r.kind).toBe('refuse');
    if (r.kind !== 'refuse') {
      return;
    }
    expect(r.fix).toBe(`MSYS_NO_PATHCONV=1 ${retry}`);
    expect(r.cause).toContain(MSYS_ACK_FLAG);
    expect(msysGuard(TEXT, { verb, reference: 'mac', acknowledged: true }).kind).toBe('warn');
  });
  it('batch-allow refuses a manifest entry and names the entry to correct', () => {
    const r = msysGuard(TEXT, { verb: 'batch-allow', reference: 'mac', acknowledged: false });
    expect(r.kind).toBe('refuse');
    if (r.kind !== 'refuse') {
      return;
    }
    expect(r.cause).toContain('Nothing was sent');
    expect(r.fix).toContain('manifest');
    expect(r.fix).toContain('/Users/wadeck/x.txt');
    expect(msysGuard(TEXT, { verb: 'batch-allow', reference: 'mac', acknowledged: true }).kind).toBe('warn');
  });
  it('allow-set has no command to retype: the fix names the real path and the way to refuse the set', () => {
    const r = msysGuard(TEXT, { verb: 'allow-set', reference: 'mac 1a2b3c4d', acknowledged: false });
    expect(r.kind).toBe('refuse');
    if (r.kind !== 'refuse') {
      return;
    }
    expect(r.fix).toContain('machine admin allow-set mac 1a2b3c4d --deny');
    expect(r.fix).toContain('/Users/wadeck/x.txt');
    expect(r.cause).toContain(MSYS_ACK_FLAG);
  });
});
