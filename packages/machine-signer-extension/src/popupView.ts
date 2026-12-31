import { formatCountdown, type Summary } from '@wadeck-app/machine-webcrypto';
import type { CallResult, PopupView, SignManyPendingView, SignPendingView } from './signerCore.js';

// The popup, drawn from the view of the core. Plain DOM, text only: NOTHING from a page or from a body is ever put in markup (no innerHTML, no attribute that
// is built from a page value), so a hostile label or command cannot change what is drawn. The passphrase fields are cleared as soon as their action is sent.

export interface PopupActions {
  unlock(passphrase: string): Promise<CallResult>;
  lockNow(): Promise<CallResult>;
  extend(minutes: number): Promise<CallResult>;
  setKeep(choice: string): Promise<CallResult>;
  addCustomMinutes(text: string): Promise<CallResult>;
  removeCustomMinutes(minutes: number): Promise<CallResult>;
  approve(args: { id: string; digest: string; passphrase?: string }): Promise<CallResult>;
  approvePair(args: { id: string; keyFile?: string; passphrase: string; typedKeyId: string }): Promise<CallResult>;
  refuse(id: string): Promise<CallResult>;
  showFull(id: string): Promise<CallResult>;
  /** `unpair`: forget the pairing, keep the durations. `erase`: forget everything (also damaged data). The popup has asked the human first: `confirmed` is true only after that. */
  reset(scope: 'unpair' | 'erase', confirmed: boolean): Promise<CallResult>;
}

type PairField = 'id' | 'file' | 'passphrase';
interface PairDraft {
  id: string;
  typed: string;
  /** Text of the chosen file (encrypted key, kept in memory only, never drawn). */
  fileText: string;
  fileName: string;
  paste: string;
  errors: Partial<Record<PairField, string>>;
}

// Same bound as the core (64 KiB): a larger file cannot be an admin key file.
const MAX_KEY_FILE_CHARS = 64 * 1024;

const SUMMARY_OPEN_MAX = 8;
/** How long "Signed" stays readable before the window closes itself (spec 18.1). A request that arrives meanwhile keeps the window open. */
export const CLOSE_AFTER_MS = 1500;
const WHERE_IS_THE_KEY_FILE = 'choose `admin.key.json` in the `_secrets_` folder of your machine config folder (`machine status` prints it as `config:`)';

/** A first look at a chosen or pasted file, before the passphrase is involved: null when it looks like an encrypted admin key. Never repeats the content. */
function checkKeyFile(text: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return `this file is not JSON text, so it is not the admin key file: ${WHERE_IS_THE_KEY_FILE}`;
  }
  const part = (value: unknown): value is { name: unknown } => typeof value === 'object' && value !== null && !Array.isArray(value);
  const o = parsed as { v?: unknown; kdf?: unknown; cipher?: unknown } | null;
  if (typeof o !== 'object' || o === null || Array.isArray(o) || typeof o.v !== 'number' || !part(o.kdf) || !part(o.cipher)) {
    return `this JSON is not an encrypted admin key file (its version, kdf and cipher parts are missing): ${WHERE_IS_THE_KEY_FILE}`;
  }
  return null;
}

/** The field a refusal of `approvePair` belongs to; null for a refusal that is about the whole request. */
function pairFieldOf(code: string): PairField | null {
  if (code === 'key-id-mismatch') {
    return 'id';
  }
  if (code === 'wrong-passphrase') {
    return 'passphrase';
  }
  if (code === 'wrong-key' || code === 'key-file-needed' || code === 'key-file-too-large') {
    return 'file';
  }
  return null;
}

type Child = Node | string | null | undefined | false;

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, props: Record<string, string | boolean> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (typeof value === 'boolean') {
      if (value) {
        node.setAttribute(key, '');
      }
    } else {
      node.setAttribute(key, value);
    }
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) {
      continue;
    }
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

export function createPopup(doc: Document, root: HTMLElement, actions: PopupActions, options: { version?: string; close?: () => void } = {}) {
  const closeWindow = options.close ?? ((): void => doc.defaultView?.close());
  const versionText = options.version ?? '(version unknown)';
  const reloadHint = options.version === undefined ? 'reload the extension from chrome://extensions' : `reload the extension from chrome://extensions (this window is version ${options.version})`;
  // The version is in the header, next to the title: the first thing seen, in every state (the popup is long, a footer is scrolled out of sight).
  const drawHeader = (): HTMLElement => el(doc, 'header', { class: 'top' }, el(doc, 'h1', {}, 'Machine signer'), el(doc, 'span', { class: 'version', id: 'version' }, versionText));
  // Which folds the human opened: a redraw (every action refreshes the view) keeps them open.
  const openFolds = new Set<string>();
  const fold = (id: string, summary: string, forceOpen: boolean, ...content: Child[]): HTMLElement => {
    const d = el(doc, 'details', { class: 'fold', id }, el(doc, 'summary', {}, summary), ...content);
    if (forceOpen || openFolds.has(id)) {
      d.setAttribute('open', '');
    }
    d.addEventListener('toggle', () => {
      if (d.hasAttribute('open')) {
        openFolds.add(id);
      } else {
        openFolds.delete(id);
      }
    });
    return d;
  };
  let lastKey = '';
  let last: PopupView | null = null;
  let message: { ok: boolean; text: string } | null = null;
  let countdownEl: HTMLElement | null = null;
  let signButton: HTMLButtonElement | null = null;
  let signEnabledAt = 0;
  // What the human has typed or chosen in the pairing form: it survives a redraw (an error must not make them start again). The passphrase is never kept.
  let draft: PairDraft | null = null;
  // The reset the human is being asked to confirm, if any (the popup asks before it sends anything).
  let confirming: 'unpair' | 'erase' | null = null;
  // Where the keyboard goes when a request is drawn: the passphrase field (locked key), else Sign as soon as it can be pressed (unlocked key).
  let focusField: HTMLElement | null = null;
  let focusSignWhenEnabled = false;
  // The request this window last drew: a message about an answered request is dropped when ANOTHER request arrives.
  let drawnRequestId: string | null = null;
  // The request the human just answered, and the pending close of the window that follows (cancelled by a different request).
  let answeredId: string | null = null;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;
  // The request whose Sign was pressed and not yet answered: its body (summary, warnings, passphrase, buttons) is replaced by one status line at once, never shown after the decision.
  let submittingId: string | null = null;

  const say = (result: CallResult): void => {
    message = result.ok ? (result.message === undefined ? null : { ok: true, text: result.message }) : { ok: false, text: result.message };
  };

  async function run(action: () => Promise<CallResult>, refresh: () => Promise<void>, answered?: { id: string; text: string; stayOpen?: boolean }): Promise<void> {
    let result: CallResult;
    try {
      result = await action();
    } catch (e) {
      result = { ok: false, code: 'internal', message: `the extension did not answer: ${(e as Error).message}. Close and reopen this window; if it persists, ${reloadHint}` };
    }
    submittingId = null;
    say(result);
    if (result.ok && answered !== undefined) {
      // The request is answered: say it, and close the window by itself (nothing else is to be done). Only a refusal of the core keeps it open, with its error.
      message = { ok: true, text: answered.text };
      answeredId = answered.id;
      if (closeTimer !== null) {
        clearTimeout(closeTimer);
      }
      closeTimer = answered.stayOpen === true
        ? null
        : setTimeout(() => {
            closeTimer = null;
            closeWindow();
          }, CLOSE_AFTER_MS);
    }
    await refresh();
  }

  let refreshHook: () => Promise<void> = async () => {};

  // A passphrase action (Unlock) in flight: Enter is ignored meanwhile (no double submit). Not per field: a redraw rebuilds the field.
  let passphraseBusy = false;
  const submitPassphrase = (pass: HTMLInputElement, send: (passphrase: string) => Promise<CallResult>): void => {
    const passphrase = pass.value;
    pass.value = '';
    passphraseBusy = true;
    void run(() => send(passphrase), refreshHook).finally(() => {
      passphraseBusy = false;
    });
  };
  // Enter in the field does what the button does, but never with an empty field, while composing (IME) or while an action runs (what was typed stays).
  const enterSubmits = (pass: HTMLInputElement, submit: () => void): void => {
    pass.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.isComposing) {
        return;
      }
      e.preventDefault();
      if (passphraseBusy || pass.value === '') {
        return;
      }
      submit();
    });
  };

  const button = (label: string, onClick: () => void, extra: Record<string, string | boolean> = {}): HTMLButtonElement => {
    const b = el(doc, 'button', { type: 'button', ...extra }, label);
    b.addEventListener('click', onClick);
    return b;
  };

  const passphraseField = (view: PopupView, id: string): HTMLInputElement => {
    const input = el(doc, 'input', { type: 'password', id, autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Passphrase of the admin key' });
    return input;
  };

  // The hint of the admin key, as in the app: small muted help text UNDER the passphrase field, linked to it by aria-describedby (it is not a secret). None: no element.
  const hintUnder = (view: PopupView, input: HTMLInputElement): HTMLElement | string => {
    if (view.hint === null || view.hint === '') {
      return '';
    }
    input.setAttribute('aria-describedby', `${input.id}-help`);
    return el(doc, 'p', { class: 'hint small', id: `${input.id}-help` }, `Hint: ${view.hint}`);
  };

  // A policy compared with a baseline says what changed; without one, it says it shows everything (never a silent full list, spec section 18).
  function headline(sum: Summary, title: string, grants: string): string {
    const b = sum.baseline;
    if (b === undefined) {
      return `${title}: ${grants}`;
    }
    if (b === null) {
      return `${title}: grants ${sum.widenCount} ${sum.widenCount === 1 ? 'item' : 'items'} (no baseline: showing everything)`;
    }
    const machine = (title.match(/machine ([0-9a-f]{8})/) ?? [])[1] ?? 'this machine';
    // A widening change is counted in "changes": what is left are peer lists, blocks, aliases.
    const left = b.otherWidened - sum.lines.filter(l => l.widens && l.change?.startsWith('Changed')).length;
    const other = left <= 0 ? '' : `; ${left} other ${left === 1 ? 'right' : 'rights'} widened (a peer list dropped, a block lifted, a command alias changed or an actor defined or changed)`;
    const changes = b.changed === 0 ? '' : `, changes ${b.changed}`;
    return `Adds ${b.added} ${b.added === 1 ? 'command' : 'commands'} on machine ${machine}${changes}, removes ${b.removed}, ${b.unchanged} unchanged (compared with version ${b.version} signed here)${other}`;
  }

  // A long summary (a policy of 100+ commands) must not be a wall: one headline from the structured summary, the full text in a fold (closed from SUMMARY_OPEN_MAX lines).
  function drawSummaryBlock(view: PopupView): HTMLElement {
    const wrap = el(doc, 'div', { class: 'summary-block' });
    if (view.pending?.kind !== 'sign') {
      return wrap;
    }
    const sum = view.pending.summary;
    const title = sum.lines.find(l => l.kind === 'title')?.text ?? sum.domain;
    const grants = sum.baseline === undefined ? (sum.widens ? `grants ${sum.widenCount} ${sum.widenCount === 1 ? 'item' : 'items'}` : 'grants nothing') : '';
    wrap.append(el(doc, 'p', { class: 'summary-headline', id: 'summary-headline' }, headline(sum, title, grants)));
    // Every change above the fold: the full text may be closed.
    for (const line of sum.lines) if (line.change !== undefined) {
      wrap.append(el(doc, 'p', { class: `many-line command${line.widens ? ' widens' : ''}`, style: 'white-space:pre-wrap;overflow-wrap:anywhere;margin:0 0 0 12px;font-family:ui-monospace,monospace;' }, line.change));
    }
    const total = sum.lines.length + sum.notShown.length;
    wrap.append(fold('fold-summary', `Full text (${total} lines)`, total <= SUMMARY_OPEN_MAX, drawSummary(view)));
    return wrap;
  }

  function drawSummary(view: PopupView): HTMLElement {
    const section = el(doc, 'section', { class: 'summary' });
    if (view.pending?.kind !== 'sign') {
      return section;
    }
    const p = view.pending;
    for (const line of p.summary.lines) {
      const row = el(doc, 'div', { class: `line ${line.kind}${line.widens ? ' widens' : ''}`, style: `padding-left:${line.indent * 16}px;white-space:pre-wrap;` }, line.widens ? '[WIDENS] ' : '', line.text);
      section.append(row);
    }
    for (const note of p.summary.notShown) section.append(el(doc, 'div', { class: 'line not-shown' }, `Not shown: ${note}`));
    return section;
  }

  /** A key still held down from the page (auto-repeat) must never press Sign: only a deliberate, new press does. */
  function holdAgainstKeyRepeat(b: HTMLButtonElement): void {
    b.addEventListener('keydown', e => {
      if (e.repeat && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
      }
    });
  }

  function drawPending(view: PopupView): HTMLElement | null {
    const p = view.pending;
    if (p === null) {
      return null;
    }
    const box = el(doc, 'section', { class: 'pending', id: 'pending' });
    signEnabledAt = p.enabledAt;
    // Decided (Signed, Refused) or being signed: what was asked (and its warnings) is not shown any more. The message above says the outcome.
    if (p.id === submittingId) {
      box.append(el(doc, 'p', { class: 'status', id: 'signing' }, 'Signing...'));
      return box;
    }
    if (p.id === answeredId) {
      return null;
    }
    // A signature request needs no heading: the origin line, the sentence of the action and the Sign button say it.
    if (p.kind !== 'sign' && p.kind !== 'sign-many') {
      box.append(el(doc, 'h2', {}, p.kind === 'pair' ? 'A page asks to pair this extension' : 'A page asks to keep the key unlocked longer'));
    }
    box.append(el(doc, 'p', { class: 'origin' }, `From ${p.origin}`));
    const refuse = button('Refuse', () => void run(() => actions.refuse(p.id), refreshHook, { id: p.id, text: 'Refused. Nothing was signed.' }), { id: 'refuse' });
    if (p.kind === 'sign') {
      if (p.pageLabel !== null) {
        box.append(el(doc, 'p', { class: 'page-label' }, 'From the page, untrusted: ', p.pageLabel));
      }
      box.append(drawSummaryBlock(view));
      // `decide` writes the widening line first: the headline and the [WIDENS] marks already say it, so only what asks for an action is drawn (sealed part, hidden items).
      for (const reason of p.decision.reasons.slice(1)) box.append(el(doc, 'p', { class: 'reason' }, reason));
      if (p.decision.requireFullView) {
        box.append(button('Show the full list', () => void run(() => actions.showFull(p.id), refreshHook), { id: 'show-full' }));
      }
      appendSignControls(box, view, p, refuse);
    } else if (p.kind === 'sign-many') {
      // ONE short request for the whole action: the origin (above), the page label (untrusted text, marked), one sentence of what changes, the one risk (widening), the commands one per
      // line (wrapped whole), each distinct reason once; the technical documents (policy, sealed copies, lists) sit in ONE closed fold. Sign and Refuse come BEFORE the fold so they are on screen.
      if (p.pageLabel !== null) {
        box.append(el(doc, 'p', { class: 'page-label' }, 'From the page, untrusted: ', p.pageLabel));
      }
      box.append(el(doc, 'p', { class: 'many-line summary-headline', id: 'summary-headline' }, p.headline));
      if (p.noComparison !== null) {
        box.append(el(doc, 'p', { class: 'many-line reason' }, `Not compared with the previous list: ${p.noComparison}.`));
      }
      if (p.widens) {
        box.append(el(doc, 'p', { class: 'many-line risk widens' }, 'Widens rights.'));
      }
      for (const c of p.commands) box.append(el(doc, 'p', { class: `many-line command${c.widens ? ' widens' : ''}`, style: 'white-space:pre-wrap;overflow-wrap:anywhere;margin:0 0 0 12px;font-family:ui-monospace,monospace;' }, c.text));
      if (p.moreCommands > 0) {
        box.append(el(doc, 'p', { class: 'many-line more' }, `+${p.moreCommands} more ${p.moreCommands === 1 ? 'command' : 'commands'}, see Details`));
      }
      if (p.unchanged > 0) {
        box.append(el(doc, 'p', { class: 'many-line more' }, `${p.unchanged} unchanged, see Details`));
      }
      for (const reason of p.reasons.slice(1)) box.append(el(doc, 'p', { class: 'many-line reason' }, reason));
      if (p.requireFullView) {
        box.append(button('Show the full list', () => void run(() => actions.showFull(p.id), refreshHook), { id: 'show-full' }));
      }
      appendSignControls(box, view, p, refuse);
      const documents = el(doc, 'section', { class: 'summary' });
      for (const [i, d] of p.details.entries()) {
        documents.append(el(doc, 'div', { class: 'line title' }, d.title));
        const row = (line: (typeof d.lines)[number]): HTMLElement => el(doc, 'div', { class: `line ${line.kind}${line.widens ? ' widens' : ''}`, style: `padding-left:${(line.indent + 1) * 16}px;white-space:pre-wrap;` }, line.widens ? '[WIDENS] ' : '', line.text);
        for (const line of d.lines.slice(1)) if (line.kind !== 'unchanged') {
          documents.append(row(line));
        }
        // What the previous list already had is folded and counted, so that what changes is not buried under it.
        const same = d.lines.filter(line => line.kind === 'unchanged');
        if (same.length > 0) {
          documents.append(fold(`fold-unchanged-${i}`, `${same.length} unchanged ${same.length === 1 ? 'line' : 'lines'}`, false, ...same.map(row)));
        }
        for (const note of d.notShown) documents.append(el(doc, 'div', { class: 'line not-shown', style: 'padding-left:16px;' }, `Not shown: ${note}`));
      }
      box.append(fold('fold-documents', `Details (${p.documents} ${p.documents === 1 ? 'document' : 'documents'})`, false, documents));
    } else if (p.kind === 'pair') {
      if (draft === null || draft.id !== p.id) {
        draft = { id: p.id, typed: '', fileText: '', fileName: '', paste: '', errors: {} };
      }
      const d = draft;
      // The page offered the encrypted key file and the extension checked it (its id is computed from it), or the extension already holds it: ONE human step, the
      // passphrase. The guide, the key id field and the file chooser below are the fallback for a page that sent no key file.
      if (!p.needsKeyFile) {
        box.append(el(doc, 'p', { class: 'pair-line' }, 'Pair with admin key ', el(doc, 'code', { id: 'proposed-id', style: 'user-select:all;font-family:ui-monospace,monospace;' }, p.adminKeyId), ' (see `machine status`).'));
      } else {
        box.append(el(doc, 'p', { class: 'pair-guide' }, 'Compare the key id below with `machine status` (Refuse if it differs), choose `admin.key.json` from the `_secrets_` folder of the config folder (`config:` in `machine status`), type its passphrase.'));
      }
      if (p.needsKeyFile) {
        box.append(el(doc, 'p', { class: 'proposed' }, 'Proposed key id: ', el(doc, 'code', { id: 'proposed-id', style: 'user-select:all;font-family:ui-monospace,monospace;' }, p.adminKeyId)));
      }
      const errorLine = (id: string, text: string | undefined): HTMLElement | null => (text === undefined ? null : el(doc, 'p', { class: 'error field-error', role: 'alert', id }, text));

      const typed = el(doc, 'input', { type: 'text', id: 'typed-key-id', autocomplete: 'off', spellcheck: 'false' });
      typed.value = d.typed;
      typed.addEventListener('input', () => {
        d.typed = typed.value;
      });
      if (p.needsKeyFile) {
        box.append(el(doc, 'div', { class: 'field' }, el(doc, 'label', { for: 'typed-key-id' }, 'Admin key id (from machine status)'), typed, errorLine('typed-key-id-error', d.errors.id)));
      }

      if (p.needsKeyFile) {
        const chooser = el(doc, 'input', { type: 'file', id: 'key-file-chooser', accept: '.json,application/json' });
        const fileName = el(doc, 'span', { id: 'key-file-name', class: 'file-name' }, d.fileName === '' ? '' : `Chosen file: ${d.fileName}`);
        const fileError = el(doc, 'p', { class: 'error field-error', role: 'alert', id: 'key-file-error' });
        const showFileError = (text: string | undefined): void => {
          if (text === undefined) {
            fileError.setAttribute('hidden', '');
          } else {
            fileError.removeAttribute('hidden');
          }
          fileError.textContent = text ?? '';
        };
        showFileError(d.errors.file);
        chooser.addEventListener('change', () => {
          const chosen = chooser.files?.[0];
          if (chosen === undefined) {
            return;
          }
          // Read here, in the popup: the content never goes to a page, and it is never drawn or logged.
          const reader = new FileReader();
          reader.onerror = () => {
            d.fileText = '';
            d.fileName = '';
            fileName.textContent = '';
            d.errors.file = `the file ${chosen.name} could not be read (${reader.error?.message ?? 'unknown cause'}): choose it again, or paste its text below`;
            showFileError(d.errors.file);
          };
          reader.onload = () => {
            const text = typeof reader.result === 'string' ? reader.result : '';
            const problem = text.length > MAX_KEY_FILE_CHARS ? `${chosen.name} is too large to be an admin key file: choose admin.key.json, written by \`machine admin init\`` : checkKeyFile(text);
            if (problem !== null) {
              d.fileText = '';
              d.fileName = '';
              fileName.textContent = '';
              d.errors.file = problem;
            } else {
              d.fileText = text;
              d.fileName = chosen.name;
              fileName.textContent = `Chosen file: ${chosen.name}`;
              delete d.errors.file;
            }
            showFileError(d.errors.file);
          };
          reader.readAsText(chosen);
        });
        const paste = el(doc, 'textarea', { id: 'key-file', rows: '4', 'aria-label': 'Admin key file, pasted text' });
        paste.value = d.paste;
        paste.addEventListener('input', () => {
          d.paste = paste.value;
        });
        box.append(
          el(doc, 'div', { class: 'field' },
            el(doc, 'label', { for: 'key-file-chooser' }, 'Admin key file (admin.key.json)'),
            chooser,
            fileName,
            fileError,
            el(doc, 'details', { class: 'paste' }, el(doc, 'summary', {}, 'or paste its text'), paste),
          ),
        );
      }

      const pass = passphraseField(view, 'pair-passphrase');
      if (!p.needsKeyFile) {
        focusField = pass;
      }
      enterPresses(pass);
      box.append(el(doc, 'div', { class: 'field' }, el(doc, 'label', { for: 'pair-passphrase' }, 'Passphrase of the admin key'), pass, hintUnder(view, pass), errorLine('pair-passphrase-error', d.errors.passphrase)));

      signButton = protectedButton('Pair', () => {
        const passphrase = pass.value;
        pass.value = '';
        d.typed = p.needsKeyFile ? typed.value : '';
        d.paste = p.needsKeyFile ? (box.querySelector<HTMLTextAreaElement>('#key-file')?.value ?? '') : '';
        let keyFile: string | undefined;
        if (p.needsKeyFile) {
          const pasted = d.paste.trim();
          const text = d.fileText !== '' ? d.fileText : pasted;
          const problem = text === '' ? `No admin key file yet. Choose it (or paste its text): ${WHERE_IS_THE_KEY_FILE.replace(/^choose /, '')}` : d.fileText !== '' ? null : checkKeyFile(text);
          if (problem !== null) {
            d.errors = { file: problem };
            redraw();
            return;
          }
          keyFile = text;
        }
        void (async () => {
          let result: CallResult;
          try {
            result = await actions.approvePair({ id: p.id, passphrase, typedKeyId: d.typed, ...(keyFile !== undefined ? { keyFile } : {}) });
          } catch (e) {
            result = { ok: false, code: 'internal', message: `the extension did not answer: ${(e as Error).message}. Close and reopen this window; if it persists, ${reloadHint}` };
          }
          if (result.ok) {
            draft = null;
            say(result);
            await refreshHook();
            return;
          }
          // A field that is not drawn (the key file is offered or stored) cannot carry its error: it is said at the top of the window.
          const drawn = pairFieldOf(result.code);
          const field = drawn === 'file' && !p.needsKeyFile ? null : drawn;
          d.errors = field === null ? {} : { [field]: result.message };
          if (field !== null) {
            message = null;
          } else {
            say(result);
          }
          redraw();
          await refreshHook();
        })();
      }, { id: 'pair' });
      box.append(earlyEnter(), el(doc, 'div', { class: 'actions' }, signButton, refuse));
    } else {
      box.append(el(doc, 'p', {}, `The page asks for a longer window than the current one (${p.from} to ${p.to}). A page cannot lengthen it by itself.`));
      signButton = protectedButton('Allow', () => void run(() => actions.approve({ id: p.id, digest: p.digest }), refreshHook, { id: p.id, text: 'Done. Nothing else to do.' }), { id: 'sign' });
      holdAgainstKeyRepeat(signButton);
      focusSignWhenEnabled = true;
      box.append(earlyEnter(), signButton, refuse);
    }
    return box;
  }

  // The read delay of Sign: the button says it while it runs, and an Enter pressed meanwhile is answered on screen (never queued: it signs nothing).
  let buttonLabel = '';
  let earlyEl: HTMLElement | null = null;
  const protectedButton = (label: string, onClick: () => void, extra: Record<string, string>): HTMLButtonElement => {
    buttonLabel = label;
    return button(label, onClick, extra);
  };
  const earlyEnter = (): HTMLElement => (earlyEl = el(doc, 'p', { class: 'error', role: 'alert', id: 'early-enter', hidden: true }));
  const sayTooEarly = (): void => {
    if (earlyEl !== null) {
      earlyEl.textContent = 'Not signed: the button was not ready yet. Press Enter again once it is.';
      earlyEl.removeAttribute('hidden');
    }
  };
  /** Enter in the field does what the click does. */
  const enterPresses = (pass: HTMLInputElement): void => {
    pass.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.isComposing) {
        return;
      }
      e.preventDefault();
      if (signButton?.hasAttribute('disabled') === false) {
        signButton.click();
      } else {
        sayTooEarly();
      }
    });
  };
  // Without a passphrase field, the disabled button cannot take the focus: the Enter lands on the page itself.
  doc.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target === doc.body && signButton?.hasAttribute('disabled') === true) {
      sayTooEarly();
    }
  });

  /** Passphrase (when locked), Sign and Refuse of a signature request: the same for one document and for many. */
  function appendSignControls(box: HTMLElement, view: PopupView, p: SignPendingView | SignManyPendingView, refuse: HTMLButtonElement): void {
    const pass = p.needsPassphrase ? passphraseField(view, 'sign-passphrase') : null;
    if (pass !== null) {
      box.append(el(doc, 'label', {}, 'Passphrase ', pass), hintUnder(view, pass));
      focusField = pass;
      enterPresses(pass);
    } else {
      focusSignWhenEnabled = true;
    }
    // A policy read only precedes the signature: the window stays for that next request.
    if (p.readOnly) {
      box.append(el(doc, 'p', { id: 'next-step' }, 'Next: review and sign.'));
    }
    signButton = protectedButton(p.readOnly && pass !== null ? 'Unlock' : 'Sign', () => {
      const passphrase = pass?.value;
      if (pass !== null) {
        pass.value = '';
      }
      submittingId = p.id;
      redraw();
      const answered = p.readOnly ? { id: p.id, text: 'Policy read signed. Next: review and sign.', stayOpen: true } : { id: p.id, text: 'Signed. Nothing else to do.' };
      void run(() => actions.approve({ id: p.id, digest: p.digest, ...(passphrase !== undefined && passphrase !== '' ? { passphrase } : {}) }), refreshHook, answered);
    }, { id: 'sign' });
    holdAgainstKeyRepeat(signButton);
    box.append(earlyEnter(), signButton, refuse);
  }

  function drawKey(view: PopupView): HTMLElement {
    const box = el(doc, 'section', { class: 'key', id: 'key' });
    if (!view.paired) {
      // While a pair request is shown, the request itself is the answer: no hint to press Pair.
      if (view.pending === null || view.pending.kind !== 'pair') {
        box.append(el(doc, 'p', {}, 'Not paired. On the machine page, press Pair.'));
      }
      return box;
    }
    box.append(el(doc, 'p', { class: 'key-line' }, `Key id ${view.keyId ?? ''}, paired with ${view.origins.join(', ')}`));
    if (view.unlocked) {
      countdownEl = el(doc, 'span', { id: 'countdown' });
      box.append(el(doc, 'div', { class: 'row' }, el(doc, 'span', { class: 'grow' }, 'Unlocked, locks in ', countdownEl), button('Lock now', () => void run(() => actions.lockNow(), refreshHook), { id: 'lock-now' }), button('+5 min', () => void run(() => actions.extend(5), refreshHook), { id: 'extend' }), button('+1 h', () => void run(() => actions.extend(60), refreshHook), { id: 'extend-60' })));
    } else if (view.pending === null || (view.pending.kind !== 'sign' && view.pending.kind !== 'sign-many')) {
      box.append(el(doc, 'p', {}, 'Locked.'));
      const pass = passphraseField(view, 'unlock-passphrase');
      pass.setAttribute('placeholder', 'Passphrase');
      const unlock = (): void => submitPassphrase(pass, p => actions.unlock(p));
      enterSubmits(pass, unlock);
      box.append(
        el(doc, 'div', { class: 'row' }, pass, button('Unlock', unlock, { id: 'unlock' })),
        hintUnder(view, pass),
      );
    }
    return box;
  }

  function drawTiming(view: PopupView): HTMLElement {
    const box = el(doc, 'section', { class: 'timing', id: 'timing' });
    const select = el(doc, 'select', { id: 'keep', 'aria-label': 'Keep unlocked for' });
    for (const o of view.options) {
      const opt = el(doc, 'option', { value: o.value }, o.custom ? `${o.label} (yours)` : o.label);
      if (o.value === view.keep) {
        opt.setAttribute('selected', '');
      }
      select.append(opt);
    }
    select.addEventListener('change', () => void run(() => actions.setKeep(select.value), refreshHook));
    const input = el(doc, 'input', { type: 'text', id: 'custom-minutes', inputmode: 'numeric', autocomplete: 'off', 'aria-label': 'A duration of your own, in minutes', placeholder: 'minutes' });
    const current = view.options.find(o => o.value === view.keep)?.label ?? view.keep;
    box.append(
      fold('fold-timing', `Keep unlocked for: ${current}`, false,
        select,
        el(doc, 'p', { class: 'small' }, `Add a duration in minutes (${view.limits.minMinutes} to ${view.limits.maxMinutes}, at most ${view.limits.maxCount} of yours)`),
        el(doc, 'div', { class: 'row' }, input, button('Add', () => void run(() => actions.addCustomMinutes(input.value.trim()), refreshHook), { id: 'add-custom' })),
        ...view.customMinutes.map(m => el(doc, 'div', { class: 'custom' }, `${m} min `, button('Remove', () => void run(() => actions.removeCustomMinutes(m), refreshHook), { 'data-minutes': String(m) }))),
      ),
    );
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
    section.append(el(doc, 'p', { class: 'small' }, what));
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
    if (last !== null) {
      build(last);
    } else if (erasing !== null) {
      root.replaceChildren(...erasing());
    }
  }

  function drawUnpair(view: PopupView): HTMLElement | null {
    if (!view.paired) {
      return null;
    }
    const body = el(doc, 'div', {});
    drawReset('unpair', body, 'unpair', 'Unpair this extension', 'This erases the copy of the key file and the paired pages, and locks the key. Durations are kept; the key file on this machine is untouched. To sign again, pair from the machine page.', 'Yes, unpair');
    return el(doc, 'section', { class: 'unpair', id: 'unpair-section' }, fold('fold-unpair', 'Unpair', confirming === 'unpair', body));
  }

  /** The screen of a damaged store: the only action is to erase it. */
  function drawErase(): HTMLElement {
    const box = el(doc, 'section', { class: 'erase', id: 'erase-section' });
    return drawReset('erase', box, 'erase', "Erase the extension's data", 'This erases everything the extension stored: the pairing, the copy of the key file and your durations. The key file on this machine is untouched. Pair again from the machine page.', 'Yes, erase everything');
  }
  let erasing: (() => Node[]) | null = null;

  function build(view: PopupView): void {
    countdownEl = null;
    signButton = null;
    earlyEl = null;
    focusField = null;
    focusSignWhenEnabled = false;
    const parts: Child[] = [
      drawHeader(),
      view.baselineProblem === null ? null : el(doc, 'p', { class: 'error', role: 'alert', id: 'baseline-problem' }, view.baselineProblem),
      message === null ? null : el(doc, 'p', { class: message.ok ? 'notice' : 'error', role: message.ok ? 'status' : 'alert', id: 'message' }, message.text),
      drawPending(view),
      // A request waits for ONE decision: the key id, the countdown and the durations are furniture around it, behind one closed fold. The passphrase is asked once, by Sign.
      ...(view.pending !== null && (view.pending.kind === 'sign' || view.pending.kind === 'sign-many')
        ? [fold('fold-key', view.paired ? `Key: ${view.unlocked ? 'unlocked' : 'locked'}` : 'Key: not paired', false, drawKey(view), drawTiming(view))]
        : [drawKey(view), drawTiming(view)]),
      // While a request is on screen the page is waiting for ONE decision: nothing else is offered next to it.
      view.pending === null ? drawUnpair(view) : null,
    ];
    root.replaceChildren(...parts.filter((p): p is Node => p !== null && p !== undefined && p !== false && typeof p !== 'string'));
    (focusField as HTMLElement | null)?.focus();
  }

  function tick(view: PopupView): void {
    if (countdownEl !== null && view.expiresAt !== null) {
      countdownEl.textContent = formatCountdown(view.expiresAt - view.now);
    }
    if (signButton !== null) {
      // Sign stays disabled for a short time after the request was first shown (review H3).
      if (view.now < signEnabledAt) {
        signButton.setAttribute('disabled', '');
        signButton.textContent = `${buttonLabel} (ready in a moment)`;
      } else {
        signButton.removeAttribute('disabled');
        signButton.textContent = buttonLabel;
        if (earlyEl?.hasAttribute('hidden') === false) {
          earlyEl.textContent = `${buttonLabel} is ready: press Enter again.`;
        }
        // Unlocked: Enter or Space signs, no mouse needed (focused once, when the button can be pressed).
        if (focusSignWhenEnabled) {
          focusSignWhenEnabled = false;
          signButton.focus();
        }
      }
    }
  }

  return {
    /** Draws `view`; the typed fields survive an update that only moves the clock. */
    update(view: PopupView): void {
      last = view;
      erasing = null;
      if (view.pending !== null && view.pending.id !== drawnRequestId) {
        // Another request: the message about the answered one ("Signed") is old news, and the window must stay open for it.
        if (drawnRequestId !== null || answeredId !== null) {
          message = null;
        }
        drawnRequestId = view.pending.id;
        if (closeTimer !== null && view.pending.id !== answeredId) {
          clearTimeout(closeTimer);
          closeTimer = null;
        }
      }
      const key = structureKey(view) + JSON.stringify(message) + String(confirming) + String(submittingId) + String(answeredId);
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
        if (erasing !== null && lastKey === shown) {
          return;
        }
        if (erasing === null) {
          confirming = null;
        }
        last = null;
        erasing = () => [drawHeader(), el(doc, 'p', { class: 'error', role: 'alert' }, text), drawErase()];
        lastKey = `erase:${text}:${String(confirming)}`;
        root.replaceChildren(...erasing());
        return;
      }
      message = { ok: false, text };
      lastKey = '';
      if (last !== null) {
        this.update(last);
      } else {
        root.replaceChildren(drawHeader(), el(doc, 'p', { class: 'error', role: 'alert' }, text));
      }
    },
  };
}
