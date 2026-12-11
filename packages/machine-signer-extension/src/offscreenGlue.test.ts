import { build } from 'esbuild';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { CORE_TARGET } from './internalCalls.js';

// Proven in real Chrome 158 (headless, CDP): `chrome.runtime.getManifest` does NOT exist in an offscreen document (only the `runtime` messaging part does).
// offscreen.js threw at load, registered no listener, and every message died with "Receiving end does not exist". This test runs the REAL bundle of the
// glue against the same reduced API.
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ID = 'abcdefghijklmnopabcdefghijklmnop';

type Listener = (message: unknown, sender: unknown, sendResponse: (reply: unknown) => void) => boolean | void;

async function load(version = '"0.1.0"'): Promise<{ listeners: Listener[] }> {
  const out = await build({
    entryPoints: [join(root, 'src/glue/offscreen.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    resolveExtensions: ['.ts', '.js'],
    define: { __EXTENSION_VERSION__: version },
    logLevel: 'silent',
  });
  const listeners: Listener[] = [];
  const chrome = { runtime: { id: ID, getURL: (p: string) => `chrome-extension://${ID}/${p}`, sendMessage: async () => undefined, onMessage: { addListener: (l: Listener) => listeners.push(l) } } };
  runInNewContext(out.outputFiles[0]!.text, { chrome, crypto: globalThis.crypto, setTimeout, clearTimeout, TextEncoder, TextDecoder, URL, console: undefined });
  return { listeners };
}

const ask = (listener: Listener, sender: unknown, message: unknown): Promise<unknown> => new Promise(resolve => listener(message, sender, resolve));

describe('the offscreen glue against the API of a real offscreen document', () => {
  it('registers its message listener without chrome.runtime.getManifest, and answers a view', async () => {
    const { listeners } = await load();
    expect(listeners).toHaveLength(1);
    // The storage of the worker answers nothing here: the core says so as an answer, never a closed channel.
    const reply = await ask(listeners[0]!, { id: ID, url: `chrome-extension://${ID}/popup.html` }, { target: CORE_TARGET, op: 'view' });
    expect(reply).toBeDefined();
  });

  it('a core that fails to start still answers, naming the real cause', async () => {
    const { listeners } = await load('null');
    expect(listeners).toHaveLength(1);
    const reply = (await ask(listeners[0]!, { id: ID, url: `chrome-extension://${ID}/popup.html` }, { target: CORE_TARGET, op: 'view' })) as { ok: boolean; code: string; message: string };
    expect(reply).toMatchObject({ ok: false, code: 'internal' });
    expect(reply.message).toMatch(/version/);
    expect(reply.message).toMatch(/reload the extension/i);
  });
});
