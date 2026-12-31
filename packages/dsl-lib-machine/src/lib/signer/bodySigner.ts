import {
  OperationReplyError,
  DOCUMENT_DOMAIN_V2,
  SIGNER_PROTOCOL_VERSION,
  SIGNER_PROTOCOL_VERSION_MANY,
  canonicalize,
  isSignerDomain,
  readApprovalReply,
  readDistributionReply,
  verifyBody,
  type BodySigner,
  type Json,
  type ManyItem,
  type ManyResult,
  type SignRefusalCode,
  type SignReply,
  type SignedBody,
  type SignerOperations,
} from '@wadeck-app/machine-webcrypto';
import { PortError, type ExtensionPort } from './port.js';
import { domainWords } from './extensionCoverage.js';
import { REFUSED_LINE } from '../adminFailure.js';
import { signerRoute } from './signerRoute.js';
import { getErrorMessage } from '@wadeck-app/machine-core/src/errors.js';
import { isRecord } from '@wadeck-app/machine-core/src/isRecord.js';

// The page side of ONE signature: the page proposes `{ domain, body }`, the extension shows it, a human clicks in its popup, the signature comes back and is
// checked here against the admin key this machine pinned. The page never holds a key or a passphrase on this route.
//
// The same signer also carries the two operations that derive pair secrets (approve a candidacy, distribute a machine): the page sends their INPUTS, the extension
// shows them, derives and seals inside, and the answer is checked here (signatures against the pinned key, addressees against the request) before anything is posted.

/** A signature waits for a human in a popup: long, but not forever. */
export const SIGN_TIMEOUT_MS = 120_000;

export type SignerErrorCode = 'unknown-domain' | 'absent' | 'unreachable' | 'timeout' | 'declined' | 'cancelled' | 'busy' | 'rejected' | 'outdated-extension' | 'bad-reply' | 'bad-signature' | 'body-changed';

/** Every failure of the route says what happened and what to do; `nothingSigned` is always true here (the documents are posted after, never before). */
export class SignerError extends Error {
  constructor(
    readonly code: SignerErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SignerError';
  }
}

export const NOTHING_SIGNED = 'Nothing was signed.';

/** What to do about an extension older than the page, in the words of the page (no terminal): the button does the build, Chrome only forces the Reload click. */
export const UPDATE_FIX = 'Update the extension: press "Update the extension" on this page (it rebuilds the extension folder), click Reload on the Machine signer card at chrome://extensions, then press Check again.';

/** The marker between the words for the person and the raw text of the extension, kept apart so the page can fold it under "Show more". */
const TECHNICAL_MARK = '\n\nTechnical: ';

/** The plain part of an error message and, when there is one, the technical part (what the extension said, verbatim). */
export function splitTechnical(message: string): { plain: string; technical: string | undefined } {
  const at = message.indexOf(TECHNICAL_MARK);
  return at < 0 ? { plain: message, technical: undefined } : { plain: message.slice(0, at), technical: message.slice(at + TECHNICAL_MARK.length) };
}

export interface SignerIdentity {
  /** The admin key this machine pinned: the signature must verify with it. */
  adminKeyId: string;
  adminPublicKey: string;
  /** Text shown by the extension apart, as "from the page, untrusted". */
  label?: string;
  timeoutMs?: number;
}

function portFailure(e: unknown): SignerError {
  if (e instanceof PortError) {
    if (e.code === 'timeout') {
      return new SignerError('timeout', `The extension did not answer in time (nobody clicked Sign or Refuse in its window, or the window is hidden behind another one). Open the extension window, or ask again. ${NOTHING_SIGNED}`);
    }
    if (e.state === 'absent') {
      return new SignerError('absent', `Signing needs the Machine signer extension, which this browser does not report: ${getErrorMessage(e)}. ${NOTHING_SIGNED}`);
    }
    return new SignerError('unreachable', `The Machine signer extension is not reachable: ${getErrorMessage(e)}. Check it with Check again, or reload the page. ${NOTHING_SIGNED}`);
  }
  return new SignerError('unreachable', `The Machine signer extension is not reachable: ${(e as Error).message}. ${NOTHING_SIGNED}`);
}

/**
 * Every code the extension can refuse with, in plain words and with the ONE next step (a page has no terminal: the action is a button or a click). Typed on the closed
 * list of the protocol, so a new code does not compile until it has words; `refusalWords.test.ts` iterates the list. The raw text of the extension stays under "Technical".
 */
export const REFUSAL_WORDS: Record<SignRefusalCode, string> = {
  'bad-message': `The page and the extension do not speak the same message format (they are not the same build). Reload the page; if it happens again: ${UPDATE_FIX}`,
  'bad-version': `This version of the Machine signer extension does not understand this request: your signer extension is out of date. ${UPDATE_FIX}`,
  'unknown-type': `This version of the Machine signer extension does not understand this request: your signer extension is out of date. ${UPDATE_FIX}`,
  'unknown-field': `The page sent something this extension does not know (the page is newer than the extension). ${UPDATE_FIX}`,
  'missing-field': `The page left out something this extension needs (they are not the same build). Reload the page; if it happens again: ${UPDATE_FIX}`,
  'wrong-type': `The page sent something in a shape this extension does not accept (they are not the same build). Reload the page; if it happens again: ${UPDATE_FIX}`,
  'too-large': 'This request is too large for the extension. Split it (allow fewer commands or machines at once), then try again.',
  'unknown-domain': UPDATE_FIX,
  'bad-body': `The extension does not accept the document the page built (the field is in the technical text). Reload the page and try again; if it happens again, the page and the extension are not the same build: ${UPDATE_FIX}`,
  'key-mismatch': 'The request names another admin key than the one this extension is paired with. Reload the page; use the page of the machine that owns that admin key.',
  'bad-signature': 'A document the page sent already signed has a signature that does not verify. Reload the page and build it again.',
  'clock-ahead': "The time of this request is more than 2 minutes ahead of the clock of the extension (the clock of the extension is the reference). Set the date and time of this computer to automatic (time sync), reload the page, then try again.",
  'clock-behind': 'The time of this request is more than 10 minutes older than the clock of the extension: it waited too long, or the clock of this computer moved. Reload the page and try again; if it happens again, set the date and time of this computer to automatic (time sync).',
  declined: 'Press the button again, then click Sign or Refuse in the extension window.',
  busy: 'The extension is busy with another request: answer or close its window, then try again.',
  'origin-not-allowed': 'Add this address to the allowed pages of the extension, or reload the extension.',
  'not-paired': 'This extension is not paired with the admin key of this machine. Pair it from the Machine signer card of this page, then try again.',
  'wrong-key': "This extension holds another admin key than the one of this page. Use the page of the machine that owns that key, or pair the extension again with this machine's key.",
  internal: 'The extension failed by itself. Reload it at chrome://extensions (Reload on the Machine signer card), then try again; if it happens again, update it from this page.',
};

function refusal(reply: Extract<SignReply, { ok: false }>, what = 'the request'): SignerError {
  const said = String(reply.message ?? '').slice(0, 300);
  const code = String(reply.code);
  const technical = `${TECHNICAL_MARK}The extension refused the request (${code}): ${said}`;
  const words = (REFUSAL_WORDS as Record<string, string | undefined>)[code];
  if (words === undefined) {
    // A code this page has no words for (the extension is newer than the page): said as such, with the way out, never as a bare code.
    return new SignerError('rejected', `The extension answered with a code this page does not know this answer for. Reload the page; if it happens again, update the machine module, then: ${UPDATE_FIX} ${NOTHING_SIGNED}${technical}`);
  }
  switch (reply.code) {
    case 'declined': {
      if (said.startsWith('refused in the extension window')) {
        return new SignerError('declined', REFUSED_LINE);
      }
      // What happened, once: without the extension's own "nothing was signed" and "Ask again ..." (both said here).
      const what = said.replace(/:? nothing was signed/i, '').replace(/\.? Ask again.*$/s, '').replace(/\.$/, '');
      return new SignerError('declined', `${NOTHING_SIGNED} ${what.charAt(0).toUpperCase()}${what.slice(1)}. ${words}`);
    }
    case 'busy':
      return new SignerError('busy', `${words} ${NOTHING_SIGNED}`);
    case 'origin-not-allowed':
      return new SignerError('rejected', `The extension does not accept this page (${said}). ${words} ${NOTHING_SIGNED}`);
    case 'unknown-domain': {
      // An extension older than the page does not know a document type the page asks it to sign: the page remembers it (the banner and the disabled Sign follow) and says it in plain words.
      const named = /domain "([^"]{1,80})"/.exec(said)?.[1];
      if (named !== undefined) {
        signerRoute.reportRefusedDomain(named);
      }
      const sign = named === undefined ? 'this kind of document' : domainWords(named);
      return new SignerError('outdated-extension', `Your signer extension is out of date: it cannot sign ${sign}. ${words} ${NOTHING_SIGNED}${technical}`);
    }
    case 'unknown-type':
    case 'bad-version':
      return new SignerError('rejected', `The extension does not understand ${what} (${code}). ${words} ${NOTHING_SIGNED}`);
  }
  return new SignerError('rejected', `The extension refused the request. ${words} ${NOTHING_SIGNED}${technical}`);
}

// The asks that wait for the extension right now. The dialog cancels them (Cancel, the cross, Escape): each one rejects at once and its later reply, if any, is dropped.
const pendingAsks = new Set<(e: SignerError) => void>();
const pendingListeners = new Set<() => void>();
const notifyPending = (): void => pendingListeners.forEach((l) => l());

/** True while at least one ask waits for the extension (the dialog can cancel only then). */
export const hasPendingExtensionAsks = (): boolean => pendingAsks.size > 0;

/** For `useSyncExternalStore`: called when an ask starts or ends. */
export function subscribePendingExtensionAsks(listener: () => void): () => void {
  pendingListeners.add(listener);
  return () => void pendingListeners.delete(listener);
}

/** Rejects every ask that waits for the extension with `cancelled`. A reply that comes later is dropped: nothing reaches the flow that posts. */
export function cancelPendingExtensionAsks(): void {
  const cancel = [...pendingAsks];
  for (const reject of cancel) {
    reject(new SignerError('cancelled', `Cancelled: the page stopped waiting for the extension. ${NOTHING_SIGNED} Nothing was posted. If the extension window opens later, close it. To retry, start the change again.`));
  }
}

/** The port answer, or the cancel of the dialog, whichever comes first; the loser is ignored (a late reply or failure never surfaces). */
function sendCancellable(port: ExtensionPort, message: Parameters<ExtensionPort['send']>[0], timeoutMs: number): Promise<unknown> {
  return new Promise<unknown>((resolve, reject) => {
    let done = false;
    const cancel = (e: SignerError): void => {
      if (done) {
        return;
      }
      done = true;
      pendingAsks.delete(cancel);
      notifyPending();
      reject(e);
    };
    const finish = (settle: () => void): void => {
      if (done) {
        return;
      }
      done = true;
      pendingAsks.delete(cancel);
      notifyPending();
      settle();
    };
    pendingAsks.add(cancel);
    notifyPending();
    port.send(message, { timeoutMs }).then(
      (v) => finish(() => resolve(v)),
      (e: unknown) => finish(() => reject(e)),
    );
  });
}

/** One message to the extension and its raw answer; every failure of the port or refusal of the extension is a `SignerError` that says what to do. */
async function ask(port: ExtensionPort, message: Parameters<ExtensionPort['send']>[0], timeoutMs: number, what?: string): Promise<Record<string, unknown>> {
  let reply: unknown;
  try {
    reply = await sendCancellable(port, message, timeoutMs);
  } catch (e) {
    if (e instanceof SignerError) {
      throw e;
    }
    throw portFailure(e);
  }
  if (!isRecord(reply) || typeof reply['ok'] !== 'boolean') {
    throw new SignerError('bad-reply', `The extension answered with something this page does not understand: update the extension or the machine module. ${NOTHING_SIGNED}`);
  }
  if (!(reply as SignReply).ok) {
    throw refusal(reply as Extract<SignReply, { ok: false }>, what);
  }
  return reply;
}

function operationFailure(e: unknown): never {
  if (e instanceof OperationReplyError) {
    throw new SignerError('bad-reply', getErrorMessage(e));
  }
  throw e;
}

/** The two operations of E4 against the extension: the page proposes inputs, the extension builds, the page verifies what comes back. */
function createOperations(port: ExtensionPort, identity: SignerIdentity): SignerOperations {
  const timeoutMs = identity.timeoutMs ?? SIGN_TIMEOUT_MS;
  const label = identity.label !== undefined ? { label: identity.label } : {};
  const sameKey = (adminKeyId: string, adminPublicKey: string): void => {
    if (adminKeyId !== identity.adminKeyId || adminPublicKey !== identity.adminPublicKey) {
      throw new SignerError('rejected', `The request names another admin key than the one pinned on this machine (${identity.adminKeyId}): reload the page and try again. ${NOTHING_SIGNED}`);
    }
  };
  return {
    async approveCandidacy(request) {
      sameKey(request.adminKeyId, request.adminPublicKey);
      if (request.validForDays !== undefined) {
        throw new SignerError('rejected', `The extension decides how long a registration lasts (no expiry): this page cannot ask for ${request.validForDays} days. Use the command line for a limited registration. ${NOTHING_SIGNED}`);
      }
      const reply = await ask(port, { v: SIGNER_PROTOCOL_VERSION, type: 'approve-candidacy', adminKeyId: identity.adminKeyId, candidate: request.candidate, adminMachine: request.adminMachine, ...label }, timeoutMs);
      try {
        return await readApprovalReply(reply, request);
      } catch (e) {
        return operationFailure(e);
      }
    },
    async distribute(request) {
      sameKey(identity.adminKeyId, request.adminPublicKey);
      const reply = await ask(
        port,
        {
          v: SIGNER_PROTOCOL_VERSION,
          type: 'distribute',
          adminKeyId: identity.adminKeyId,
          adminUuid: request.adminUuid,
          subject: request.subject,
          others: request.others,
          noticeRecipients: request.noticeRecipients,
          aliases: request.aliases,
          selfRegistration: request.selfRegistration === true,
          ...label,
        },
        timeoutMs,
      );
      try {
        return await readDistributionReply(reply, { ...request, selfRegistration: request.selfRegistration === true });
      } catch (e) {
        return operationFailure(e);
      }
    },
  };
}


const bad = (message: string): SignerError => new SignerError('bad-reply', `${message} ${NOTHING_SIGNED}`);

/** Every result of a `sign-many` answer against the item it answers, and every signature against the admin key this machine pinned: one wrong result refuses the whole action. */
async function checkManyResults(items: ManyItem[], raw: unknown, identity: SignerIdentity): Promise<ManyResult[]> {
  if (!Array.isArray(raw) || raw.length !== items.length) {
    throw bad(`The extension answered ${Array.isArray(raw) ? raw.length : 'no'} results for ${items.length} documents: your signer extension is out of date. ${UPDATE_FIX}`);
  }
  const results = raw as Array<Record<string, unknown>>;
  for (const [i, r] of results.entries()) {
    const item = items[i] as ManyItem;
    if (item.kind === 'sign') {
      const signed = r['kind'] === 'signed' ? (r['signed'] as { body?: unknown; signature?: unknown } | undefined) : undefined;
      if (signed === undefined || typeof signed.signature !== 'string' || typeof signed.body !== 'object' || signed.body === null) {
        throw bad(`The extension did not answer with a signature for the document ${i + 1} of ${items.length}: update the extension.`);
      }
      if (canonicalize(signed.body as Json) !== canonicalize(item.body)) {
        throw new SignerError('body-changed', `The extension signed a different document than the one proposed (document ${i + 1} of ${items.length}): nothing is posted. Update the extension; if it keeps happening, treat it as a fault. ${NOTHING_SIGNED}`);
      }
      if (!(await verifyBody(item.domain, { body: item.body, signature: signed.signature } as SignedBody<Json>, identity.adminPublicKey))) {
        throw new SignerError('bad-signature', `The signature of the document ${i + 1} of ${items.length} does not verify with the admin key pinned on this machine (${identity.adminKeyId}): the extension holds another key. Nothing is posted. Unlock the key of this network in the extension (machine status prints the key id).`);
      }
      continue;
    }
    const doc = r['kind'] === 'sealed' ? (r['document'] as { body?: { kind?: unknown; to?: unknown; payload?: unknown }; signature?: unknown } | undefined) : undefined;
    const payload = doc?.body?.payload as { sealed?: unknown } | undefined;
    if (doc === undefined || typeof doc.body !== 'object' || doc.body === null || typeof doc.signature !== 'string' || typeof payload !== 'object' || payload === null || payload.sealed === undefined) {
      throw bad(`The extension did not answer with a sealed document for the document ${i + 1} of ${items.length}: update the extension.`);
    }
    if (doc.body.kind !== item.docKind || doc.body.to !== item.to) {
      throw bad(`The sealed document ${i + 1} of ${items.length} is not the ${item.docKind} for machine ${item.to} that was asked: nothing is posted. Update the extension; if it keeps happening, treat it as a fault.`);
    }
    if (!(await verifyBody(DOCUMENT_DOMAIN_V2, doc as unknown as SignedBody<Json>, identity.adminPublicKey))) {
      throw new SignerError('bad-signature', `The sealed document ${i + 1} of ${items.length} does not verify with the admin key pinned on this machine (${identity.adminKeyId}): the extension holds another key. Nothing is posted. Unlock the key of this network in the extension.`);
    }
  }
  return results as unknown as ManyResult[];
}

/** A `BodySigner` whose signatures come from the extension, each one decided by a click in its popup. It also carries the E4 operations. */
export function createExtensionBodySigner(port: ExtensionPort, identity: SignerIdentity): BodySigner {
  return {
    kind: 'body-signer',
    operations: createOperations(port, identity),
    async signBody<T extends Json>(domain: string, body: T): Promise<SignedBody<T>> {
      if (!isSignerDomain(domain)) {
        throw new SignerError('unknown-domain', `The extension does not sign "${domain}": only its seven document types. ${NOTHING_SIGNED} This is a bug of the page: report it.`);
      }
      const r = await ask(
        port,
        { v: SIGNER_PROTOCOL_VERSION, type: 'sign', domain, body: body as Record<string, Json>, adminKeyId: identity.adminKeyId, ...(identity.label !== undefined ? { label: identity.label } : {}) },
        identity.timeoutMs ?? SIGN_TIMEOUT_MS,
      ) as Extract<SignReply, { ok: true }>;
      const signature = r.signed?.signature;
      if (typeof signature !== 'string') {
        throw new SignerError('bad-reply', `The extension said it signed but sent no signature: update the extension. ${NOTHING_SIGNED}`);
      }
      // The extension signs what it parsed: it must be what this page proposed, byte for byte once canonical.
      if (canonicalize(r.signed.body as Json) !== canonicalize(body)) {
        throw new SignerError('body-changed', `The extension signed a different document than the one proposed: nothing is posted. Update the extension; if it keeps happening, treat it as a fault. ${NOTHING_SIGNED}`);
      }
      const signed: SignedBody<T> = { body, signature };
      if (!(await verifyBody(domain, signed as SignedBody<Json>, identity.adminPublicKey))) {
        throw new SignerError('bad-signature', `The signature does not verify with the admin key pinned on this machine (${identity.adminKeyId}): the extension holds another key. Nothing is posted. Unlock the key of this network in the extension (machine status prints the key id).`);
      }
      return signed;
    },
    async signMany(items: ManyItem[], options: { label?: string } = {}): Promise<ManyResult[]> {
      const label = options.label ?? identity.label;
      // A build without protocol 2 never opens a window for sign-many: say so now instead of waiting for the timeout. When the extension cannot be detected, the ask below names why.
      const detection = await port.detect();
      if (detection.state === 'present' && !(detection.status?.protocols ?? []).includes(SIGNER_PROTOCOL_VERSION_MANY)) {
        throw new SignerError('rejected', `The Machine signer extension${detection.status?.extVersion === undefined ? '' : ` (${detection.status.extVersion})`} is older than this page: it cannot sign several documents with one confirmation. ${UPDATE_FIX} ${NOTHING_SIGNED}`);
      }
      // `previous` (the list signed before, what the extension compares against) is a field an older build refuses: sent only to one that says it reads it.
      const reads = detection.state === 'present' && detection.status?.previousPolicy === true;
      const sent = reads ? items : items.map((item) => (item.kind === 'sign' && item.previous !== undefined ? { kind: item.kind, domain: item.domain, body: item.body } : item));
      const r = (await ask(
        port,
        { v: SIGNER_PROTOCOL_VERSION_MANY, type: 'sign-many', adminKeyId: identity.adminKeyId, items: sent, ...(label !== undefined ? { label } : {}) },
        identity.timeoutMs ?? SIGN_TIMEOUT_MS,
        'the sign-many request (one confirmation for every document of an action: it needs a newer build of the extension)',
      )) as { results?: unknown };
      return checkManyResults(items, r.results, identity);
    },
  };
}

/** Runs `use` with the signer of the extension. The adapter the flows call (spec 5: `withSigner`). */
export function withSigner<T>(port: ExtensionPort, identity: SignerIdentity, use: (signer: BodySigner) => Promise<T>): Promise<T> {
  const signer = createExtensionBodySigner(port, identity);
  return use(signer);
}
