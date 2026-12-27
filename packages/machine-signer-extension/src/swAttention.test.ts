import { build } from 'esbuild';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { ATTENTION_TARGET } from './internalCalls.js';

// The REAL bundle of the service worker against a fake `chrome`: a request from a page must put the signing window in front of the human by itself (spec 18.1).
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ID = 'abcdefghijklmnopabcdefghijklmnop';
const OWN = { id: ID, url: `chrome-extension://${ID}/offscreen.html` };
const POPUP_URL = `chrome-extension://${ID}/popup.html`;

type Listener = (message: unknown, sender: unknown, sendResponse: (reply: unknown) => void) => boolean | void;
const flush = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 5));

async function load(options: { popupOpen?: boolean; openPopup?: 'ok' | 'fail'; createWindow?: 'ok' | 'fail' } = {}) {
  const out = await build({ entryPoints: [join(root, 'src/glue/sw.ts')], bundle: true, write: false, format: 'iife', platform: 'browser', resolveExtensions: ['.ts', '.js'], logLevel: 'silent' });
  const listeners: Listener[] = [];
  const badges: string[] = [];
  const windows: unknown[] = [];
  const errors: string[] = [];
  const calls = { openPopup: 0 };
  const chrome = {
    runtime: {
      id: ID,
      getManifest: () => ({ version: '1.1.1', version_name: 'x' }),
      getURL: (path: string) => `chrome-extension://${ID}/${path}`,
      getContexts: async (filter: { contextTypes: string[] }) => (filter.contextTypes.includes('POPUP') ? (options.popupOpen === true ? [{ contextType: 'POPUP', documentUrl: POPUP_URL }] : []) : [{}]),
      sendMessage: async () => ({ unlocked: false }),
      onMessage: { addListener: (l: Listener) => listeners.push(l) },
      onMessageExternal: { addListener: () => {} },
    },
    offscreen: { createDocument: async () => {} },
    storage: { local: { get: async () => ({}), set: async () => {} } },
    windows: {
      create: async (d: unknown) => {
        windows.push(d);
        if (options.createWindow === 'fail') {
          throw new Error('no window allowed');
        }
        return { id: 7 };
      },
    },
    action: {
      openPopup: async () => {
        calls.openPopup++;
        if (options.openPopup === 'fail') {
          throw new Error('Failed to open popup.');
        }
      },
      setBadgeText: async (d: { text: string }) => {
        badges.push(d.text);
      },
      setIcon: async () => {},
      setTitle: async () => {},
    },
  };
  runInNewContext(out.outputFiles[0]!.text, { chrome, setTimeout, clearTimeout, setInterval, clearInterval, console: { error: (m: string) => errors.push(String(m)), log: () => {} } });
  await flush();
  const tell = (message: unknown) =>
    Promise.race([
      new Promise(resolve => {
        listeners[0]!(message, OWN, resolve);
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('the worker never answered')), 1000)),
    ]);
  return { badges, windows, errors, calls, tell };
}

describe('a request puts the signing window in front of the human', () => {
  it('opens the toolbar popup and clears the badge', async () => {
    const w = await load();
    expect(await w.tell({ target: ATTENTION_TARGET, op: 'open' })).toEqual({ ok: true });
    expect(w.calls.openPopup).toBe(1);
    expect(w.windows).toEqual([]);
    expect(w.badges.at(-1)).toBe('');
  });

  it('when the toolbar popup is refused, opens the same page in a small window by itself', async () => {
    const w = await load({ openPopup: 'fail' });
    expect(await w.tell({ target: ATTENTION_TARGET, op: 'open' })).toEqual({ ok: true });
    expect(w.windows).toEqual([{ url: POPUP_URL, type: 'popup', width: 420, height: 640, focused: true }]);
    expect(w.badges.at(-1)).toBe('');
  });

  it('when the window is already open it opens nothing more (the open window reads the new request by itself)', async () => {
    const w = await load({ popupOpen: true, openPopup: 'fail' });
    expect(await w.tell({ target: ATTENTION_TARGET, op: 'open' })).toEqual({ ok: true });
    expect(w.calls.openPopup).toBe(0);
    expect(w.windows).toEqual([]);
    expect(w.badges.at(-1)).toBe('');
  });

  it('when both ways fail, the badge says a request waits AND the console says why and what to do', async () => {
    const w = await load({ openPopup: 'fail', createWindow: 'fail' });
    expect(await w.tell({ target: ATTENTION_TARGET, op: 'open' })).toEqual({ ok: true });
    expect(w.badges.at(-1)).toBe('1');
    expect(w.errors.join('\n')).toMatch(/Failed to open popup.*no window allowed.*icon in the toolbar/s);
  });

  it('clear removes the badge', async () => {
    const w = await load({ openPopup: 'fail', createWindow: 'fail' });
    await w.tell({ target: ATTENTION_TARGET, op: 'open' });
    expect(await w.tell({ target: ATTENTION_TARGET, op: 'clear' })).toEqual({ ok: true });
    expect(w.badges.at(-1)).toBe('');
  });
});
