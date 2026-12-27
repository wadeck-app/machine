import { build } from 'esbuild';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { CORE_TARGET, LOCK_STATE_TARGET } from './internalCalls.js';
import { ICONS } from './manifest.js';
import { LOCKED_ICONS } from './lockIcon.js';

// The REAL bundle of the service worker against a fake `chrome`: the toolbar icon and tooltip follow the lock state (spec 17.8).
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ID = 'abcdefghijklmnopabcdefghijklmnop';
const OWN = { id: ID, url: `chrome-extension://${ID}/offscreen.html` };
const VERSION = '2026.12.19-415-06297457';

type Listener = (message: unknown, sender: unknown, sendResponse: (reply: unknown) => void) => boolean | void;
const flush = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 5));

async function load(options: { viewReply?: unknown; setIconFails?: boolean } = {}) {
  const out = await build({ entryPoints: [join(root, 'src/glue/sw.ts')], bundle: true, write: false, format: 'iife', platform: 'browser', resolveExtensions: ['.ts', '.js'], logLevel: 'silent' });
  const listeners: Listener[] = [];
  const icons: unknown[] = [];
  const titles: string[] = [];
  const errors: string[] = [];
  const sent: unknown[] = [];
  const chrome = {
    runtime: {
      id: ID,
      getManifest: () => ({ version: '2026.1219.415.1', version_name: VERSION }),
      getContexts: async () => [{}],
      sendMessage: async (m: unknown) => {
        sent.push(m);
        return options.viewReply;
      },
      onMessage: { addListener: (l: Listener) => listeners.push(l) },
      onMessageExternal: { addListener: () => {} },
    },
    offscreen: { createDocument: async () => {} },
    storage: { local: { get: async () => ({}), set: async () => {} } },
    action: {
      openPopup: async () => {},
      setBadgeText: async () => {},
      setIcon: async (d: unknown) => {
        if (options.setIconFails) {
          throw new Error('boom');
        }
        icons.push(d);
      },
      setTitle: async (d: { title: string }) => {
        titles.push(d.title);
      },
    },
  };
  runInNewContext(out.outputFiles[0]!.text, { chrome, setTimeout, clearTimeout, setInterval, clearInterval, console: { error: (m: string) => errors.push(String(m)), log: () => {} } });
  await flush();
  const tell = (sender: unknown, message: unknown) =>
    Promise.race([
      new Promise(resolve => {
        listeners[0]!(message, sender, resolve);
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('the worker never answered')), 1000)),
    ]);
  return { icons, titles, errors, sent, tell };
}

describe('the toolbar icon in the service worker', () => {
  it('at start it asks the key holder and shows what it answers (unlocked)', async () => {
    const w = await load({ viewReply: { unlocked: true } });
    expect(w.sent).toContainEqual({ target: CORE_TARGET, op: 'view' });
    expect(w.icons).toEqual([{ path: ICONS }]);
    expect(w.titles).toEqual([`Machine signer ${VERSION}: unlocked`]);
  });

  it('at start with a locked holder it shows the grey icon', async () => {
    const w = await load({ viewReply: { unlocked: false } });
    expect(w.icons).toEqual([{ path: LOCKED_ICONS }]);
    expect(w.titles).toEqual([`Machine signer ${VERSION}: locked`]);
  });

  it('at start with no usable answer it shows locked AND says why on the console', async () => {
    const w = await load({ viewReply: undefined });
    expect(w.icons).toEqual([{ path: LOCKED_ICONS }]);
    expect(w.errors.join('\n')).toMatch(/lock state/);
  });

  it('a lock state message of the offscreen document changes the icon and the tooltip', async () => {
    const w = await load({ viewReply: { unlocked: false } });
    expect(await w.tell(OWN, { target: LOCK_STATE_TARGET, unlocked: true })).toEqual({ ok: true });
    expect(w.icons.at(-1)).toEqual({ path: ICONS });
    expect(w.titles.at(-1)).toBe(`Machine signer ${VERSION}: unlocked`);
    await w.tell(OWN, { target: LOCK_STATE_TARGET, unlocked: false });
    expect(w.icons.at(-1)).toEqual({ path: LOCKED_ICONS });
    expect(w.titles.at(-1)).toBe(`Machine signer ${VERSION}: locked`);
  });

  it('refuses a lock state from another sender or with a bad value, and changes nothing', async () => {
    const w = await load({ viewReply: { unlocked: false } });
    const before = w.icons.length;
    expect(await w.tell({ id: 'other', url: 'https://x.test/' }, { target: LOCK_STATE_TARGET, unlocked: true })).toMatchObject({ ok: false });
    expect(await w.tell(OWN, { target: LOCK_STATE_TARGET, unlocked: 'yes' })).toMatchObject({ ok: false, message: expect.stringMatching(/boolean/) });
    expect(w.icons).toHaveLength(before);
  });

  it('a setIcon failure is loud (console error with the cause) and the answer says so', async () => {
    const w = await load({ viewReply: { unlocked: false }, setIconFails: true });
    expect(w.errors.join('\n')).toMatch(/toolbar icon.*boom/);
    expect(await w.tell(OWN, { target: LOCK_STATE_TARGET, unlocked: true })).toMatchObject({ ok: false, message: expect.stringMatching(/boom/) });
  });
});
