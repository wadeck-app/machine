// @vitest-environment jsdom
import { keepChoices } from '@wadeck-app/machine-webcrypto';
import { describe, expect, it } from 'vitest';
import { createPopup, type PopupActions } from './popupView.js';
import type { CallResult, PopupView, SignManyPendingView } from './signerCore.js';

const NOW = 1_800_000_000_000;
const OK: CallResult = { ok: true };

function base(over: Partial<PopupView> = {}): PopupView {
  return { v: 1, now: NOW, paired: true, keyId: 'a'.repeat(32), origins: ['http://localhost:5173'], hint: null, signOnlyWithExtension: false, unlocked: true, expiresAt: NOW + 300_000, keep: '5', options: keepChoices([]), customMinutes: [], limits: { minMinutes: 1, maxMinutes: 240, maxCount: 8 }, pending: null, baselineProblem: null, ...over };
}

const detail = (title: string) => ({ title, lines: [{ kind: 'title' as const, indent: 0, text: title, widens: false }], notShown: [] as string[] });
function manyPending(over: Partial<SignManyPendingView> = {}): SignManyPendingView {
  return {
    kind: 'sign-many',
    id: 'req-1',
    origin: 'http://localhost:5173',
    digest: 'd'.repeat(64),
    headline: 'Allow 3 commands on machine 11111111',
    widens: true,
    commands: [
      { text: 'sh exact "uptime" | permanent', widens: true },
      { text: 'sh exact "df" | permanent', widens: true },
      { text: 'sh exact "ls" | permanent', widens: true },
    ],
    moreCommands: 0,
    documents: 4,
    details: [detail('Policy for machine 11111111'), detail('Sealed policy copy for machine 11111111'), detail('Set who receives request notices'), detail('Sealed notice list copy for machine 11111111')],
    reasons: ['This action widens rights: check what is granted before you click Sign'],
    requireFullView: false,
    pageLabel: null,
    needsPassphrase: false,
    enabledAt: NOW,
    ...over,
  };
}

function mount(view: PopupView) {
  document.body.replaceChildren();
  const root = document.createElement('div');
  document.body.append(root);
  const calls: Array<[string, unknown]> = [];
  const rec = (name: string) => async (arg: unknown): Promise<CallResult> => {
    calls.push([name, arg]);
    return OK;
  };
  const actions = { approve: rec('approve'), refuse: rec('refuse'), showFull: rec('showFull'), unlock: rec('unlock'), lockNow: rec('lockNow'), extend: rec('extend'), setKeep: rec('setKeep'), addCustomMinutes: rec('a'), removeCustomMinutes: rec('r'), setSignOnly: rec('s'), approvePair: rec('p'), reset: rec('reset') } as unknown as PopupActions;
  const popup = createPopup(document, root, actions);
  popup.onRefresh(async () => {});
  popup.update(view);
  return { root, calls };
}
const q = <T extends HTMLElement>(root: HTMLElement, sel: string): T => {
  const node = root.querySelector<T>(sel);
  if (node === null) throw new Error(`no element ${sel}`);
  return node;
};
const flush = (): Promise<void> => new Promise(r => setTimeout(r, 0));
/** A visible text row: a `.many-line` of the request that is not inside a <details>. The fold summary counts as one more. */
const rows = (root: HTMLElement): string[] => [...root.querySelectorAll<HTMLElement>('#pending .many-line')].filter(n => n.closest('details') === null).map(n => n.textContent ?? '');

describe('sign-many in the popup: one short request, not a wall of text', () => {
  it('3 commands on 1 machine: exactly 4 text rows (headline + 3 commands) and ONE closed fold', () => {
    const { root } = mount(base({ pending: manyPending() }));
    expect(rows(root)).toEqual(['[WIDENS] Allow 3 commands on machine 11111111', 'sh exact "uptime" | permanent', 'sh exact "df" | permanent', 'sh exact "ls" | permanent']);
    const folds = root.querySelectorAll('#pending details');
    expect(folds).toHaveLength(1);
    expect(folds[0]!.hasAttribute('open')).toBe(false);
    expect(folds[0]!.querySelector('summary')!.textContent).toBe('Details (4 documents)');
    expect(root.querySelector('#pending h2')!.textContent).toBe('A page asks to sign');
  });

  it('the technical documents are only inside the closed fold', () => {
    const { root } = mount(base({ pending: manyPending() }));
    const fold = q(root, '#pending details');
    for (const title of ['Policy for machine', 'Sealed policy copy', 'Set who receives request notices', 'Sealed notice list copy']) {
      expect(fold.textContent).toContain(title);
      const outside = [...root.querySelectorAll('#pending > *')].filter(n => n !== fold && !n.contains(fold)).map(n => n.textContent).join('\n');
      expect(outside).not.toContain(title);
    }
    expect(fold.closest('details')).toBe(fold);
  });

  it('each distinct reason once, more commands said, the full-list button only when needed', () => {
    const { root } = mount(base({ pending: manyPending({ moreCommands: 5, reasons: ['This action widens rights: x', 'Some granted items are not shown: show the full list before signing'], requireFullView: true }) }));
    const text = rows(root);
    expect(text).toContain('+5 more commands: see the details');
    expect(text.filter(t => t.startsWith('Some granted items'))).toHaveLength(1);
    expect(text.some(t => t.includes('This action widens'))).toBe(false);
    expect(root.querySelector('#show-full')).not.toBeNull();
    expect(mount(base({ pending: manyPending() })).root.querySelector('#show-full')).toBeNull();
  });

  it('Sign and Refuse are in the first rows of the request, right after the commands and before the fold', () => {
    const { root } = mount(base({ pending: manyPending() }));
    const kids = [...root.querySelectorAll('#pending > *')].map(n => n.id || n.tagName.toLowerCase());
    expect(kids.indexOf('sign')).toBeLessThan(kids.indexOf('fold-documents'));
    expect(kids.indexOf('refuse')).toBeLessThan(kids.indexOf('fold-documents'));
  });

  it('the page label is shown apart, as untrusted', () => {
    const { root } = mount(base({ pending: manyPending({ pageLabel: 'Allow on box' }) }));
    expect(q(root, '#pending .page-label').textContent).toBe('From the page, untrusted: Allow on box');
  });

  it('hostile text (markup in a command, a title) is drawn as text, never as elements', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const { root } = mount(base({ pending: manyPending({ commands: [{ text: evil, widens: true }], headline: evil, details: [detail(evil)] }) }));
    expect(root.querySelector('#pending img')).toBeNull();
    expect(root.textContent).toContain(evil);
  });

  it('Sign sends the digest of the request (no passphrase while unlocked); Refuse refuses', async () => {
    const m = mount(base({ pending: manyPending() }));
    q<HTMLButtonElement>(m.root, '#sign').click();
    await flush();
    expect(m.calls).toEqual([['approve', { id: 'req-1', digest: 'd'.repeat(64) }]]);
    const r = mount(base({ pending: manyPending() }));
    q<HTMLButtonElement>(r.root, '#refuse').click();
    await flush();
    expect(r.calls).toEqual([['refuse', 'req-1']]);
  });

  it('locked: ONE passphrase field, sent with Sign and cleared; Enter in it signs', async () => {
    const m = mount(base({ unlocked: false, pending: manyPending({ needsPassphrase: true, enabledAt: 0 }) }));
    const field = q<HTMLInputElement>(m.root, '#sign-passphrase');
    expect(m.root.querySelectorAll('input[type=password]')).toHaveLength(2 - 1 + (m.root.querySelector('#unlock-passphrase') === null ? 0 : 1));
    field.value = 'pw';
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(field.value).toBe('');
    await flush();
    expect(m.calls).toEqual([['approve', { id: 'req-1', digest: 'd'.repeat(64), passphrase: 'pw' }]]);
  });
});
