import { describe, expect, it } from 'vitest';
import { checkSender, isOriginPaired, isOwnExtensionPage } from './originGate.js';

describe('checkSender: the genuine top frame of a web origin, or nothing', () => {
  it('accepts the top frame of an http(s) origin', () => {
    expect(checkSender({ origin: 'http://localhost:5173', frameId: 0 })).toEqual({ ok: true, origin: 'http://localhost:5173' });
    expect(checkSender({ origin: 'https://admin.example.net', frameId: 0 })).toEqual({ ok: true, origin: 'https://admin.example.net' });
  });

  it.each([
    [{ frameId: 0 }, /origin/],
    [{ origin: '', frameId: 0 }, /origin/],
    [{ origin: 'null', frameId: 0 }, /origin/],
    [{ origin: 'file://', frameId: 0 }, /origin/],
    [{ origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', frameId: 0 }, /origin/],
    [{ origin: 'http://localhost:5173/path', frameId: 0 }, /origin/],
    [{ origin: 'http://localhost:5173', frameId: 3 }, /frame/],
    [{ origin: 'http://localhost:5173' }, /frame/],
  ])('refuses %j and names the cause', (sender, cause) => {
    const r = checkSender(sender);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('origin-not-allowed');
      expect(r.message).toMatch(cause);
    }
  });
});

describe('isOriginPaired', () => {
  it('is an exact match of the origin (scheme, host and port)', () => {
    const origins = ['http://localhost:5173'];
    expect(isOriginPaired('http://localhost:5173', origins)).toBe(true);
    expect(isOriginPaired('http://localhost:5174', origins)).toBe(false);
    expect(isOriginPaired('https://localhost:5173', origins)).toBe(false);
    expect(isOriginPaired('http://localhost:5173', [])).toBe(false);
  });
});

describe('isOwnExtensionPage: who may call the internal operations', () => {
  const id = 'abcdefghijklmnopabcdefghijklmnop';
  it('accepts a page of this extension only', () => {
    expect(isOwnExtensionPage({ id, url: `chrome-extension://${id}/popup.html` }, id)).toBe(true);
    expect(isOwnExtensionPage({ id, url: `chrome-extension://${id}/offscreen.html` }, id)).toBe(true);
  });
  it.each([
    [{ id: 'other', url: `chrome-extension://${id}/popup.html` }],
    [{ id, url: 'http://localhost:5173/' }],
    [{ id }],
    [{ url: `chrome-extension://${id}/popup.html` }],
    [{ id, url: `chrome-extension://${id}x/popup.html` }],
  ])('refuses %j', sender => {
    expect(isOwnExtensionPage(sender, id)).toBe(false);
  });
});
