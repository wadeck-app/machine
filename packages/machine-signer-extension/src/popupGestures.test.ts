// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keepChoices, summarize } from '@wadeck-app/machine-webcrypto';
import { revocationBody } from '@wadeck-app/machine-webcrypto/test-support/signerBodies.js';
import { CLOSE_AFTER_MS, createPopup, type PopupActions } from './popupView.js';
import type { CallResult, PopupView } from './signerCore.js';

// The gestures of the signing flow (spec 18.1): the only thing a human must do is ONE click in the popup (plus the passphrase while the key is locked).
const NOW = 1_800_000_000_000;
const OK: CallResult = { ok: true };

function base(over: Partial<PopupView> = {}): PopupView {
  return {
    v: 1, now: NOW, paired: true, keyId: 'a'.repeat(32), origins: ['http://localhost:5173'], hint: 'my cat',unlocked: false, expiresAt: null, keep: '5',
    options: keepChoices([]), customMinutes: [], limits: { minMinutes: 1, maxMinutes: 240, maxCount: 8 }, pending: null, baselineProblem: null, ...over,
  };
}

function signPending(over: Record<string, unknown> = {}): NonNullable<PopupView['pending']> {
  const summary = summarize('machine/revocation/v1', revocationBody(), { now: 1_800_000_000 });
  return {
    kind: 'sign', id: 'req-1', origin: 'http://localhost:5173', digest: 'd'.repeat(64), domain: 'machine/revocation/v1', summary,
    decision: { click: 'per-signature', requireFullView: false, reasons: ['This signature grants no right'] }, pageLabel: null, needsPassphrase: false, enabledAt: NOW, ...over,
  } as never;
}

function mount(view: PopupView, over: Partial<PopupActions> = {}, options: { close?: () => void } = {}) {
  document.body.replaceChildren();
  const root = document.createElement('div');
  document.body.append(root);
  const approve = vi.fn(async (_a: unknown): Promise<CallResult> => OK);
  const refuse = vi.fn(async (_id: string): Promise<CallResult> => OK);
  const noop = async (): Promise<CallResult> => OK;
  const actions = { unlock: noop, lockNow: noop, extend: noop, setKeep: noop, addCustomMinutes: noop, removeCustomMinutes: noop, approve, approvePair: noop, refuse, showFull: noop, reset: noop, ...over } as PopupActions;
  const popup = createPopup(document, root, actions, options);
  let current = view;
  popup.onRefresh(async () => popup.update(current));
  popup.update(view);
  return { root, popup, approve, refuse, show: (v: PopupView) => { current = v; popup.update(v); } };
}
const q = <T extends HTMLElement>(root: HTMLElement, sel: string): T => {
  const node = root.querySelector<T>(sel);
  if (node === null) {
    throw new Error(`no element ${sel}`);
  }
  return node;
};
const key = (target: HTMLElement, name: string, init: KeyboardEventInit = {}): KeyboardEvent => {
  const e = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  return e;
};
const flush = (): Promise<void> => new Promise(r => setTimeout(r, 0));

afterEach(() => vi.useRealTimers());

describe('locked: the passphrase and Sign are on the same card, and the keyboard is enough', () => {
  const locked = (over: Record<string, unknown> = {}, now = NOW + 1000) => base({ now, pending: signPending({ needsPassphrase: true, ...over }) });

  it('the passphrase field has the focus as soon as the card is drawn', () => {
    const { root } = mount(locked());
    expect(document.activeElement).toBe(q(root, '#sign-passphrase'));
  });

  it('Enter in the field signs, with the passphrase typed, and clears the field', async () => {
    const { root, approve } = mount(locked());
    const field = q<HTMLInputElement>(root, '#sign-passphrase');
    field.value = 'secret pass';
    const e = key(field, 'Enter');
    expect(e.defaultPrevented).toBe(true);
    expect(field.value).toBe('');
    await flush();
    expect(approve).toHaveBeenCalledWith({ id: 'req-1', digest: 'd'.repeat(64), passphrase: 'secret pass' });
  });

  it('Enter before Sign is accepted (the short read delay) signs nothing and keeps what was typed', async () => {
    const { root, approve } = mount(locked({ enabledAt: NOW + 600 }, NOW + 100));
    const field = q<HTMLInputElement>(root, '#sign-passphrase');
    field.value = 'secret pass';
    key(field, 'Enter');
    await flush();
    expect(approve).not.toHaveBeenCalled();
    expect(field.value).toBe('secret pass');
  });

  it('the pairing form takes the focus on its passphrase and Enter there presses Pair', async () => {
    const pair = { kind: 'pair', id: 'p1', origin: 'http://localhost:5173', adminKeyId: 'b'.repeat(32), adminPublicKey: 'k', needsKeyFile: false, digest: 'pair:x', enabledAt: NOW } as never;
    const approvePair = vi.fn(async (_a: unknown): Promise<CallResult> => OK);
    const { root } = mount(base({ paired: false, now: NOW + 1000, pending: pair }), { approvePair });
    const field = q<HTMLInputElement>(root, '#pair-passphrase');
    expect(document.activeElement).toBe(field);
    field.value = 'secret pass';
    key(field, 'Enter');
    await flush();
    expect(approvePair).toHaveBeenCalledWith(expect.objectContaining({ passphrase: 'secret pass' }));
  });
});

describe('the read delay of Sign is said, never silent', () => {
  it('the button says so while disabled, and reads Sign when it ends', () => {
    const first = base({ unlocked: true, expiresAt: NOW + 300_000, pending: signPending({ enabledAt: NOW + 600 }) });
    const { root, show } = mount(first);
    expect(q(root, '#sign').textContent).toBe('Sign (ready in a moment)');
    show({ ...first, now: NOW + 700 });
    expect(q(root, '#sign').textContent).toBe('Sign');
  });

  it('an Enter pressed during the delay is answered on screen, and signs nothing', async () => {
    const view = base({ now: NOW + 100, pending: signPending({ needsPassphrase: true, enabledAt: NOW + 600 }) });
    const { root, approve, show } = mount(view);
    expect(q(root, '#early-enter').hasAttribute('hidden')).toBe(true);
    q<HTMLInputElement>(root, '#sign-passphrase').value = 'secret pass';
    key(q(root, '#sign-passphrase'), 'Enter');
    expect(q(root, '#early-enter').hasAttribute('hidden')).toBe(false);
    expect(q(root, '#early-enter').textContent).toBe('Not signed: the button was not ready yet. Press Enter again once it is.');
    show({ ...view, now: NOW + 700 });
    await flush();
    expect(approve).not.toHaveBeenCalled();
    expect(q<HTMLInputElement>(root, '#sign-passphrase').value).toBe('secret pass');
  });

  it('unlocked (no field): an Enter on the window during the delay is answered too', () => {
    const { root } = mount(base({ unlocked: true, expiresAt: NOW + 300_000, pending: signPending({ enabledAt: NOW + 600 }) }));
    key(document.body, 'Enter');
    expect(q(root, '#early-enter').hasAttribute('hidden')).toBe(false);
  });
});

describe('a policy read: the step before the signature, not the end', () => {
  const read = (over: Record<string, unknown> = {}) => base({ now: NOW + 1000, pending: signPending({ readOnly: true, needsPassphrase: true, ...over }) });

  it('the button says Unlock when the passphrase is needed, and a line says what comes next', () => {
    const { root } = mount(read());
    expect(q(root, '#sign').textContent).toBe('Unlock');
    expect(q(root, '#next-step').textContent).toBe('Next: review and sign.');
  });

  it('unlocked, the button stays Sign', () => {
    const { root } = mount(read({ needsPassphrase: false }));
    expect(q(root, '#sign').textContent).toBe('Sign');
  });

  it('never says "Nothing else to do" and never closes before the next request', async () => {
    vi.useFakeTimers();
    const close = vi.fn();
    const { root, show } = mount(read(), {}, { close });
    q<HTMLInputElement>(root, '#sign-passphrase').value = 'pp';
    q<HTMLButtonElement>(root, '#sign').click();
    await vi.advanceTimersByTimeAsync(0);
    show(base({ unlocked: true, expiresAt: NOW + 300_000, pending: null }));
    expect(q(root, '#message').textContent).toBe('Policy read signed. Next: review and sign.');
    expect(root.textContent).not.toContain('Nothing else to do');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(close).not.toHaveBeenCalled();
  });
});

describe('unlocked: Sign has the focus once it can be pressed', () => {
  it('disabled and unfocused while the read delay runs, focused when it ends, with no change to anything typed', () => {
    const first = base({ unlocked: true, expiresAt: NOW + 300_000, pending: signPending({ enabledAt: NOW + 600 }) });
    const { root, show } = mount(first);
    expect(q<HTMLButtonElement>(root, '#sign').disabled).toBe(true);
    show({ ...first, now: NOW + 700 });
    expect(q<HTMLButtonElement>(root, '#sign').disabled).toBe(false);
    expect(document.activeElement).toBe(q(root, '#sign'));
  });

  it('a held key (auto-repeat) never presses Sign: only a deliberate press does', () => {
    const { root, approve } = mount(base({ unlocked: true, expiresAt: NOW + 300_000, now: NOW + 1000, pending: signPending() }));
    const sign = q<HTMLButtonElement>(root, '#sign');
    const repeated = key(sign, 'Enter', { repeat: true });
    expect(repeated.defaultPrevented).toBe(true);
    expect(approve).not.toHaveBeenCalled();
    expect(key(sign, 'Enter').defaultPrevented).toBe(false);
  });
});

describe('after Sign nothing else is to be done', () => {
  const unlocked = (over: Partial<PopupView> = {}) => base({ unlocked: true, expiresAt: NOW + 300_000, now: NOW + 1000, pending: signPending(), ...over });

  it('says Signed, then closes the window by itself', async () => {
    vi.useFakeTimers();
    const close = vi.fn();
    const { root, show } = mount(unlocked(), {}, { close });
    q<HTMLButtonElement>(root, '#sign').click();
    await vi.advanceTimersByTimeAsync(0);
    show(unlocked({ pending: null }));
    expect(q(root, '#message').textContent).toBe('Signed. Nothing else to do.');
    expect(close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(CLOSE_AFTER_MS);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('a new request that arrives meanwhile keeps the window open and drops the old message', async () => {
    vi.useFakeTimers();
    const close = vi.fn();
    const { root, show } = mount(unlocked(), {}, { close });
    q<HTMLButtonElement>(root, '#sign').click();
    await vi.advanceTimersByTimeAsync(0);
    show(unlocked({ pending: null }));
    show(unlocked({ pending: signPending({ id: 'req-2' }) }));
    expect(root.querySelector('#message')).toBeNull();
    await vi.advanceTimersByTimeAsync(CLOSE_AFTER_MS * 2);
    expect(close).not.toHaveBeenCalled();
  });

  it('a refused signature is not "Signed": the error stays, the window stays', async () => {
    vi.useFakeTimers();
    const close = vi.fn();
    const approve = vi.fn(async (): Promise<CallResult> => ({ ok: false, code: 'wrong-passphrase', message: 'wrong passphrase: type it again' }));
    const { root } = mount(unlocked(), { approve }, { close });
    q<HTMLButtonElement>(root, '#sign').click();
    await vi.advanceTimersByTimeAsync(CLOSE_AFTER_MS * 2);
    expect(q(root, '#message').textContent).toContain('wrong passphrase');
    expect(close).not.toHaveBeenCalled();
  });

  it('Refuse says Refused and closes too', async () => {
    vi.useFakeTimers();
    const close = vi.fn();
    const { root, show } = mount(unlocked(), {}, { close });
    q<HTMLButtonElement>(root, '#refuse').click();
    await vi.advanceTimersByTimeAsync(0);
    show(unlocked({ pending: null }));
    expect(q(root, '#message').textContent).toBe('Refused. Nothing was signed.');
    await vi.advanceTimersByTimeAsync(CLOSE_AFTER_MS);
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('after the decision the request is gone (MACH-305)', () => {
  const unlocked = (pending: NonNullable<PopupView['pending']>) => base({ unlocked: true, expiresAt: NOW + 300_000, now: NOW + 1000, pending });
  const many = (): NonNullable<PopupView['pending']> => ({
    kind: 'sign-many', id: 'req-1', origin: 'http://localhost:5173', digest: 'd'.repeat(64), headline: 'Allow 1 command', widens: true, commands: [{ text: 'sh "uptime"', widens: true }], moreCommands: 0, documents: 1,
    details: [], reasons: ['This action widens rights: check'], requireFullView: false, pageLabel: null, needsPassphrase: false, enabledAt: NOW,
  } as never);

  it.each([['sign', () => signPending({ decision: { click: 'per-signature', requireFullView: false, reasons: ['This signature widens rights: check what is granted before you click Sign'] } })], ['sign-many', many]] as const)('%s: once Sign is pressed and answered, only "Signed." is left (no summary, no widening line, no button)', async (_kind, make) => {
    vi.useFakeTimers();
    const { root } = mount(unlocked(make()), {}, { close: vi.fn() });
    expect(q(root, '#summary-headline')).not.toBeNull();
    q<HTMLButtonElement>(root, '#sign').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(q(root, '#message').textContent).toBe('Signed. Nothing else to do.');
    expect(root.querySelector('#pending')).toBeNull();
    expect(root.querySelector('#sign')).toBeNull();
    expect(root.querySelector('.risk')).toBeNull();
    expect(root.textContent).not.toMatch(/widen|Widens/i);
  });

  it('while the signature runs the request is already replaced by a status line', async () => {
    let release: (r: CallResult) => void = () => {};
    const approve = vi.fn(() => new Promise<CallResult>((r) => { release = r; }));
    const { root } = mount(unlocked(many()), { approve });
    q<HTMLButtonElement>(root, '#sign').click();
    expect(root.querySelector('#sign')).toBeNull();
    expect(root.textContent).not.toMatch(/Widens/i);
    expect(root.textContent).toContain('Signing...');
    release(OK);
    await flush();
  });

  it('a refused signature brings the request back with its error (nothing was signed, the human must see what again)', async () => {
    const approve = vi.fn(async (): Promise<CallResult> => ({ ok: false, code: 'wrong-passphrase', message: 'wrong passphrase: type it again' }));
    const { root } = mount(unlocked(many()), { approve });
    q<HTMLButtonElement>(root, '#sign').click();
    await flush();
    await flush();
    expect(q(root, '#message').textContent).toContain('wrong passphrase');
    expect(root.querySelector('#sign')).not.toBeNull();
    expect(root.textContent).toMatch(/Widens/i);
  });
});

describe('the card carries only what the human decides on', () => {
  it('the origin line is just "From <origin>"', () => {
    const { root } = mount(base({ pending: signPending() }));
    expect(q(root, '.origin').textContent).toBe('From http://localhost:5173');
  });

  it('the line "grants no right" and the widening reminder are not repeated (the headline and the [WIDENS] marks say it)', () => {
    const { root } = mount(base({ pending: signPending({ decision: { click: 'per-signature', requireFullView: false, reasons: ['This signature widens rights: check what is granted before you click Sign'] } }) }));
    expect(root.querySelector('.reason')).toBeNull();
    expect(root.textContent).not.toContain('grants no right');
  });

  it('a reason that asks for something (sealed part, hidden items) stays', () => {
    const { root } = mount(base({ pending: signPending({ decision: { click: 'per-signature', requireFullView: true, reasons: ['This signature widens rights: x', '2 granted items are not shown: show the full list before signing'] } }) }));
    expect([...root.querySelectorAll('.reason')].map(n => n.textContent)).toEqual(['2 granted items are not shown: show the full list before signing']);
  });

  it('the Unpair fold is out of the way while a request is on screen, back when it is answered', () => {
    const shown = mount(base({ unlocked: true, expiresAt: NOW + 300_000, pending: signPending() }));
    expect(shown.root.querySelector('#unpair-section')).toBeNull();
    shown.show(base({ unlocked: true, expiresAt: NOW + 300_000 }));
    expect(shown.root.querySelector('#unpair-section')).not.toBeNull();
  });
});
