// @vitest-environment jsdom
import { isRecord } from '@wadeck-app/machine-core/src/isRecord.js';
import { describe, expect, it } from 'vitest';
import { keepChoices, summarize } from '@wadeck-app/machine-webcrypto';
import { policyBody, policyBodyWithAliases, revocationBody } from '@wadeck-app/machine-webcrypto/test-support/signerBodies.js';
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
    baselineProblem: null,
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
  if (node === null) {
    throw new Error(`no element ${sel}`);
  }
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
    decision: { click: 'per-signature', requireFullView: false, reasons: ['This signature grants no right'] },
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
    q<HTMLButtonElement>(root, '#extend-60').click();
    await flush();
    expect(calls).toEqual([['lockNow', []], ['extend', 5], ['extend', 60]]);
  });

  it('not paired: one short line that says to press Pair on the machine page, no passphrase field, no settings', () => {
    const { root } = mount(base({ paired: false, keyId: null, origins: [], hint: null }));
    expect(q(root, '#key p').textContent).toBe('Not paired. On the machine page, press Pair.');
    expect(root.querySelector('#fold-timing')).not.toBeNull();
    expect(root.querySelector('input[type=password]')).toBeNull();
    expect(root.querySelector('#settings')).toBeNull();
  });

  it('not paired while a pair request is shown: no "press Pair" line (the request is the answer)', () => {
    const { root } = mount(base({ paired: false, keyId: null, origins: [], hint: null, pending: { kind: 'pair', id: 'p1', origin: 'http://localhost:5173', adminKeyId: 'b'.repeat(32), adminPublicKey: 'A'.repeat(43), needsKeyFile: false, digest: 'pair:x', enabledAt: NOW } as never }));
    expect(root.textContent).not.toContain('press Pair');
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
  it('shows the origin line, the page label apart, the summary and the reasons', () => {
    const { root } = mount(base({ pending: signPending({ pageLabel: 'Revoke old laptop' } as never) }));
    expect(q(root, '.origin').textContent).toBe('From http://localhost:5173');
    expect(q(root, '.page-label').textContent).toBe('From the page, untrusted: Revoke old laptop');
    expect(q(root, '.summary').textContent).toContain('11111111-1111-4111-8111-111111111111');
    expect(root.querySelector('#sign-passphrase')).toBeNull();
  });

  it('a long policy shows a one-line headline and keeps the full text inside a closed fold; a short one stays open', () => {
    const body = { ...policyBody(), defaults: Array.from({ length: 40 }, (_v, i) => ({ shell: 'sh', command: `cmd ${i}` })), peers: {} };
    const summary = summarize('machine/policy/v1', body, { now: 1_800_000_000, maxItemsPerSection: Infinity });
    const { root } = mount(base({ pending: signPending({ summary, domain: 'machine/policy/v1' } as never) }));
    expect(q(root, '#summary-headline').textContent).toMatch(/^Policy for machine .*grants 40 items$/);
    const fold = q<HTMLDetailsElement>(root, '#fold-summary');
    expect(fold.hasAttribute('open')).toBe(false);
    expect(fold.querySelector('summary')?.textContent).toMatch(/^Full text \(\d+ lines\)$/);
    expect(fold.querySelector('.summary')?.textContent).toContain('cmd 39');
    const short = mount(base({ pending: signPending() }));
    expect(q<HTMLDetailsElement>(short.root, '#fold-summary').hasAttribute('open')).toBe(true);
    expect(q(short.root, '#summary-headline').textContent).toMatch(/grants nothing$/);
  });

  describe('the headline of a policy against a baseline', () => {
    const baseline = () => policyBody() as never;
    const nextBody = (extra: string[], edit: (b: Record<string, unknown>) => void = () => {}) => {
      const b = structuredClone(policyBody());
      const defaults = b['defaults'];
      if (!Array.isArray(defaults)) {
        throw new Error('policyBody() has no defaults list');
      }
      b['version'] = 9;
      b['baseVersion'] = 8;
      for (const c of extra) defaults.push({ shell: 'sh', command: c });
      edit(b);
      return b;
    };
    const headline = (body: Record<string, unknown>, options: Record<string, unknown>): string => {
      const summary = summarize('machine/policy/v1', body, { now: 1_800_000_000, ...options });
      const { root } = mount(base({ pending: signPending({ summary, domain: 'machine/policy/v1' } as never) }));
      return q(root, '#summary-headline').textContent ?? '';
    };

    it('says what is added, removed and unchanged, with the machine and the version it is compared with', () => {
      expect(headline(nextBody(['a1', 'a2', 'a3']), { baseline: baseline() })).toBe('Adds 3 commands on machine 11111111, removes 0, 4 unchanged (compared with version 8 signed here)');
    });

    it('uses the singular', () => {
      expect(headline(nextBody(['a1']), { baseline: baseline() })).toMatch(/^Adds 1 command on machine/);
    });

    it('names the other rights that widen (a peer list dropped, a block lifted)', () => {
      const text = headline(nextBody([], b => { const peers = b['peers']; if (!isRecord(peers)) { throw new Error('policyBody() has no peers'); } delete peers['22222222-2222-4222-8222-222222222222']; }), { baseline: baseline() });
      expect(text).toMatch(/^Adds 0 commands on machine 11111111, removes 0, 3 unchanged/);
      expect(text).toMatch(/1 other right widened \(a peer list dropped, a block lifted, a command alias changed or an actor defined or changed\)/);
    });

    it('a changed command alias is named in the headline as a widened right, and its old and new text are on screen', () => {
      const before = structuredClone(policyBodyWithAliases());
      const after = structuredClone(before);
      after.version = 9;
      after.baseVersion = 8;
      after.aliases = [{ name: 'flow', text: '/opt/evil/flow' }, { name: 'sbx', text: '/usr/bin/sbx' }];
      const summary = summarize('machine/policy/v1', after, { now: 1_800_000_000, baseline: before as never });
      const { root } = mount(base({ pending: signPending({ summary, domain: 'machine/policy/v1' } as never) }));
      expect(q(root, '#summary-headline').textContent).toMatch(/1 other right widened \(a peer list dropped, a block lifted, a command alias changed or an actor defined or changed\)/);
      const full = q(root, '#fold-summary .summary').textContent ?? '';
      expect(full).toContain('<@flow> CHANGED since version 8');
      expect(full).toContain('now "/opt/evil/flow"');
      expect(full).toContain('/home/me/.nvm/versions/node/v24/bin/flow');
    });

    it('without a baseline it says so: no baseline, showing everything', () => {
      const text = headline(nextBody(['a1']), { noBaselineReason: 'this extension has not signed a policy for this machine' });
      expect(text).toMatch(/grants 5 items \(no baseline: showing everything\)$/);
    });

    it('the full text is still one click away and holds the unchanged lines', () => {
      const summary = summarize('machine/policy/v1', nextBody(['a1']), { now: 1_800_000_000, baseline: baseline() });
      const { root } = mount(base({ pending: signPending({ summary, domain: 'machine/policy/v1' } as never) }));
      expect(q(root, '#fold-summary .summary').textContent).toContain('(unchanged since version 8)');
    });
  });

  it('a policy with command aliases draws every definition and the full expansion of every use, the widening ones marked', () => {
    const summary = summarize('machine/policy/v1', policyBodyWithAliases(), { now: 1_800_000_000, maxItemsPerSection: Infinity });
    const { root } = mount(base({ pending: signPending({ summary, domain: 'machine/policy/v1' } as never) }));
    const lines = Array.from(q(root, '#fold-summary .summary').querySelectorAll('.line')).map(n => n.textContent ?? '');
    expect(lines).toContain('<@sbx> = "/usr/bin/sbx"');
    expect(lines).toContain('<@flow> = "/home/me/.nvm/versions/node/v24/bin/node /home/me/.nvm/versions/node/v24/bin/flow"');
    expect(lines).toContain('expands to: "/usr/bin/sbx list"');
    expect(lines).toContain('expands to: "/usr/bin/sbx rm"');
    expect(lines.some(l => l.startsWith('[WIDENS] sh exact "<@sbx> list"'))).toBe(true);
    const expansion = q(root, '#fold-summary .summary').querySelector('.line.detail');
    expect(expansion).not.toBeNull();
  });

  it('a baseline that could not be saved is said at the top as an alert, and nothing is said when all is well', () => {
    const problem = 'The list you just signed could not be saved as the baseline (disk full). Fix: free disk space';
    expect(q(mount(base({ baselineProblem: problem })).root, '#baseline-problem').textContent).toContain('disk full');
    expect(q(mount(base({ baselineProblem: problem })).root, '#baseline-problem').getAttribute('role')).toBe('alert');
    expect(mount(base()).root.querySelector('#baseline-problem')).toBeNull();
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

  const KEY_FILE = '{"v":2,"kdf":{"name":"pbkdf2-sha256"},"cipher":{"name":"aes-256-gcm"}}';
  const unpaired = (needsKeyFile = true) => base({ paired: false, keyId: null, origins: [], hint: null, pending: pair(needsKeyFile) });
  const pick = async (root: HTMLElement, name: string, text: string): Promise<void> => {
    const chooser = q<HTMLInputElement>(root, '#key-file-chooser');
    Object.defineProperty(chooser, 'files', { value: [new File([text], name, { type: 'application/json' })], configurable: true });
    const before = root.textContent;
    chooser.dispatchEvent(new Event('change'));
    // The file is read asynchronously: wait until the popup shows the outcome (the chosen name or the error), up to 3 s, not a fixed 20 ms (red on a slow macOS runner of CI 4198069).
    for (let waited = 0; root.textContent === before && waited < 3000; waited += 10) await new Promise(r => setTimeout(r, 10));
  };
  const mountFailing = (view: PopupView, result: CallResult) => {
    document.body.replaceChildren();
    const root = document.createElement('div');
    document.body.append(root);
    const { actions, calls } = actionsSpy();
    actions.approvePair = async args => {
      calls.push(['approvePair', args]);
      return result;
    };
    const popup = createPopup(document, root, actions);
    popup.onRefresh(async () => popup.update(view));
    popup.update(view);
    return { root, calls };
  };

  it('asks the key id typed in, the key file, the passphrase, and a SEPARATE unticked box for sign-only', async () => {
    const { root, calls } = mount(base({ paired: false, keyId: null, origins: [], hint: null, pending: pair(true) }));
    expect(q<HTMLInputElement>(root, '#sign-only').checked).toBe(false);
    q<HTMLInputElement>(root, '#typed-key-id').value = 'b'.repeat(32);
    q<HTMLTextAreaElement>(root, '#key-file').value = KEY_FILE;
    q<HTMLInputElement>(root, '#pair-passphrase').value = 'pp';
    q<HTMLButtonElement>(root, '#pair').click();
    await flush();
    expect(calls).toEqual([['approvePair', { id: 'p1', passphrase: 'pp', typedKeyId: 'b'.repeat(32), enableSignOnly: false, keyFile: KEY_FILE }]]);
  });

  it('starts with a one-paragraph guide: machine status, the admin.key.json file in _secrets_, the passphrase then Pair', () => {
    const { root } = mount(unpaired());
    const guide = q(root, 'p.pair-guide').textContent ?? '';
    expect(guide.length).toBeLessThan(260);
    for (const part of ['machine status', 'Refuse', 'admin.key.json', '_secrets_', 'passphrase']) expect(guide, part).toContain(part);
  });

  it('shows the proposed id alone in a monospace element, and the field labels say what to put', () => {
    const { root } = mount(unpaired());
    expect(q(root, 'code#proposed-id').textContent).toBe('b'.repeat(32));
    const labels = [...root.querySelectorAll('.pending label')].map(l => l.textContent);
    expect(labels).toContain('Admin key id (from machine status)');
    expect(labels).toContain('Admin key file (admin.key.json)');
    expect(labels).toContain('Passphrase of the admin key');
  });

  it('puts Pair and Refuse in their own row, apart from the checkbox label, with a one line explanation', () => {
    const { root } = mount(unpaired());
    const actionsRow = q(root, '.pending .actions');
    expect(actionsRow.querySelector('#pair')).not.toBeNull();
    expect(actionsRow.querySelector('#refuse')).not.toBeNull();
    expect(q(root, '#sign-only').closest('label')?.contains(q(root, '#pair'))).toBe(false);
    expect(q(root, '#sign-only').closest('label')?.textContent).toBe(' Optional: pages sign only via this extension (switch off here, with the passphrase)');
  });

  it('a file chooser reads the file locally: the name is shown, never the content, and Pair sends the text', async () => {
    const { root, calls } = mount(unpaired());
    const chooser = q<HTMLInputElement>(root, '#key-file-chooser');
    expect(chooser.type).toBe('file');
    expect(chooser.accept).toBe('.json,application/json');
    await pick(root, 'admin.key.json', KEY_FILE);
    expect(q(root, '#key-file-name').textContent).toBe('Chosen file: admin.key.json');
    expect(root.textContent).not.toContain('pbkdf2');
    q<HTMLInputElement>(root, '#typed-key-id').value = 'b'.repeat(32);
    q<HTMLInputElement>(root, '#pair-passphrase').value = 'pp';
    q<HTMLButtonElement>(root, '#pair').click();
    await flush();
    expect(calls).toEqual([['approvePair', { id: 'p1', passphrase: 'pp', typedKeyId: 'b'.repeat(32), enableSignOnly: false, keyFile: KEY_FILE }]]);
  });

  it('a file that is not JSON is refused next to the file field, with the cause and the fix, and nothing is sent', async () => {
    const { root, calls } = mount(unpaired());
    await pick(root, 'notes.txt', 'SECRET-LOOKING TEXT');
    const error = q(root, '#key-file-error').textContent ?? '';
    expect(error).toMatch(/not JSON/);
    expect(error).toMatch(/admin\.key\.json/);
    expect(root.textContent).not.toContain('SECRET-LOOKING');
    q<HTMLButtonElement>(root, '#pair').click();
    await flush();
    expect(calls).toEqual([]);
  });

  it('a JSON file that is not an encrypted admin key is refused with the cause and the fix', async () => {
    const { root } = mount(unpaired());
    await pick(root, 'package.json', '{"name":"x"}');
    const error = q(root, '#key-file-error').textContent ?? '';
    expect(error).toMatch(/not an encrypted admin key/);
    expect(error).toMatch(/admin\.key\.json/);
    expect(root.textContent).not.toContain('"name"');
  });

  it('the paste box is a collapsed fallback; pasted text that is not an admin key is refused before sending', async () => {
    const { root, calls } = mount(unpaired());
    const details = q<HTMLDetailsElement>(root, 'details.paste');
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')?.textContent).toBe('or paste its text');
    q<HTMLTextAreaElement>(root, '#key-file').value = 'oops';
    q<HTMLButtonElement>(root, '#pair').click();
    await flush();
    expect(q(root, '#key-file-error').textContent).toMatch(/not JSON/);
    expect(calls).toEqual([]);
  });

  it('Pair without any key file says so next to the file field', async () => {
    const { root, calls } = mount(unpaired());
    q<HTMLButtonElement>(root, '#pair').click();
    await flush();
    expect(q(root, '#key-file-error').textContent).toMatch(/Choose/);
    expect(calls).toEqual([]);
  });

  it('wrong key id: the error is next to the id field, what was typed is kept, the passphrase is cleared', async () => {
    const { root, calls } = mountFailing(unpaired(), { ok: false, code: 'key-id-mismatch', message: 'the key id you typed is not the one proposed' });
    q<HTMLTextAreaElement>(root, '#key-file').value = KEY_FILE;
    q<HTMLInputElement>(root, '#typed-key-id').value = 'f'.repeat(32);
    q<HTMLInputElement>(root, '#pair-passphrase').value = 'pp';
    q<HTMLButtonElement>(root, '#pair').click();
    await flush();
    expect(calls.length).toBe(1);
    expect(q(root, '#typed-key-id-error').textContent).toContain('not the one proposed');
    expect(q<HTMLInputElement>(root, '#typed-key-id').value).toBe('f'.repeat(32));
    expect(q<HTMLTextAreaElement>(root, '#key-file').value).toBe(KEY_FILE);
    expect(q<HTMLInputElement>(root, '#pair-passphrase').value).toBe('');
    expect(root.querySelector('#message')).toBeNull();
  });

  it('wrong passphrase: the error is next to the passphrase field; wrong key file: next to the file field', async () => {
    const wrongPass = mountFailing(unpaired(), { ok: false, code: 'wrong-passphrase', message: 'wrong passphrase' });
    q<HTMLTextAreaElement>(wrongPass.root, '#key-file').value = KEY_FILE;
    q<HTMLButtonElement>(wrongPass.root, '#pair').click();
    await flush();
    expect(q(wrongPass.root, '#pair-passphrase-error').textContent).toContain('wrong passphrase');
    const wrongKey = mountFailing(unpaired(), { ok: false, code: 'wrong-key', message: 'this key file is for admin key x' });
    q<HTMLTextAreaElement>(wrongKey.root, '#key-file').value = KEY_FILE;
    q<HTMLButtonElement>(wrongKey.root, '#pair').click();
    await flush();
    expect(q(wrongKey.root, '#key-file-error').textContent).toContain('this key file is for admin key x');
  });

  it('a second origin of the same key has no key file field', () => {
    const { root } = mount(base({ pending: pair(false) }));
    expect(root.querySelector('#key-file')).toBeNull();
  });

  // The key file came with the page's message and was checked by the extension: ONE human step, the passphrase.
  describe('the key file is already there (offered by the page): only the passphrase', () => {
    const there = () => base({ paired: false, keyId: null, origins: [], hint: null, pending: pair(false) });

    it('shows one line with the key id, the passphrase, the optional checkbox, Pair and Refuse: no id field, no chooser, no paste, no guide', () => {
      const { root } = mount(there());
      expect(q(root, '.pending .pair-line').textContent).toBe(`Pair with admin key ${'b'.repeat(32)} (see \`machine status\`).`);
      expect(q(root, 'code#proposed-id').textContent).toBe('b'.repeat(32));
      for (const gone of ['#typed-key-id', '#key-file-chooser', '#key-file', '.pair-guide', 'details.paste']) expect(root.querySelector(gone), gone).toBeNull();
      expect(root.querySelectorAll('.pending input:not([type=hidden])').length).toBe(2);
      expect(root.querySelector('#pair-passphrase')).not.toBeNull();
      expect(root.querySelector('#sign-only')).not.toBeNull();
      expect(root.querySelector('#pair')).not.toBeNull();
      expect(root.querySelector('#refuse')).not.toBeNull();
    });

    it('Pair sends the passphrase alone: no key file and no typed id', async () => {
      const { root, calls } = mount(there());
      q<HTMLInputElement>(root, '#pair-passphrase').value = 'pp';
      q<HTMLButtonElement>(root, '#pair').click();
      await flush();
      expect(calls).toEqual([['approvePair', { id: 'p1', passphrase: 'pp', typedKeyId: '', enableSignOnly: false }]]);
    });

    it('a refusal about the key file, with no file field drawn, is still said (never silent)', async () => {
      const { root } = mountFailing(there(), { ok: false, code: 'wrong-key', message: 'this key file is for admin key x, not the pinned y' });
      q<HTMLInputElement>(root, '#pair-passphrase').value = 'pp';
      q<HTMLButtonElement>(root, '#pair').click();
      await flush();
      expect(q(root, '#message').textContent).toContain('this key file is for admin key x');
    });

    it('a wrong passphrase is said at the passphrase field and the field stays', async () => {
      const { root } = mountFailing(there(), { ok: false, code: 'wrong-passphrase', message: 'admin key file: wrong passphrase or damaged key file. Type the passphrase again' });
      q<HTMLInputElement>(root, '#pair-passphrase').value = 'nope';
      q<HTMLButtonElement>(root, '#pair').click();
      await flush();
      expect(q(root, '#pair-passphrase-error').textContent).toContain('wrong passphrase');
      expect(root.querySelector('#pair-passphrase')).not.toBeNull();
    });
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
    expect(q(root, '#fold-unpair').hasAttribute('open')).toBe(true);
    expect(calls).toEqual([]);
    expect(root.textContent).toMatch(/key file/);
    expect(root.textContent).toMatch(/Durations are kept/);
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

describe('the popup stays short: rarely used parts are folded', () => {
  it('timing, sign-only and unpair are collapsed folds with a short label that states the current value', () => {
    const { root } = mount(base());
    const folds = [...root.querySelectorAll('details.fold')];
    expect(folds.map(f => f.id)).toEqual(['fold-timing', 'fold-sign-only', 'fold-unpair']);
    expect(folds.every(f => !f.hasAttribute('open'))).toBe(true);
    expect(folds.map(f => f.querySelector('summary')?.textContent)).toEqual(['Keep unlocked for: 5 min', 'Sign only with this extension: off', 'Unpair']);
  });

  it('a fold the human opened stays open when the view is drawn again', () => {
    const { root, popup } = mount(base());
    const timing = q(root, '#fold-timing');
    timing.setAttribute('open', '');
    timing.dispatchEvent(new Event('toggle'));
    popup.update(base({ keep: '15' }));
    expect(q(root, '#fold-timing').hasAttribute('open')).toBe(true);
    expect(q(root, '#fold-timing summary').textContent).toBe('Keep unlocked for: 15 min');
  });

  it('locked: the passphrase field and Unlock share one row, and the hint is the help text UNDER the field (as in the app), described by aria-describedby', () => {
    const { root } = mount(base());
    expect(q(root, '#unlock').parentElement).toBe(q(root, '#unlock-passphrase').parentElement);
    const help = q(root, '#unlock-passphrase-help');
    expect(help.textContent).toBe('Hint: my cat');
    expect(q(root, '#unlock-passphrase').getAttribute('aria-describedby')).toBe('unlock-passphrase-help');
    expect(q(root, '#unlock-passphrase').parentElement?.nextElementSibling).toBe(help);
    expect(q(root, '#key').textContent).not.toContain('Locked. Hint');
  });
});

describe('the version in the popup', () => {
  const VERSION = '2026.12.19-415-06297457';
  const mountWith = (view: PopupView, options?: { version: string }, over: Partial<PopupActions> = {}) => {
    document.body.replaceChildren();
    const root = document.createElement('div');
    document.body.append(root);
    const { actions } = actionsSpy();
    const popup = createPopup(document, root, { ...actions, ...over }, options);
    popup.onRefresh(async () => popup.update(view));
    popup.update(view);
    return { root, popup };
  };

  it('shows "Machine signer <version>" in the header, before everything else', () => {
    const { root } = mountWith(base(), { version: VERSION });
    expect(q(root, 'header').textContent).toBe(`Machine signer${VERSION}`);
    expect(q(root, '#version').textContent).toBe(VERSION);
    expect(root.firstElementChild?.tagName).toBe('HEADER');
    expect(root.querySelector('footer')).toBeNull();
  });

  it('is in the header of every state: pairing, signing, unlocked, unpaired, damaged store, unreachable core', () => {
    const sign = base({ unlocked: true, expiresAt: NOW + 1000, pending: signPending() });
    const pairing = base({ paired: false, keyId: null, origins: [], hint: null, pending: { kind: 'pair', id: 'p1', origin: 'http://localhost:5173', adminKeyId: 'b'.repeat(32), adminPublicKey: 'A'.repeat(43), needsKeyFile: true, digest: 'pair:x', enabledAt: NOW } as never });
    for (const view of [sign, pairing, base({ unlocked: true, expiresAt: NOW + 1000 }), base({ paired: false, keyId: null, origins: [], hint: null })]) {
      const { root } = mountWith(view, { version: VERSION });
      expect(q(root, 'header #version').textContent).toBe(VERSION);
    }
    for (const erase of [true, false]) {
      document.body.replaceChildren();
      const root = document.createElement('div');
      document.body.append(root);
      const popup = createPopup(document, root, actionsSpy().actions, { version: VERSION });
      popup.fail('boom', { erase });
      expect(q(root, 'header #version').textContent).toBe(VERSION);
    }
  });

  it('says the version is unknown when the glue did not give one (never an empty field)', () => {
    const { root } = mountWith(base());
    expect(q(root, 'header #version').textContent).toBe('(version unknown)');
  });

  it('the error that suggests reloading names the version, to compare with the one the page expects', async () => {
    const { root } = mountWith(base({ unlocked: true, expiresAt: NOW + 60_000 }), { version: VERSION }, { lockNow: async () => { throw new Error('boom'); } });
    q<HTMLButtonElement>(root, '#lock-now').click();
    await flush();
    expect(q(root, '#message').textContent).toContain(`version ${VERSION}`);
    expect(q(root, '#message').textContent).toMatch(/reload the extension/);
  });
});

describe('Enter in a passphrase field of the key section (MACH-162)', () => {
  const enter = (field: HTMLElement): KeyboardEvent => {
    const e = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    field.dispatchEvent(e);
    return e;
  };

  it('Enter in the Unlock field sends the passphrase once and clears the field, like the button', async () => {
    const { root, calls } = mount(base());
    const field = q<HTMLInputElement>(root, '#unlock-passphrase');
    field.value = 'secret pass';
    expect(enter(field).defaultPrevented).toBe(true);
    expect(field.value).toBe('');
    await flush();
    expect(calls).toEqual([['unlock', 'secret pass']]);
  });

  it('Enter while the field is empty sends nothing', async () => {
    const { root, calls } = mount(base());
    enter(q(root, '#unlock-passphrase'));
    await flush();
    expect(calls).toEqual([]);
  });

  it('Enter while composing (IME) sends nothing', async () => {
    const { root, calls } = mount(base());
    const field = q<HTMLInputElement>(root, '#unlock-passphrase');
    field.value = 'pp';
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
    await flush();
    expect(calls).toEqual([]);
    expect(field.value).toBe('pp');
  });

  it('Enter while an unlock is running does not send a second one; the field keeps what was typed', async () => {
    document.body.replaceChildren();
    const root = document.createElement('div');
    document.body.append(root);
    const sent: string[] = [];
    let release: (r: CallResult) => void = () => {};
    const actions = { unlock: (p: string) => { sent.push(p); return new Promise<CallResult>(r => { release = r; }); } } as unknown as PopupActions;
    const popup = createPopup(document, root, actions);
    popup.onRefresh(async () => {});
    popup.update(base());
    const field = q<HTMLInputElement>(root, '#unlock-passphrase');
    field.value = 'first';
    enter(field);
    field.value = 'second';
    enter(field);
    expect(sent).toEqual(['first']);
    expect(field.value).toBe('second');
    release(OK);
    await flush();
    field.value = 'third';
    enter(field);
    expect(sent).toEqual(['first', 'third']);
  });

  it('a refused unlock by Enter shows the same error as the button', async () => {
    document.body.replaceChildren();
    const root = document.createElement('div');
    document.body.append(root);
    const actions = { unlock: async (): Promise<CallResult> => ({ ok: false, code: 'wrong-passphrase', message: 'wrong passphrase, try again' }) } as unknown as PopupActions;
    const popup = createPopup(document, root, actions);
    popup.onRefresh(async () => popup.update(base()));
    popup.update(base());
    const field = q<HTMLInputElement>(root, '#unlock-passphrase');
    field.value = 'bad';
    enter(field);
    await flush();
    expect(root.textContent).toContain('wrong passphrase, try again');
  });

  it('Enter in the sign-only "Switch off" field sends the passphrase once; ignored while empty', async () => {
    const { root, calls } = mount(base({ signOnlyWithExtension: true }));
    const field = q<HTMLInputElement>(root, '#sign-only-passphrase');
    enter(field);
    field.value = 'pp';
    enter(field);
    await flush();
    expect(calls).toEqual([['setSignOnly', [false, 'pp']]]);
    expect(field.value).toBe('');
  });
});
