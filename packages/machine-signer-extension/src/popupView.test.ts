// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { keepChoices, summarize } from '@wadeck-app/machine-webcrypto';
import { revocationBody } from '../../machine-webcrypto/test-support/signerBodies.js';
import { createPopup, type PopupActions } from './popupView.js';
import type { CallResult, PopupView } from './signerCore.js';

const NOW = 1_800_000_000_000;
const OK: CallResult = { ok: true };

function base(over: Partial<PopupView> = {}): PopupView {
  return {
    v: 1,
    now: NOW,
    paired: true,
    keyId: 'a'.repeat(32),
    origins: ['http://localhost:5173'],
    hint: 'my cat',
    signOnlyWithExtension: false,
    unlocked: false,
    expiresAt: null,
    keep: '5',
    options: keepChoices([45]),
    customMinutes: [45],
    limits: { minMinutes: 1, maxMinutes: 240, maxCount: 8 },
    pending: null,
    ...over,
  };
}

function actionsSpy() {
  const calls: Array<[string, unknown]> = [];
  const record = (name: string) => async (...args: unknown[]): Promise<CallResult> => {
    calls.push([name, args.length === 1 ? args[0] : args]);
    return OK;
  };
  const actions: PopupActions = {
    unlock: record('unlock'),
    lockNow: record('lockNow'),
    extend: record('extend'),
    setKeep: record('setKeep'),
    addCustomMinutes: record('addCustomMinutes'),
    removeCustomMinutes: record('removeCustomMinutes'),
    setSignOnly: record('setSignOnly'),
    approve: record('approve'),
    approvePair: record('approvePair'),
    refuse: record('refuse'),
    showFull: record('showFull'),
    reset: record('reset'),
  } as PopupActions;
  return { actions, calls };
}

const mount = (view: PopupView) => {
  document.body.replaceChildren();
  const root = document.createElement('div');
  document.body.append(root);
  const { actions, calls } = actionsSpy();
  const popup = createPopup(document, root, actions);
  popup.onRefresh(async () => {});
  popup.update(view);
  return { root, popup, calls };
};
const flush = (): Promise<void> => new Promise(r => setTimeout(r, 0));
const q = <T extends HTMLElement>(root: HTMLElement, sel: string): T => {
  const node = root.querySelector<T>(sel);
  if (node === null) throw new Error(`no element ${sel}`);
  return node;
};

function signPending(over: Partial<NonNullable<PopupView['pending']>> = {}): NonNullable<PopupView['pending']> {
  const summary = summarize('machine/revocation/v1', revocationBody(), { now: 1_800_000_000 });
  return {
    kind: 'sign',
    id: 'req-1',
    origin: 'http://localhost:5173',
    digest: 'd'.repeat(64),
    domain: 'machine/revocation/v1',
    summary,
    decision: { click: 'per-signature', passphrase: 'unlock-window', requireFullView: false, reasons: ['an unlocked key within its window is enough'] },
    pageLabel: null,
    needsPassphrase: false,
    enabledAt: NOW,
    ...over,
  } as never;
}

describe('the key section', () => {
  it('locked: the hint and one passphrase field; Unlock sends the passphrase and clears the field', async () => {
    const { root, calls } = mount(base());
    expect(root.textContent).toContain('Hint: my cat');
    const field = q<HTMLInputElement>(root, '#unlock-passphrase');
    expect(field.type).toBe('password');
    field.value = 'secret pass';
    q<HTMLButtonElement>(root, '#unlock').click();
    expect(field.value).toBe('');
    await flush();
    expect(calls).toEqual([['unlock', 'secret pass']]);
  });

  it('unlocked: the countdown follows the clock without redrawing, Lock now and Extend send their call', async () => {
    const { root, popup, calls } = mount(base({ unlocked: true, expiresAt: NOW + 272_100 }));
    expect(q(root, '#countdown').textContent).toBe('4:33');
    popup.update(base({ unlocked: true, expiresAt: NOW + 272_100, now: NOW + 100_000 }));
    expect(q(root, '#countdown').textContent).toBe('2:53');
    q<HTMLButtonElement>(root, '#lock-now').click();
    q<HTMLButtonElement>(root, '#extend').click();
    await flush();
    expect(calls.map(c => c[0])).toEqual(['lockNow', 'extend']);
  });

  it('not paired: one short line that says to press Pair on the machine page, no passphrase field, no settings', () => {
    const { root } = mount(base({ paired: false, keyId: null, origins: [], hint: null }));
    expect(q(root, '#key p').textContent).toBe('Not paired. On the machine page, press Pair.');
    expect(root.querySelector('input[type=password]')).toBeNull();
    expect(root.querySelector('#settings')).toBeNull();
  });
});

describe('the timing section: the same choices plus the durations of the user', () => {
  it('lists presets and user durations (marked), selects the current one and sends the choice', async () => {
    const { root, calls } = mount(base());
    const select = q<HTMLSelectElement>(root, '#keep');
    expect([...select.options].map(o => o.textContent)).toEqual(['1 min', '5 min', '15 min', '30 min', '45 min (yours)', '1 h', 'Ask every time']);
    expect(select.value).toBe('5');
    select.value = '45';
    select.dispatchEvent(new Event('change'));
    await flush();
    expect(calls).toEqual([['setKeep', '45']]);
  });

  it('adds a duration typed by the user, states the bounds, and removes one', async () => {
    const { root, calls } = mount(base());
    expect(root.textContent).toContain('1 to 240');
    q<HTMLInputElement>(root, '#custom-minutes').value = ' 90 ';
    q<HTMLButtonElement>(root, '#add-custom').click();
    q<HTMLButtonElement>(root, 'button[data-minutes="45"]').click();
    await flush();
    expect(calls).toEqual([['addCustomMinutes', '90'], ['removeCustomMinutes', 45]]);
  });

  it('shows the refusal of an action, with the rule', async () => {
    document.body.replaceChildren();
    const root = document.createElement('div');
    document.body.append(root);
    const { actions } = actionsSpy();
    actions.addCustomMinutes = async () => ({ ok: false, code: 'bad-duration', message: '300 minutes is outside the allowed range' });
    const popup = createPopup(document, root, actions);
    let view = base();
    popup.onRefresh(async () => popup.update(view));
    popup.update(view);
    q<HTMLButtonElement>(root, '#add-custom').click();
    await flush();
    expect(q(root, '#message').textContent).toContain('outside the allowed range');
    expect(q(root, '#message').getAttribute('role')).toBe('alert');
    view = base();
  });
});

describe('a signature request', () => {
  it('shows the origin line written by the extension, the page label apart, the summary and the reasons', () => {
    const { root } = mount(base({ pending: signPending({ pageLabel: 'Revoke old laptop' } as never) }));
    expect(q(root, '.origin').textContent).toMatch(/^From http:\/\/localhost:5173 \(this line is written by the extension/);
    expect(q(root, '.page-label').textContent).toBe('From the page, untrusted: Revoke old laptop');
    expect(q(root, '.summary').textContent).toContain('11111111-1111-4111-8111-111111111111');
    expect(root.querySelector('#sign-passphrase')).toBeNull();
  });

  it('Sign is disabled until the delay after the first display, and sends the digest of the request on screen', async () => {
    const { root, popup, calls } = mount(base({ pending: signPending({ enabledAt: NOW + 600 } as never) }));
    const sign = q<HTMLButtonElement>(root, '#sign');
    expect(sign.disabled).toBe(true);
    popup.update(base({ now: NOW + 600, pending: signPending({ enabledAt: NOW + 600 } as never) }));
    expect(sign.disabled).toBe(false);
    sign.click();
    await flush();
    expect(calls).toEqual([['approve', { id: 'req-1', digest: 'd'.repeat(64) }]]);
  });

  it('asks the passphrase only when needed, sends it once and clears the field', async () => {
    const { root, calls } = mount(base({ pending: signPending({ needsPassphrase: true } as never) }));
    const field = q<HTMLInputElement>(root, '#sign-passphrase');
    field.value = 'pp one';
    q<HTMLButtonElement>(root, '#sign').click();
    expect(field.value).toBe('');
    await flush();
    expect(calls).toEqual([['approve', { id: 'req-1', digest: 'd'.repeat(64), passphrase: 'pp one' }]]);
  });

  it('keeps what the user typed while only the clock moves', () => {
    const view = base({ pending: signPending({ needsPassphrase: true } as never) });
    const { root, popup } = mount(view);
    q<HTMLInputElement>(root, '#sign-passphrase').value = 'half typed';
    popup.update({ ...view, now: NOW + 5000 });
    expect(q<HTMLInputElement>(root, '#sign-passphrase').value).toBe('half typed');
  });

  it('draws a hostile label and hostile command as text, never as markup', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const view = base({ pending: signPending({ pageLabel: evil } as never) });
    const { root } = mount(view);
    expect(root.querySelector('img')).toBeNull();
    expect(q(root, '.page-label').textContent).toContain(evil);
  });

  it('Refuse sends the refusal; a hidden granted item offers "Show the full list"', async () => {
    const hidden = signPending();
    (hidden as { decision: { requireFullView: boolean } }).decision.requireFullView = true;
    const { root, calls } = mount(base({ pending: hidden }));
    q<HTMLButtonElement>(root, '#show-full').click();
    q<HTMLButtonElement>(root, '#refuse').click();
    await flush();
    expect(calls).toEqual([['showFull', 'req-1'], ['refuse', 'req-1']]);
  });
});

describe('pairing request', () => {
  const pair = (needsKeyFile: boolean) =>
    ({ kind: 'pair', id: 'p1', origin: 'http://localhost:5173', adminKeyId: 'b'.repeat(32), adminPublicKey: 'A'.repeat(43), needsKeyFile, digest: 'pair:x', enabledAt: NOW }) as never;

  it('asks the key id typed in, the key file, the passphrase, and a SEPARATE unticked box for sign-only', async () => {
    const { root, calls } = mount(base({ paired: false, keyId: null, origins: [], hint: null, pending: pair(true) }));
    expect(q<HTMLInputElement>(root, '#sign-only').checked).toBe(false);
    q<HTMLInputElement>(root, '#typed-key-id').value = 'b'.repeat(32);
    q<HTMLTextAreaElement>(root, '#key-file').value = '{"v":2}';
    q<HTMLInputElement>(root, '#pair-passphrase').value = 'pp';
    q<HTMLButtonElement>(root, '#pair').click();
    await flush();
    expect(calls).toEqual([['approvePair', { id: 'p1', passphrase: 'pp', typedKeyId: 'b'.repeat(32), enableSignOnly: false, keyFile: '{"v":2}' }]]);
  });

  it('a second origin of the same key has no key file field', () => {
    const { root } = mount(base({ pending: pair(false) }));
    expect(root.querySelector('#key-file')).toBeNull();
  });
});

describe('sign-only setting', () => {
  it('on: switching off needs the passphrase typed here', async () => {
    const { root, calls } = mount(base({ signOnlyWithExtension: true }));
    q<HTMLInputElement>(root, '#sign-only-passphrase').value = 'pp';
    q<HTMLButtonElement>(root, '#sign-only-off').click();
    await flush();
    expect(calls).toEqual([['setSignOnly', [false, 'pp']]]);
  });

  it('off: switching on is one click', async () => {
    const { root, calls } = mount(base());
    q<HTMLButtonElement>(root, '#sign-only-on').click();
    await flush();
    expect(calls).toEqual([['setSignOnly', true]]);
  });
});

describe('unpair and erase (spec question 16)', () => {
  it('paired: Unpair asks first (what goes, what stays), and only the confirmation sends reset with confirmed true', async () => {
    const { root, calls } = mount(base());
    q<HTMLButtonElement>(root, '#unpair').click();
    expect(calls).toEqual([]);
    expect(root.textContent).toMatch(/key file/);
    expect(root.textContent).toMatch(/durations are kept/);
    q<HTMLButtonElement>(root, '#unpair-confirm').click();
    await flush();
    expect(calls).toEqual([['reset', ['unpair', true]]]);
  });

  it('Cancel leaves everything as it was and sends nothing', async () => {
    const { root, calls } = mount(base());
    q<HTMLButtonElement>(root, '#unpair').click();
    q<HTMLButtonElement>(root, '#unpair-cancel').click();
    expect(root.querySelector('#unpair-confirm')).toBeNull();
    expect(root.querySelector('#unpair')).not.toBeNull();
    await flush();
    expect(calls).toEqual([]);
  });

  it('not paired: nothing to unpair', () => {
    const { root } = mount(base({ paired: false, keyId: null, origins: [], hint: null }));
    expect(root.querySelector('#unpair')).toBeNull();
  });

  it('a damaged store is a screen of its own: the cause in clear, one Erase button that asks first, then sends reset erase', async () => {
    document.body.replaceChildren();
    const root = document.createElement('div');
    document.body.append(root);
    const { actions, calls } = actionsSpy();
    const popup = createPopup(document, root, actions);
    popup.onRefresh(async () => {});
    popup.fail("the extension's stored data is damaged (customMinutes: not a list)", { erase: true });
    expect(root.querySelector('[role=alert]')?.textContent).toContain('customMinutes');
    q<HTMLButtonElement>(root, '#erase').click();
    expect(calls).toEqual([]);
    expect(root.textContent).toMatch(/pairing.*durations/s);
    q<HTMLButtonElement>(root, '#erase-confirm').click();
    await flush();
    expect(calls).toEqual([['reset', ['erase', true]]]);
  });

  it('a failure that is not damaged data offers no erase', () => {
    document.body.replaceChildren();
    const root = document.createElement('div');
    document.body.append(root);
    const popup = createPopup(document, root, actionsSpy().actions);
    popup.fail('the key holder is not reachable');
    expect(root.querySelector('#erase')).toBeNull();
  });
});

describe('the damaged screen is asked again every second by the glue', () => {
  it('drawing the same failure again keeps the confirmation the human is reading', () => {
    document.body.replaceChildren();
    const root = document.createElement('div');
    document.body.append(root);
    const popup = createPopup(document, root, actionsSpy().actions);
    popup.fail('damaged (customMinutes: not a list)', { erase: true });
    q<HTMLButtonElement>(root, '#erase').click();
    expect(root.querySelector('#erase-confirm')).not.toBeNull();
    popup.fail('damaged (customMinutes: not a list)', { erase: true });
    popup.fail('damaged (customMinutes: not a list)', { erase: true });
    expect(root.querySelector('#erase-confirm')).not.toBeNull();
  });
});
