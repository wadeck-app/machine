import { describe, expect, it } from 'vitest';
import { CORE_TARGET } from './internalCalls.js';
import { callWithEnsure, handleExternalAtWorker, handleInternalAtOffscreen } from './routers.js';
import type { SignerCore } from './signerCore.js';
import { StoredStateError } from './storedState.js';

const ID = 'abcdefghijklmnopabcdefghijklmnop';

describe('the service worker: a stateless router for pages', () => {
  it('makes sure the offscreen document exists, then forwards the sender the BROWSER described and the message untouched', async () => {
    const order: string[] = [];
    const forwarded: unknown[] = [];
    const reply = await handleExternalAtWorker(
      { origin: 'http://localhost:5173', frameId: 0, id: 'ignored-by-gate', url: 'http://localhost:5173/x', tab: { evil: 1 } } as never,
      { v: 1, type: 'status', origin: 'http://evil' },
      {
        ensureOffscreen: async () => void order.push('ensure'),
        forward: async call => {
          order.push('forward');
          forwarded.push(call);
          return { ok: 'reply' };
        },
      },
    );
    expect(order).toEqual(['ensure', 'forward']);
    expect(reply).toEqual({ ok: 'reply' });
    expect(forwarded).toEqual([{ target: CORE_TARGET, op: 'external', sender: { id: 'ignored-by-gate', origin: 'http://localhost:5173', url: 'http://localhost:5173/x', frameId: 0 }, message: { v: 1, type: 'status', origin: 'http://evil' } }]);
  });

  it('says loudly that the signer is not reachable when the offscreen document cannot be made', async () => {
    const reply = (await handleExternalAtWorker({ origin: 'http://localhost:5173', frameId: 0 }, { v: 1, type: 'status' }, {
      ensureOffscreen: async () => {
        throw new Error('Only a single offscreen document may be created');
      },
      forward: async () => ({}),
    })) as { ok: boolean; code: string; message: string };
    expect(reply).toMatchObject({ ok: false, code: 'internal' });
    expect(reply.message).toMatch(/Reload the extension at chrome:\/\/extensions\.$/);
    expect(reply.message).toMatch(/^Key holder not running \(/);
    expect(reply.message.split(/\s+/).length).toBeLessThanOrEqual(24);
    expect(reply.message).toMatch(/single offscreen/);
  });

  it('says the same when the document does not answer', async () => {
    const reply = (await handleExternalAtWorker({ origin: 'http://localhost:5173', frameId: 0 }, { v: 1, type: 'status' }, {
      ensureOffscreen: async () => {},
      forward: async () => {
        throw new Error('Could not establish connection');
      },
    })) as { ok: boolean; code: string };
    expect(reply).toMatchObject({ ok: false, code: 'internal' });
  });
});

describe('the offscreen document: who may call the core', () => {
  const core = { lockNow: async () => ({ ok: true }) } as unknown as SignerCore;
  const call = { target: CORE_TARGET, op: 'lockNow' };

  it('answers pages of this extension', async () => {
    const r = await handleInternalAtOffscreen(core, { id: ID, url: `chrome-extension://${ID}/popup.html` }, ID, call);
    expect(r).toEqual({ handled: true, reply: { ok: true } });
  });

  it('ignores a message that is not for the core (another listener may answer it)', async () => {
    expect(await handleInternalAtOffscreen(core, { id: ID, url: `chrome-extension://${ID}/popup.html` }, ID, { target: 'something-else' })).toEqual({ handled: false });
  });

  it('refuses a sender that is not a page of this extension, whatever it asks', async () => {
    const r = await handleInternalAtOffscreen(core, { url: 'http://localhost:5173/' }, ID, call);
    expect(r).toMatchObject({ handled: true, reply: { ok: false, code: 'origin-not-allowed' } });
  });

  it('refuses a malformed call of the extension itself, loudly', async () => {
    const r = await handleInternalAtOffscreen(core, { id: ID, url: `chrome-extension://${ID}/popup.html` }, ID, { target: CORE_TARGET, op: 'nope' });
    expect(r).toMatchObject({ handled: true, reply: { ok: false, code: 'bad-request' } });
  });
});

describe('the offscreen document: a failure of the core is an answer, never a closed channel', () => {
  const sender = { id: ID, url: `chrome-extension://${ID}/popup.html` };

  it('damaged stored data reaches the popup as damaged-state, with the message that names the field and the fix', async () => {
    const core = {
      view: async () => {
        throw new StoredStateError('customMinutes', 'not a list');
      },
    } as unknown as SignerCore;
    const r = await handleInternalAtOffscreen(core, sender, ID, { target: CORE_TARGET, op: 'view' });
    expect(r).toMatchObject({ handled: true, reply: { ok: false, code: 'damaged-state' } });
    expect((r as { reply: { message: string } }).reply.message).toMatch(/customMinutes.*Erase the extension's data/s);
  });

  it('any other failure is internal, with its message', async () => {
    const core = {
      view: async () => {
        throw new Error('storage unavailable');
      },
    } as unknown as SignerCore;
    expect(await handleInternalAtOffscreen(core, sender, ID, { target: CORE_TARGET, op: 'view' })).toMatchObject({ handled: true, reply: { ok: false, code: 'internal', message: 'storage unavailable' } });
  });
});

describe('callWithEnsure: the popup opened before any page asked', () => {
  const none = () => new Error('Could not establish connection. Receiving end does not exist.');

  it('creates the document once and repeats the call when nobody listens', async () => {
    let up = false;
    const reply = await callWithEnsure(async () => { if (!up) throw none(); return 'view'; }, async () => { up = true; });
    expect(reply).toBe('view');
  });

  it('does not ensure when the call works, nor hide another failure', async () => {
    let ensured = 0;
    await expect(callWithEnsure(async () => 'ok', async () => void ensured++)).resolves.toBe('ok');
    await expect(callWithEnsure(async () => { throw new Error('other'); }, async () => void ensured++)).rejects.toThrow('other');
    expect(ensured).toBe(0);
  });

  // Proven in Chrome 158 (#356): the worker has an onMessage listener, so with no offscreen document the send RESOLVES undefined instead of throwing.
  it('also creates the document and repeats the call when the first send resolves undefined (the worker listens, the key holder does not exist yet)', async () => {
    let up = false;
    const reply = await callWithEnsure(async () => (up ? 'view' : undefined), async () => { up = true; });
    expect(reply).toBe('view');
  });

  it('gives undefined as it is when the second send still resolves undefined (no loop)', async () => {
    let sends = 0;
    await expect(callWithEnsure(async () => { sends++; return undefined; }, async () => {})).resolves.toBeUndefined();
    expect(sends).toBe(2);
  });

  it('gives the second failure as it is (no loop)', async () => {
    let sends = 0;
    await expect(callWithEnsure(async () => { sends++; throw none(); }, async () => {})).rejects.toThrow(/Receiving end/);
    expect(sends).toBe(2);
  });
});
