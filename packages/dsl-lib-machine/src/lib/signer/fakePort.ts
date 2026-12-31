import { SIGNER_DOMAINS, SIGNER_PROTOCOL_VERSION, encodeBase64url, executeMany, executeOperation, keyId, parsePageMessage, prepareMany, prepareOperation, prepareSign, refusalReply, type PageMessage, type PreparedMany, type PreparedOperation, type PreparedSign, type SignReply, type StatusReply } from '@wadeck-app/machine-webcrypto';
import { PortError, detectVia, withTimeout, type ExtensionPort, type SendOptions } from './port.js';

// A stand-in for the signer extension, for the jsdom tests and the dev scenarios. It does what the extension does with the E2 code of machine-webcrypto: the message
// goes through `parsePageMessage` and `prepareSign` (so a body the real extension would refuse is refused here), the human decision is a knob, and the signature is
// real Ed25519 over `prepared.signingInput`. What it does NOT model: the real windows, the origin of a real sender, a service worker restart.

/** What the human does in the popup that shows the summary. */
export type PopupDecision = 'sign' | 'refuse' | 'never';
/** What happens in the unlock window when the key is locked . */
export type UnlockOutcome = 'unlock' | 'cancel';

/** What the fake reports as its version: the form of a real one (a dated CalVer). */
export const FAKE_EXTENSION_VERSION = '2026.12.19-415-06297457';

export interface FakeBehavior {
  /** False: nothing answers, like an extension that is not installed. */
  installed: boolean;
  /** False: the extension answers that this origin is not allowed (the real one answers through the browser: see `chromePort`). */
  originAllowed: boolean;
  /** The extension holds the unlocked key. */
  unlocked: boolean;
  unlockWindow: UnlockOutcome;
  /** The click in the popup. `never`: the popup stays open and no answer comes back (the page times out). */
  popup: PopupDecision;
  /** The extension's reason shown when the human refuses. */
  refuseReason: string;
  /** Another request is on screen: every `sign` is answered `busy`. */
  busy: boolean;
  /** This page's origin is paired with the extension (`status.paired`). False: `pair` is the way in, `sign` answers `not-paired`. */
  paired: boolean;
  /** What the human does in the pairing window. */
  pairWindow: 'confirm' | 'cancel';
  /** What `status` says about the version. */
  protocolVersion: number;
  /** The version `status` reports: a dated CalVer by default; undefined: an old build that reports none. */
  extVersion: string | undefined;
  /** The protocols `status` reports: `[1, 2]` by default; undefined: a build older than sign-many that reports none. */
  protocols: number[] | undefined;
  /** The domains `status` reports: all of the page by default; undefined: a build older than the field (it reports no list). */
  domains: string[] | undefined;
  /** Whether `status` reports `previousPolicy: true` (the build reads the previous list of a `sign-many` item, MACH-338): true by default; false: an older build. */
  previousPolicy: boolean;
  /** Whether `status` reports `clockBound: true` (the build checks the dates of what it signs against its clock, MACH-240): true by default; false: an older build that does not send it. */
  clockBound: boolean;
  /** The domains the build really signs (anything else is answered `unknown-domain`, like an old build); undefined: the same as `domains`, or every domain when that is undefined too. */
  signs: string[] | undefined;
}

export interface FakeExtension extends ExtensionPort {
  readonly behavior: FakeBehavior;
  /** The admin public key (base64url) and its id: what the pinned key of the page must be for a signature to verify. */
  readonly publicKey: string;
  readonly keyId: string;
  /** The (fake) encrypted admin key file of this key: what `GET /admin-key` returns in a test. Only its public key is real. */
  readonly keyFile: string;
  /** Every message received, in order (what crossed the page boundary). */
  readonly received: unknown[];
  /** What the popup showed, in order (the summary built from the canonical body). */
  readonly shown: Array<PreparedSign | PreparedOperation | ShownMany>;
}

/** What the fake window showed for a `sign-many` message: the prepared view, with the `domain` and `summary` the single-document entries have (so one test helper reads both). */
export type ShownMany = PreparedMany & { domain: 'sign-many'; summary: { domain: 'sign-many'; text: string } };

export interface FakeKey {
  privateKey: CryptoKey;
  /** Raw 32 bytes of the public key as unpadded base64url. */
  publicKey: string;
}

/** A throwaway Ed25519 key (tests): not extractable. */
export async function generateFakeKey(): Promise<FakeKey> {
  const pair = (await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { privateKey: pair.privateKey, publicKey: encodeBase64url(raw) };
}

export async function createFakeExtensionPort(options: { key?: FakeKey; behavior?: Partial<FakeBehavior> } = {}): Promise<FakeExtension> {
  const key = options.key ?? (await generateFakeKey());
  const id = await keyId(key.publicKey);
  const behavior: FakeBehavior = {
    installed: true,
    originAllowed: true,
    unlocked: true,
    unlockWindow: 'unlock',
    popup: 'sign',
    refuseReason: 'refused in the extension window',
    busy: false,
    paired: true,
    pairWindow: 'confirm',
    protocolVersion: SIGNER_PROTOCOL_VERSION,
    extVersion: FAKE_EXTENSION_VERSION,
    protocols: [1, 2],
    domains: [...SIGNER_DOMAINS],
    clockBound: true,
    previousPolicy: true,
    signs: undefined,
    ...options.behavior,
  };
  const received: unknown[] = [];
  const shown: Array<PreparedSign | PreparedOperation | ShownMany> = [];

  const status = (): StatusReply => ({ v: SIGNER_PROTOCOL_VERSION, paired: behavior.paired, unlocked: behavior.paired && behavior.unlocked, keep: '5', keyId: id, ...(behavior.extVersion !== undefined ? { extVersion: behavior.extVersion } : {}), ...(behavior.protocols !== undefined ? { protocols: behavior.protocols } : {}), ...(behavior.domains !== undefined ? { domains: behavior.domains } : {}), ...(behavior.clockBound ? { clockBound: true } : {}), ...(behavior.previousPolicy ? { previousPolicy: true } : {}) });

  // What an OLD build does with a domain it does not know: the refusal of the real parser (messages.ts), same shape.
  const unknownDomain = (domain: string, field: string) => {
    const accepts = behavior.signs ?? behavior.domains ?? [...SIGNER_DOMAINS];
    return accepts.includes(domain) ? null : ({ ok: false, code: 'unknown-domain', field, message: `domain "${domain}" is not signed by this extension: the ${accepts.length} domains are ${accepts.join(', ')} (there is no raw-sign)` } as const);
  };

  async function sign(message: Extract<PageMessage, { type: 'sign' }>): Promise<SignReply> {
    if (!behavior.paired) {
      return { ok: false, code: 'not-paired', message: 'this extension is not paired with this page: press Pair on the machine page, then confirm in the extension window' };
    }
    if (behavior.busy) {
      return { ok: false, code: 'busy', message: 'the extension is showing another request: finish or close its window, then ask again' };
    }
    if (message.adminKeyId !== id) {
      return { ok: false, code: 'wrong-key', message: `the extension holds key ${id}, the page asked for ${message.adminKeyId}` };
    }
    const prepared = await prepareSign(message, { now: Math.floor(Date.now() / 1000) });
    if (!prepared.ok) {
      return { ok: false, code: prepared.code, message: prepared.message };
    }
    const p = prepared.prepared;
    // The passphrase is asked only when the key is locked (user order 2026-12-19), through the unlock window.
    if (!behavior.unlocked) {
      if (behavior.unlockWindow === 'cancel') {
        return { ok: false, code: 'declined', message: 'the unlock window was closed: nothing was signed' };
      }
      behavior.unlocked = true;
    }
    shown.push(p);
    if (behavior.popup === 'never') {
      return new Promise<SignReply>(() => undefined);
    }
    if (behavior.popup === 'refuse') {
      return { ok: false, code: 'declined', message: behavior.refuseReason };
    }
    const signature = encodeBase64url(new Uint8Array(await crypto.subtle.sign('Ed25519', key.privateKey, p.signingInput as BufferSource)));
    return { ok: true, signed: { body: message.body, signature } };
  }

  /** E4: `approve-candidacy` and `distribute`, built from the same code as the real extension (prepareOperation, executeOperation), after a click in the fake popup. */
  async function operate(message: Extract<PageMessage, { type: 'approve-candidacy' | 'distribute' }>): Promise<unknown> {
    if (!behavior.paired) {
      return { ok: false, code: 'not-paired', message: 'this extension is not paired with this page: press Pair on the machine page, then confirm in the extension window' };
    }
    if (behavior.busy) {
      return { ok: false, code: 'busy', message: 'the extension is showing another request: finish or close its window, then ask again' };
    }
    if (message.adminKeyId !== id) {
      return { ok: false, code: 'wrong-key', message: `the extension holds key ${id}, the page asked for ${message.adminKeyId}` };
    }
    const prepared = await prepareOperation(message, { now: Math.floor(Date.now() / 1000), adminPublicKey: key.publicKey, adminKeyId: id });
    if (!prepared.ok) {
      return refusalReply(prepared);
    }
    // The passphrase is asked only when the key is locked (user order 2026-12-19): the operations widen but ride the unlock like any signature.
    if (!behavior.unlocked) {
      if (behavior.unlockWindow === 'cancel') {
        return { ok: false, code: 'declined', message: 'the unlock window was closed: nothing was signed' };
      }
      behavior.unlocked = true;
    }
    shown.push(prepared.prepared);
    if (behavior.popup === 'never') {
      return new Promise<unknown>(() => undefined);
    }
    if (behavior.popup === 'refuse') {
      return { ok: false, code: 'declined', message: behavior.refuseReason };
    }
    return executeOperation(prepared.prepared, { privateKey: key.privateKey }, { adminPublicKey: key.publicKey, adminKeyId: id });
  }

  /** Protocol 2: every document of one action behind ONE click (prepareMany, executeMany: the same code as the real extension). One `shown` entry per message. */
  async function signMany(message: Extract<PageMessage, { type: 'sign-many' }>): Promise<unknown> {
    if (!behavior.paired) {
      return { ok: false, code: 'not-paired', message: 'this extension is not paired with this page: press Pair on the machine page, then confirm in the extension window' };
    }
    if (behavior.busy) {
      return { ok: false, code: 'busy', message: 'the extension is showing another request: finish or close its window, then ask again' };
    }
    if (message.adminKeyId !== id) {
      return { ok: false, code: 'wrong-key', message: `the extension holds key ${id}, the page asked for ${message.adminKeyId}` };
    }
    const prepared = await prepareMany(message, { now: Math.floor(Date.now() / 1000), adminKeyId: id, adminPublicKey: key.publicKey });
    if (!prepared.ok) {
      return refusalReply(prepared);
    }
    if (!behavior.unlocked) {
      if (behavior.unlockWindow === 'cancel') {
        return { ok: false, code: 'declined', message: 'the unlock window was closed: nothing was signed' };
      }
      behavior.unlocked = true;
    }
    shown.push({ ...prepared.prepared, domain: 'sign-many', summary: { domain: 'sign-many', text: prepared.prepared.view.details.map(d => d.lines.map(l => l.text).join('\n')).join('\n') } });
    if (behavior.popup === 'never') {
      return new Promise<unknown>(() => undefined);
    }
    if (behavior.popup === 'refuse') {
      return { ok: false, code: 'declined', message: behavior.refuseReason };
    }
    return executeMany(prepared.prepared, { privateKey: key.privateKey }, { adminPublicKey: key.publicKey, adminKeyId: id });
  }

  async function answer(raw: unknown): Promise<unknown> {
    // An old build checks the domain BEFORE anything else of the message (the body is checked against a schema it does not have).
    const r = raw as { type?: unknown; domain?: unknown; items?: unknown };
    if (r.type === 'sign' && typeof r.domain === 'string') {
      const unknown = unknownDomain(r.domain, 'domain');
      if (unknown !== null) {
        return unknown;
      }
    }
    if (r.type === 'sign-many' && Array.isArray(r.items)) {
      for (const [i, item] of (r.items as Array<{ kind?: unknown; domain?: unknown }>).entries()) {
        const unknown = item.kind === 'sign' && typeof item.domain === 'string' ? unknownDomain(item.domain, `items[${i}].domain`) : null;
        if (unknown !== null) {
          return unknown;
        }
      }
    }
    const parsed = parsePageMessage(raw);
    if (!parsed.ok) {
      return refusalReply(parsed);
    }
    const message = parsed.message;
    if (!behavior.originAllowed) {
      return { ok: false, code: 'origin-not-allowed', message: 'this origin is not in the extension list of allowed pages' };
    }
    switch (message.type) {
      case 'status':
        return { ...status(), v: behavior.protocolVersion };
      case 'lock':
        behavior.unlocked = false;
        return { ok: true };
      case 'sign':
        return sign(message);
      case 'sign-many':
        return signMany(message);
      case 'approve-candidacy':
      case 'distribute':
        return operate(message);
      case 'pair':
        // As the real extension: a key file in the message must give the proposed id and public key (checked before any window), else nothing opens.
        if (message.keyFile !== undefined) {
          let inside: unknown = null;
          try {
            inside = (JSON.parse(message.keyFile) as { publicKey?: unknown }).publicKey;
          } catch {
            return { ok: false, code: 'bad-key-file', message: 'the key file the page sent is not an encrypted admin key file (not JSON text)' };
          }
          if (inside !== message.adminPublicKey || message.adminKeyId !== id) {
            return { ok: false, code: 'key-file-mismatch', message: 'the key file the page sent is for another admin key than the one the page proposes: nothing was paired' };
          }
        }
        if (behavior.paired && message.adminKeyId !== id) {
          return { ok: false, code: 'wrong-key', message: `this extension is already paired with another admin key (${id}) than the one the page proposes (${message.adminKeyId}): the signer serves one admin key` };
        }
        if (behavior.pairWindow === 'cancel') {
          return { ok: false, code: 'declined', message: 'the pairing window was closed or refused' };
        }
        behavior.paired = true;
        return { v: SIGNER_PROTOCOL_VERSION, ok: true };
    }
    return { ok: false, code: 'internal', message: `the fake extension does not model "${message.type}"` };
  }

  const port: FakeExtension = {
    behavior,
    publicKey: key.publicKey,
    keyId: id,
    keyFile: JSON.stringify({ v: 1, publicKey: key.publicKey, kdf: { name: 'pbkdf2-sha256' }, cipher: { name: 'aes-256-gcm' }, ciphertext: 'AAAA' }),
    received,
    shown,
    send(message: PageMessage, sendOptions: SendOptions = {}): Promise<unknown> {
      received.push(message);
      if (!behavior.installed) {
        return Promise.reject(new PortError('no-extension', 'fake: not installed'));
      }
      return withTimeout(answer(message), sendOptions.timeoutMs);
    },
    detect: () => detectVia(port),
  };
  return port;
}
