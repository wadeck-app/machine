import { describe, expect, it } from 'vitest';
import { REQUESTS_LIST_MAX_GROUPS } from './requestsList.js';
import { authorizeRequestsPeek, buildRequestsPeek, parseRequestsPeek } from './requestsPeek.js';

const ME = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const OTHER = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';

describe('requests-peek frame (unsigned, read-only, for a notice recipient)', () => {
  it('is built with a fresh id and the limit asked', () => {
    const a = buildRequestsPeek({ limit: 30 });
    const b = buildRequestsPeek({ limit: 30 });
    expect(a).toMatchObject({ type: 'requests-peek', limit: 30 });
    expect(a.id).not.toBe(b.id);
  });

  it('parses what it builds', () => {
    const frame = buildRequestsPeek({ limit: REQUESTS_LIST_MAX_GROUPS });
    expect(parseRequestsPeek(frame)).toEqual({ ok: true, peek: { id: frame.id, limit: REQUESTS_LIST_MAX_GROUPS } });
  });

  it.each([
    ['a string', 'x'],
    ['an array', []],
    ['another type', { type: 'requests-list', id: ME, limit: 5 }],
    ['an id that is not a uuid', { type: 'requests-peek', id: 'abc', limit: 5 }],
    ['a limit of 0', { type: 'requests-peek', id: ME, limit: 0 }],
    ['a limit above the maximum', { type: 'requests-peek', id: ME, limit: REQUESTS_LIST_MAX_GROUPS + 1 }],
    ['a limit that is not an integer', { type: 'requests-peek', id: ME, limit: 1.5 }],
    ['an unknown field', { type: 'requests-peek', id: ME, limit: 5, request: {} }],
  ])('refuses %s, naming the frame', (_name, frame) => {
    const parsed = parseRequestsPeek(frame);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.message).toContain('requests-peek');
    }
  });

  describe('authorisation: the caller is in the signed notice-recipients list of this machine', () => {
    it('lets a recipient read', () => {
      expect(authorizeRequestsPeek({ selfName: 'laptop', peer: ME, recipients: () => [OTHER, ME] })).toEqual({ ok: true });
    });

    it('refuses a registered peer that is not a recipient, with the fix', () => {
      const r = authorizeRequestsPeek({ selfName: 'laptop', peer: ME, recipients: () => [OTHER] });
      expect(r).toMatchObject({ ok: false, reason: 'not-a-recipient' });
      if (!r.ok) {
        expect(r.message).toContain('machine admin notify-to');
      }
    });

    it('names the exact command with the caller name and says the list REPLACES the previous one (MACH-172)', () => {
      const r = authorizeRequestsPeek({ selfName: 'laptop', peer: ME, peerName: 'yoga6', recipients: () => [OTHER] });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.message).toContain('`machine admin notify-to yoga6 <current recipients>`');
        expect(r.message).toContain('REPLACES');
        expect(r.message).toContain('machine admin notify-to --list');
        expect(r.message).toContain('recipient of its request notices');
      }
    });

    it('refuses everyone when this machine holds no list, with the fix', () => {
      const r = authorizeRequestsPeek({ selfName: 'laptop', peer: ME, recipients: () => undefined });
      expect(r).toMatchObject({ ok: false, reason: 'not-a-recipient' });
      if (!r.ok) {
        expect(r.message).toContain('machine admin notify-to');
      }
    });

    it('refuses when the list cannot be read, with the cause (never a silent allow or deny)', () => {
      const r = authorizeRequestsPeek({
        selfName: 'laptop',
        peer: ME,
        recipients: () => {
          throw new Error('notice-recipients.json is damaged');
        },
      });
      expect(r).toMatchObject({ ok: false, reason: 'recipients-unreadable' });
      if (!r.ok) {
        expect(r.message).toContain('notice-recipients.json is damaged');
      }
    });
  });
});
