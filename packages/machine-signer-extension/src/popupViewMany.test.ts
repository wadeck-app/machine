// @vitest-environment jsdom
import { keepChoices } from '@wadeck-app/machine-webcrypto';
import { describe, expect, it } from 'vitest';
import { createPopup, type PopupActions } from './popupView.js';
import type { CallResult, PopupView, SignManyPendingView } from './signerCore.js';

const NOW = 1_800_000_000_000;
const OK: CallResult = { ok: true };

function base(over: Partial<PopupView> = {}): PopupView {
  return { v: 1, now: NOW, paired: true, keyId: 'a'.repeat(32), origins: ['http://localhost:5173'], hint: null,unlocked: true, expiresAt: NOW + 300_000, keep: '5', options: keepChoices([]), customMinutes: [], limits: { minMinutes: 1, maxMinutes: 240, maxCount: 8 }, pending: null, baselineProblem: null, ...over };
}

const detail = (title: string) => ({ title, lines: [{ kind: 'title' as const, indent: 0, text: title, widens: false }], notShown: [] as string[] });
function manyPending(over: Partial<SignManyPendingView> = {}): SignManyPendingView {
  return {
    kind: 'sign-many',
    id: 'req-1',
    origin: 'http://localhost:5173',
    digest: 'd'.repeat(64),
    headline: 'Allow 3 commands',
    widens: true,
    commands: [
      { text: 'sh "uptime"', widens: true },
      { text: 'sh "df"', widens: true },
      { text: 'sh "ls"', widens: true },
    ],
    moreCommands: 0,
    unchanged: 0,
    noComparison: null,
    documents: 4,
    details: [detail('Policy for machine 11111111'), detail('Sealed policy copy for machine 11111111'), detail('Set who receives request notices'), detail('Sealed notice list copy for machine 11111111')],
    reasons: ['This action widens rights: check what is granted before you click Sign'],
    requireFullView: false,
    pageLabel: null,
    needsPassphrase: false,
    readOnly: false,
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
  const actions = { approve: rec('approve'), refuse: rec('refuse'), showFull: rec('showFull'), unlock: rec('unlock'), lockNow: rec('lockNow'), extend: rec('extend'), setKeep: rec('setKeep'), addCustomMinutes: rec('a'), removeCustomMinutes: rec('r'), approvePair: rec('p'), reset: rec('reset') } as unknown as PopupActions;
  const popup = createPopup(document, root, actions);
  popup.onRefresh(async () => {});
  popup.update(view);
  return { root, calls };
}
const q = <T extends HTMLElement>(root: HTMLElement, sel: string): T => {
  const node = root.querySelector<T>(sel);
  if (node === null) {
    throw new Error(`no element ${sel}`);
  }
  return node;
};
const flush = (): Promise<void> => new Promise(r => setTimeout(r, 0));
/** A visible text row: a `.many-line` of the request that is not inside a <details>. The fold summary counts as one more. */
const rows = (root: HTMLElement): string[] => [...root.querySelectorAll<HTMLElement>('#pending .many-line')].filter(n => n.closest('details') === null).map(n => n.textContent ?? '');

describe('sign-many in the popup: one short request, not a wall of text', () => {
  it('3 commands on 1 machine: the sentence, the one risk, the 3 commands, no internal marker, and ONE closed fold in the request', () => {
    const { root } = mount(base({ pending: manyPending() }));
    expect(rows(root)).toEqual(['Allow 3 commands', 'Widens rights.', 'sh "uptime"', 'sh "df"', 'sh "ls"']);
    expect(q(root, '#pending').textContent).not.toMatch(/\[WIDENS\]|\| permanent|exact/);
    const folds = root.querySelectorAll('#pending details');
    expect(folds).toHaveLength(1);
    expect(folds[0]!.hasAttribute('open')).toBe(false);
    expect(folds[0]!.querySelector('summary')!.textContent).toBe('Details (4 documents)');
    // No "A page asks to sign" heading: the origin says who asks.
    expect(root.querySelector('#pending h2')).toBeNull();
    expect(q(root, '#pending .origin').textContent).toBe('From http://localhost:5173');
  });

  it('compared with the previous list: the changes, the unchanged ones counted and folded inside Details (MACH-338)', () => {
    const lines = [
      { kind: 'title' as const, indent: 0, text: 'Policy for machine 11111111', widens: false },
      { kind: 'unchanged' as const, indent: 1, text: 'bash exact "ver" | permanent (unchanged since version 8)', widens: false },
      { kind: 'unchanged' as const, indent: 1, text: 'bash exact "df" | permanent (unchanged since version 8)', widens: false },
    ];
    const { root } = mount(base({ pending: manyPending({ headline: 'Adds no command, changes 1', commands: [{ text: 'Changed, 1 call -> permanent: bash "task new"', widens: true }], unchanged: 2, documents: 1, details: [{ title: 'Policy for machine 11111111', lines, notShown: [] }] }) }));
    expect(rows(root)).toEqual(['Adds no command, changes 1', 'Widens rights.','Changed, 1 call -> permanent: bash "task new"', '2 unchanged, see Details']);
    const folded = q(root, '#fold-unchanged-0');
    expect(folded.hasAttribute('open')).toBe(false);
    expect(folded.querySelector('summary')!.textContent).toBe('2 unchanged lines');
    expect(folded.textContent).toContain('bash exact "ver"');
  });

  it('not compared: one line says why', () => {
    const { root } = mount(base({ pending: manyPending({ noComparison: 'the previous policy sent by the page is for another machine' }) }));
    expect(rows(root)[1]).toBe('Not compared with the previous list: the previous policy sent by the page is for another machine.');
  });

  it('a request that grants nothing says no risk line', () => {
    const { root } = mount(base({ pending: manyPending({ widens: false, headline: 'Revoke 2 machines', commands: [] }) }));
    expect(rows(root)).toEqual(['Revoke 2 machines']);
  });

  it('a command is wrapped whole (no single-line cut by the layout)', () => {
    const long = `sh "${'x '.repeat(100)}end"`;
    const { root } = mount(base({ pending: manyPending({ commands: [{ text: long, widens: true }] }) }));
    const line = q(root, '#pending .many-line.command');
    expect(line.textContent).toBe(long);
    expect(line.getAttribute('style')).toContain('white-space:pre-wrap');
    expect(line.getAttribute('style')).toContain('overflow-wrap:anywhere');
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
    expect(text).toContain('+5 more commands, see Details');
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

  it('the page label (untrusted text) is shown once, marked, apart from the sentence built by the extension', () => {
    const { root } = mount(base({ pending: manyPending({ pageLabel: 'Change lifetime on box' }) }));
    const labels = root.querySelectorAll('#pending .page-label');
    expect(labels).toHaveLength(1);
    expect(labels[0]!.textContent).toBe('From the page, untrusted: Change lifetime on box');
    expect(labels[0]!.closest('details')).toBeNull();
    expect(q(root, '#summary-headline').textContent).not.toContain('box');
  });

  it('while a request waits: no key id card, no "Keep unlocked for" next to it, both behind ONE closed fold', () => {
    const { root } = mount(base({ pending: manyPending() }));
    const fold = q(root, '#fold-key');
    expect(fold.hasAttribute('open')).toBe(false);
    expect(fold.querySelector('summary')!.textContent).toBe('Key: unlocked');
    for (const sel of ['.key-line', '#fold-timing']) {
      expect(fold.querySelector(sel), sel).not.toBeNull();
      expect([...root.querySelectorAll(sel)].every(n => fold.contains(n)), sel).toBe(true);
    }
    expect(root.querySelector('#fold-key summary')!.textContent).not.toMatch(/[0-9a-f]{16}/);
  });

  it('locked with a request waiting: ONE passphrase field and ONE hint (no second Unlock card)', () => {
    const { root } = mount(base({ unlocked: false, hint: 'h9', pending: manyPending({ needsPassphrase: true, enabledAt: 0 }) }));
    expect(root.querySelectorAll('input[type=password]')).toHaveLength(1);
    expect(root.querySelector('#unlock')).toBeNull();
    expect(root.textContent!.match(/Hint: h9/g)).toHaveLength(1);
    expect(root.querySelector('#fold-key summary')!.textContent).toBe('Key: locked');
  });

  it('hostile text (markup in a command, a title) is drawn as text, never as elements', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const { root } = mount(base({ pending: manyPending({ commands: [{ text: evil, widens: true }], headline: evil, pageLabel: evil, details: [detail(evil)] }) }));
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
    expect(m.root.querySelectorAll('input[type=password]')).toHaveLength(1);
    field.value = 'pw';
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(field.value).toBe('');
    await flush();
    expect(m.calls).toEqual([['approve', { id: 'req-1', digest: 'd'.repeat(64), passphrase: 'pw' }]]);
  });
});
