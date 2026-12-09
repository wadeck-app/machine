import { formatCountdown } from '@wadeck-app/machine-webcrypto';
import type { CallResult, PopupView } from './signerCore.js';

// The popup, drawn from the view of the core. Plain DOM, text only: NOTHING from a page or from a body is ever put in markup (no innerHTML, no attribute that
// is built from a page value), so a hostile label or command cannot change what is drawn. The passphrase fields are cleared as soon as their action is sent.

export interface PopupActions {
  unlock(passphrase: string): Promise<CallResult>;
  lockNow(): Promise<CallResult>;
  extend(): Promise<CallResult>;
  setKeep(choice: string): Promise<CallResult>;
  addCustomMinutes(text: string): Promise<CallResult>;
  removeCustomMinutes(minutes: number): Promise<CallResult>;
  setSignOnly(value: boolean, passphrase?: string): Promise<CallResult>;
  approve(args: { id: string; digest: string; passphrase?: string }): Promise<CallResult>;
  approvePair(args: { id: string; keyFile?: string; passphrase: string; typedKeyId: string; enableSignOnly: boolean }): Promise<CallResult>;
  refuse(id: string): Promise<CallResult>;
  showFull(id: string): Promise<CallResult>;
  /** `unpair`: forget the pairing, keep the durations. `erase`: forget everything (also damaged data). The popup has asked the human first: `confirmed` is true only after that. */
  reset(scope: 'unpair' | 'erase', confirmed: boolean): Promise<CallResult>;
}

type Child = Node | string | null | undefined | false;

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, props: Record<string, string | boolean> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (typeof value === 'boolean') {
      if (value) node.setAttribute(key, '');
    } else {
      node.setAttribute(key, value);
    }
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === 'string' ? doc.createTextNode(child) : child);
  }
  return node;
}

/** What changes the STRUCTURE of the popup (not the countdown and the clock): when it is the same, the typed fields are kept. */
function structureKey(view: PopupView): string {
  const { now: _now, expiresAt: _expiresAt, ...rest } = view;
  const pending = view.pending === null ? null : { ...view.pending, enabledAt: 0 };
  return JSON.stringify({ ...rest, pending });
}

export function createPopup(doc: Document, root: HTMLElement, actions: PopupActions) {
  let lastKey = '';
  let last: PopupView | null = null;
  let message: { ok: boolean; text: string } | null = null;
  let countdownEl: HTMLElement | null = null;
  let signButton: HTMLButtonElement | null = null;
  let signEnabledAt = 0;
  // The reset the human is being asked to confirm, if any (the popup asks before it sends anything).
  let confirming: 'unpair' | 'erase' | null = null;

  const say = (result: CallResult): void => {
    message = result.ok ? (result.message === undefined ? null : { ok: true, text: result.message }) : { ok: false, text: result.message };
  };

  async function run(action: () => Promise<CallResult>, refresh: () => Promise<void>): Promise<void> {
    let result: CallResult;
    try {
      result = await action();
    } catch (e) {
      result = { ok: false, code: 'internal', message: `the extension did not answer: ${(e as Error).message}. Close and reopen this window; if it persists, reload the extension from chrome://extensions` };
    }
    say(result);
    await refresh();
  }

  let refreshHook: () => Promise<void> = async () => {};

  const button = (label: string, onClick: () => void, extra: Record<string, string | boolean> = {}): HTMLButtonElement => {
    const b = el(doc, 'button', { type: 'button', ...extra }, label);
    b.addEventListener('click', onClick);
    return b;
  };

  const passphraseField = (view: PopupView, id: string): HTMLInputElement => {
    const input = el(doc, 'input', { type: 'password', id, autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Passphrase of the admin key' });
    return input;
  };

  function drawSummary(view: PopupView): HTMLElement {
    const section = el(doc, 'section', { class: 'summary' });
    if (view.pending?.kind !== 'sign') return section;
    const p = view.pending;
    for (const line of p.summary.lines) {
      const row = el(doc, 'div', { class: `line ${line.kind}${line.widens ? ' widens' : ''}`, style: `padding-left:${line.indent * 16}px;white-space:pre-wrap;` }, line.widens ? '[WIDENS] ' : '', line.text);
      section.append(row);
    }
    for (const note of p.summary.notShown) section.append(el(doc, 'div', { class: 'line not-shown' }, `Not shown: ${note}`));
    return section;
  }

  function drawPending(view: PopupView): HTMLElement | null {
    const p = view.pending;
    if (p === null) return null;
    const box = el(doc, 'section', { class: 'pending', id: 'pending' });
    signEnabledAt = p.enabledAt;
    box.append(el(doc, 'h2', {}, p.kind === 'sign' ? 'A page asks to sign' : p.kind === 'pair' ? 'A page asks to pair this extension' : 'A page asks to keep the key unlocked longer'));
    box.append(el(doc, 'p', { class: 'origin' }, `From ${p.origin} (this line is written by the extension, not by the page)`));
    const refuse = button('Refuse', () => void run(() => actions.refuse(p.id), refreshHook), { id: 'refuse' });
    if (p.kind === 'sign') {
      if (p.pageLabel !== null) box.append(el(doc, 'p', { class: 'page-label' }, 'From the page, untrusted: ', p.pageLabel));
      box.append(drawSummary(view));
      for (const reason of p.decision.reasons) box.append(el(doc, 'p', { class: 'reason' }, reason));
      if (p.decision.requireFullView) box.append(button('Show the full list', () => void run(() => actions.showFull(p.id), refreshHook), { id: 'show-full' }));
      const pass = p.needsPassphrase ? passphraseField(view, 'sign-passphrase') : null;
      if (pass !== null) {
        if (view.hint !== null) box.append(el(doc, 'p', { class: 'hint' }, `Hint: ${view.hint}`));
        box.append(el(doc, 'label', {}, 'Passphrase ', pass));
      }
      signButton = button('Sign', () => {
        const passphrase = pass?.value;
        if (pass !== null) pass.value = '';
        void run(() => actions.approve({ id: p.id, digest: p.digest, ...(passphrase !== undefined && passphrase !== '' ? { passphrase } : {}) }), refreshHook);
      }, { id: 'sign' });
      box.append(signButton, refuse);
    } else if (p.kind === 'pair') {
      box.append(el(doc, 'p', {}, `Proposed admin key id: ${p.adminKeyId}`));
      box.append(el(doc, 'p', {}, 'Compare it with `machine status` on this machine, and type it below. Refuse if it differs.'));
      const typed = el(doc, 'input', { type: 'text', id: 'typed-key-id', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Admin key id, typed' });
      const file = p.needsKeyFile ? el(doc, 'textarea', { id: 'key-file', rows: '4', 'aria-label': 'Admin key file, pasted' }) : null;
      const pass = passphraseField(view, 'pair-passphrase');
      const sign = el(doc, 'input', { type: 'checkbox', id: 'sign-only' });
      box.append(el(doc, 'label', {}, 'Admin key id ', typed));
      if (file !== null) box.append(el(doc, 'label', {}, 'Admin key file (paste its text) ', file));
      if (view.hint !== null) box.append(el(doc, 'p', { class: 'hint' }, `Hint: ${view.hint}`));
      box.append(el(doc, 'label', {}, 'Passphrase ', pass));
      box.append(el(doc, 'label', {}, sign, ' From now on, pages must sign only with this extension (you can switch this off here, with the passphrase)'));
      signButton = button('Pair', () => {
        const passphrase = pass.value;
        pass.value = '';
        void run(() => actions.approvePair({ id: p.id, passphrase, typedKeyId: typed.value, enableSignOnly: sign.checked, ...(file !== null ? { keyFile: file.value } : {}) }), refreshHook);
      }, { id: 'pair' });
      box.append(signButton, refuse);
    } else {
      box.append(el(doc, 'p', {}, `The page asks for a longer window than the current one (${p.from} to ${p.to}). A page cannot lengthen it by itself.`));
      signButton = button('Allow', () => void run(() => actions.approve({ id: p.id, digest: p.digest }), refreshHook), { id: 'sign' });
      box.append(signButton, refuse);
    }
    return box;
  }

  function drawKey(view: PopupView): HTMLElement {
    const box = el(doc, 'section', { class: 'key', id: 'key' });
    box.append(el(doc, 'h2', {}, 'Admin key'));
    if (!view.paired) {
      box.append(el(doc, 'p', {}, 'Not paired. Open the machine admin page and choose "Pair the extension": the page proposes the key, you confirm it here.'));
      return box;
    }
    box.append(el(doc, 'p', {}, `Key id ${view.keyId ?? ''}, paired with ${view.origins.join(', ')}`));
    if (view.unlocked) {
      countdownEl = el(doc, 'span', { id: 'countdown' });
      box.append(el(doc, 'p', {}, 'Unlocked, locks in ', countdownEl));
      box.append(button('Lock now', () => void run(() => actions.lockNow(), refreshHook), { id: 'lock-now' }), button('Extend by 5 min', () => void run(() => actions.extend(), refreshHook), { id: 'extend' }));
    } else if (view.pending === null || view.pending.kind !== 'sign') {
      box.append(el(doc, 'p', {}, 'Locked.'));
      if (view.hint !== null) box.append(el(doc, 'p', { class: 'hint' }, `Hint: ${view.hint}`));
      const pass = passphraseField(view, 'unlock-passphrase');
      box.append(el(doc, 'label', {}, 'Passphrase ', pass));
      box.append(
        button('Unlock', () => {
          const passphrase = pass.value;
          pass.value = '';
          void run(() => actions.unlock(passphrase), refreshHook);
        }, { id: 'unlock' }),
      );
    }
    return box;
  }

  function drawTiming(view: PopupView): HTMLElement {
    const box = el(doc, 'section', { class: 'timing', id: 'timing' });
    box.append(el(doc, 'h2', {}, 'Keep unlocked for'));
    const select = el(doc, 'select', { id: 'keep', 'aria-label': 'Keep unlocked for' });
    for (const o of view.options) {
      const opt = el(doc, 'option', { value: o.value }, o.custom ? `${o.label} (yours)` : o.label);
      if (o.value === view.keep) opt.setAttribute('selected', '');
      select.append(opt);
    }
    select.addEventListener('change', () => void run(() => actions.setKeep(select.value), refreshHook));
    box.append(select);
    const input = el(doc, 'input', { type: 'text', id: 'custom-minutes', inputmode: 'numeric', autocomplete: 'off', 'aria-label': 'A duration of your own, in minutes' });
    box.append(el(doc, 'label', {}, `Add a duration, in minutes (${view.limits.minMinutes} to ${view.limits.maxMinutes}, at most ${view.limits.maxCount} of yours) `, input));
    box.append(button('Add', () => void run(() => actions.addCustomMinutes(input.value.trim()), refreshHook), { id: 'add-custom' }));
    for (const m of view.customMinutes) {
      box.append(el(doc, 'div', { class: 'custom' }, `${m} min `, button('Remove', () => void run(() => actions.removeCustomMinutes(m), refreshHook), { 'data-minutes': String(m) })));
    }
    return box;
  }

  function drawSettings(view: PopupView): HTMLElement | null {
    if (!view.paired) return null;
    const box = el(doc, 'section', { class: 'settings', id: 'settings' });
    box.append(el(doc, 'h2', {}, 'Sign only with this extension'));
    if (view.signOnlyWithExtension) {
      box.append(el(doc, 'p', {}, 'On: the machine pages show no passphrase field. This is a reminder for you, not a lock: a hostile page script could still draw its own field.'));
      const pass = passphraseField(view, 'sign-only-passphrase');
      box.append(el(doc, 'label', {}, 'Passphrase to switch it off ', pass));
      box.append(
        button('Switch off', () => {
          const passphrase = pass.value;
          pass.value = '';
          void run(() => actions.setSignOnly(false, passphrase), refreshHook);
        }, { id: 'sign-only-off' }),
      );
    } else {
      box.append(el(doc, 'p', {}, 'Off: pages can also ask for the passphrase themselves.'));
      box.append(button('Switch on', () => void run(() => actions.setSignOnly(true), refreshHook), { id: 'sign-only-on' }));
    }
    return box;
  }

  /** A reset asks first: what goes, what stays, then one confirmation. No passphrase: a reset only removes the power to sign. */
  function drawReset(scope: 'unpair' | 'erase', section: HTMLElement, startId: string, startLabel: string, what: string, confirmLabel: string): HTMLElement {
    if (confirming !== scope) {
      section.append(button(startLabel, () => {
        confirming = scope;
        redraw();
      }, { id: startId }));
      return section;
    }
    section.append(el(doc, 'p', {}, what));
    section.append(
      button(confirmLabel, () => {
        confirming = null;
        void run(() => actions.reset(scope, true), refreshHook);
      }, { id: `${startId}-confirm` }),
      button('Cancel', () => {
        confirming = null;
        redraw();
      }, { id: `${startId}-cancel` }),
    );
    return section;
  }

  function redraw(): void {
    lastKey = '';
    if (last !== null) build(last);
    else if (erasing !== null) root.replaceChildren(...erasing());
  }

  function drawUnpair(view: PopupView): HTMLElement | null {
    if (!view.paired) return null;
    const box = el(doc, 'section', { class: 'unpair', id: 'unpair-section' }, el(doc, 'h2', {}, 'Unpair'));
    return drawReset('unpair', box, 'unpair', 'Unpair this extension', 'This erases the copy of the key file, the paired pages and the "sign only with this extension" setting, and locks the key. Your durations are kept. The key file on this machine is untouched: to sign again, pair from the machine page.', 'Yes, unpair');
  }

  /** The screen of a damaged store: the only action is to erase it. */
  function drawErase(): HTMLElement {
    const box = el(doc, 'section', { class: 'erase', id: 'erase-section' });
    return drawReset('erase', box, 'erase', "Erase the extension's data", 'This erases everything the extension stored: the pairing, the copy of the key file and your durations. The key file on this machine is untouched. Pair again from the machine page afterwards.', 'Yes, erase everything');
  }
  let erasing: (() => Node[]) | null = null;

  function build(view: PopupView): void {
    countdownEl = null;
    signButton = null;
    const parts: Child[] = [
      el(doc, 'h1', {}, 'Machine signer'),
      message === null ? null : el(doc, 'p', { class: message.ok ? 'notice' : 'error', role: message.ok ? 'status' : 'alert', id: 'message' }, message.text),
      drawPending(view),
      drawKey(view),
      drawTiming(view),
      drawSettings(view),
      drawUnpair(view),
    ];
    root.replaceChildren(...parts.filter((p): p is Node => p !== null && p !== undefined && p !== false && typeof p !== 'string'));
  }

  function tick(view: PopupView): void {
    if (countdownEl !== null && view.expiresAt !== null) countdownEl.textContent = formatCountdown(view.expiresAt - view.now);
    if (signButton !== null) {
      // Sign stays disabled for a short time after the request was first shown (review H3).
      if (view.now < signEnabledAt) signButton.setAttribute('disabled', '');
      else signButton.removeAttribute('disabled');
    }
  }

  return {
    /** Draws `view`; the typed fields survive an update that only moves the clock. */
    update(view: PopupView): void {
      last = view;
      erasing = null;
      const key = structureKey(view) + JSON.stringify(message) + String(confirming);
      if (key !== lastKey) {
        lastKey = key;
        build(view);
      }
      tick(view);
    },
    /** What to call to read the view again after an action (the glue sets it). */
    onRefresh(hook: () => Promise<void>): void {
      refreshHook = hook;
    },
    /** A failure of the popup itself (the core does not answer): said in the window. */
    fail(text: string, options: { erase?: boolean } = {}): void {
      if (options.erase === true) {
        // The stored data cannot be read: nothing else can be drawn, and the way out is a reset. The popup asks again every second: the same screen is not drawn again
        // (the confirmation the human is reading would vanish).
        const shown = `erase:${text}:${String(confirming)}`;
        if (erasing !== null && lastKey === shown) return;
        if (erasing === null) confirming = null;
        last = null;
        erasing = () => [el(doc, 'h1', {}, 'Machine signer'), el(doc, 'p', { class: 'error', role: 'alert' }, text), drawErase()];
        lastKey = `erase:${text}:${String(confirming)}`;
        root.replaceChildren(...erasing());
        return;
      }
      message = { ok: false, text };
      lastKey = '';
      if (last !== null) this.update(last);
      else root.replaceChildren(el(doc, 'p', { class: 'error', role: 'alert' }, text));
    },
  };
}
