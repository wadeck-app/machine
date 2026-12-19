import { describe, expect, it } from 'vitest';
import { createChromePort, type ChromeLike } from './chromePort.js';

// The failure signals of chrome.runtime.sendMessage are UNVERIFIED (spec section 11): each one the port names is one branch here, so a wrong guess is one line to fix.

const STATUS = { v: 1, paired: true, signOnlyWithExtension: true, unlocked: false, keep: '5', keyId: 'a'.repeat(32), extVersion: '1.0.0' };

function chromeAnswering(answer: (cb: (reply: unknown) => void, runtime: NonNullable<ChromeLike['runtime']>) => void): ChromeLike {
  const runtime: NonNullable<ChromeLike['runtime']> = {
    sendMessage: (_id, _m, cb) => answer(cb, runtime),
  };
  return { runtime };
}
const failing = (message: string): ChromeLike =>
  chromeAnswering((cb, runtime) => {
    runtime.lastError = { message };
    cb(undefined);
    runtime.lastError = undefined;
  });

describe('createChromePort detect()', () => {
  it('present: the status reply is returned', async () => {
    const d = await createChromePort('ext', chromeAnswering((cb) => cb(STATUS))).detect();
    expect(d).toMatchObject({ state: 'present', code: 'ok', status: { extVersion: '1.0.0' } });
  });

  it('no chrome object at all: absent, named', async () => {
    expect(await createChromePort('ext', undefined).detect()).toMatchObject({ state: 'absent', code: 'no-chrome-runtime' });
    expect(await createChromePort('ext', { runtime: {} }).detect()).toMatchObject({ state: 'absent', code: 'no-chrome-runtime' });
  });

  it('"Receiving end does not exist": absent (not installed or disabled)', async () => {
    expect(await createChromePort('ext', failing('Could not establish connection. Receiving end does not exist.')).detect()).toMatchObject({ state: 'absent', code: 'no-extension' });
  });

  it('a lastError about the origin not being allowed: absent, origin-not-allowed', async () => {
    expect(await createChromePort('ext', failing("Extension doesn't allow this origin: not externally connectable")).detect()).toMatchObject({ state: 'absent', code: 'origin-not-allowed' });
  });

  it('any other lastError is UNKNOWN and carries the text of the browser (never taken for absent)', async () => {
    const d = await createChromePort('ext', failing('Something nobody planned for')).detect();
    expect(d).toMatchObject({ state: 'unknown', code: 'chrome-error' });
    expect(d.reason).toContain('Something nobody planned for');
  });

  it('a synchronous throw (bad id) is unknown, with its text', async () => {
    const chromeLike: ChromeLike = { runtime: { sendMessage: () => { throw new Error('Invalid extension id'); } } };
    expect(await createChromePort('ext', chromeLike).detect()).toMatchObject({ state: 'unknown', code: 'chrome-error' });
  });

  it('no reply and no error: unknown bad-reply', async () => {
    expect(await createChromePort('ext', chromeAnswering((cb) => cb(undefined))).detect()).toMatchObject({ state: 'unknown', code: 'bad-reply' });
  });

  it('a reply that is not a status, or another protocol version: unknown, with the fix', async () => {
    expect(await createChromePort('ext', chromeAnswering((cb) => cb({ v: 1, hello: true }))).detect()).toMatchObject({ state: 'unknown', code: 'bad-reply' });
    const d = await createChromePort('ext', chromeAnswering((cb) => cb({ ...STATUS, v: 2 }))).detect();
    expect(d).toMatchObject({ state: 'unknown', code: 'bad-version' });
    expect(d.reason).toMatch(/update the extension/);
  });

  it('an extension that answers a refusal to status (damaged data, a fault) says its own words, not "something this page does not understand"', async () => {
    const d = await createChromePort('ext', chromeAnswering((cb) => cb({ ok: false, code: 'damaged-state', message: "the extension's stored data is damaged (customMinutes: not a list). Fix: open the extension window and press Erase" }))).detect();
    expect(d).toMatchObject({ state: 'unknown', code: 'bad-reply' });
    expect(d.reason).toBe("the extension's stored data is damaged (customMinutes: not a list). Fix: open the extension window and press Erase");
    expect(d.reason).toContain('open the extension window and press Erase');
    expect(d.reason).not.toContain('does not understand');
  });

  it('no answer within the timeout: unknown timeout', async () => {
    const port = createChromePort('ext', chromeAnswering(() => undefined));
    await expect(port.send({ v: 1, type: 'status' }, { timeoutMs: 20 })).rejects.toMatchObject({ code: 'timeout', state: 'unknown' });
  });

  it('no extension id in this build: unknown, loud', async () => {
    expect(await createChromePort(undefined, chromeAnswering((cb) => cb(STATUS))).detect()).toMatchObject({ state: 'unknown', code: 'no-extension-id' });
  });
});

describe('createChromePort detect() and the version', () => {
  it('a status without extVersion (a build older than the version check) is present, not a bad reply: the page then says it is outdated', async () => {
    const { extVersion: _omitted, ...old } = STATUS;
    const d = await createChromePort('ext', chromeAnswering((cb) => cb(old))).detect();
    expect(d).toMatchObject({ state: 'present', code: 'ok' });
    expect(d.status?.extVersion).toBeUndefined();
  });
});
