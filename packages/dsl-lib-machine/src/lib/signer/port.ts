import { SIGNER_PROTOCOL_VERSION, type PageMessage, type StatusReply } from '@wadeck-app/machine-webcrypto';
import { getErrorMessage } from '@wadeck-app/machine-core/src/errors.js';
import { isRecord } from '@wadeck-app/machine-core/src/isRecord.js';

// The page side of the signer extension (spec browser-signer-extension.md sections 5, 6, 11): the ONE interface the flows talk to. The real implementation is
// `createChromePort` (chrome.runtime.sendMessage), the tests and the dev scenarios use `createFakeExtensionPort`. Nothing here is silent: a port that cannot
// say whether the extension is there answers `unknown`, and the page says so.

export type DetectState = 'present' | 'absent' | 'unknown';

/** What went wrong reaching the extension. Each code names ONE situation; `absent` codes mean the browser says no extension answers, `unknown` ones mean we cannot tell. */
export type PortFailureCode =
  | 'no-chrome-runtime'
  | 'no-extension'
  | 'origin-not-allowed'
  | 'no-extension-id'
  | 'timeout'
  | 'bad-reply'
  | 'bad-version'
  | 'chrome-error';

const STATE_OF: Record<PortFailureCode, 'absent' | 'unknown'> = {
  'no-chrome-runtime': 'absent',
  'no-extension': 'absent',
  'origin-not-allowed': 'absent',
  'no-extension-id': 'unknown',
  timeout: 'unknown',
  'bad-reply': 'unknown',
  'bad-version': 'unknown',
  'chrome-error': 'unknown',
};

/** The sentence to show for each failure, with the fix. */
const REASON: Record<PortFailureCode, string> = {
  'no-chrome-runtime': 'this browser cannot reach extensions from this page (not Chrome?)',
  'no-extension': 'no extension with the expected id answered (not installed, or disabled)',
  'origin-not-allowed': 'the extension does not accept this page (origin not in its build list)',
  'no-extension-id': 'this build of the module does not know the extension id',
  timeout: 'the extension did not answer in time',
  'bad-reply': 'the extension answered something unexpected',
  'bad-version': 'the extension speaks another message version',
  'chrome-error': 'the browser failed to contact the extension',
};

export class PortError extends Error {
  readonly state: 'absent' | 'unknown';
  constructor(
    readonly code: PortFailureCode,
    /** The raw text of the browser when there is one (for the detail line). Never a passphrase: a port never sees one. */
    readonly detail?: string,
  ) {
    super(`${REASON[code]}${detail !== undefined && detail !== '' ? ` (${detail})` : ''}`);
    this.name = 'PortError';
    this.state = STATE_OF[code];
  }
}

export interface Detection {
  state: DetectState;
  /** `ok` when present, else the failure code. */
  code: 'ok' | PortFailureCode;
  /** One sentence: why the page thinks so. */
  reason: string;
  /** What the extension said about itself, when present. */
  status?: StatusReply;
}

export interface SendOptions {
  /** How long to wait for the answer. A signature waits for a human in a popup: the caller gives a long one. */
  timeoutMs?: number;
}

export interface ExtensionPort {
  /** Sends one message of the protocol; resolves with the extension's reply as it came (the caller validates it). Rejects with a `PortError`. */
  send(message: PageMessage, options?: SendOptions): Promise<unknown>;
  /** Asks `status` and says whether the extension is there. Never throws. */
  detect(): Promise<Detection>;
}

export const STATUS_TIMEOUT_MS = 5_000;

function isStatusReply(value: unknown): value is StatusReply {
  if (!isRecord(value)) {
    return false;
  }
  const r = value;
  return typeof r['unlocked'] === 'boolean' && (r['extVersion'] === undefined || typeof r['extVersion'] === 'string') && (r['protocols'] === undefined || (Array.isArray(r['protocols']) && r['protocols'].every((p) => typeof p === 'number'))) && (r['domains'] === undefined || (Array.isArray(r['domains']) && r['domains'].every((d) => typeof d === 'string'))) && (r['clockBound'] === undefined || typeof r['clockBound'] === 'boolean') && (r['previousPolicy'] === undefined || typeof r['previousPolicy'] === 'boolean') &&typeof r['keep'] === 'string';
}

/** The `detect()` of every port: one `status` message, its reply checked, every failure named. */
export async function detectVia(port: Pick<ExtensionPort, 'send'>): Promise<Detection> {
  try {
    const reply = await port.send({ v: SIGNER_PROTOCOL_VERSION, type: 'status' }, { timeoutMs: STATUS_TIMEOUT_MS });
    if (typeof reply === 'object' && reply !== null && (reply as { v?: unknown }).v !== SIGNER_PROTOCOL_VERSION && (reply as { ok?: unknown }).ok !== false) {
      const theirs = String((reply as { v?: unknown }).v);
      return { state: 'unknown', code: 'bad-version', reason: `${REASON['bad-version']} (it speaks version ${theirs.slice(0, 12)}, this page speaks ${SIGNER_PROTOCOL_VERSION}): update the extension or the machine module` };
    }
    if (typeof reply === 'object' && reply !== null && (reply as { ok?: unknown; code?: unknown }).ok === false && (reply as { code?: unknown }).code === 'origin-not-allowed') {
      return { state: 'absent', code: 'origin-not-allowed', reason: `${REASON['origin-not-allowed']}. Rebuild it with this page address as --origin` };
    }
    if (typeof reply === 'object' && reply !== null && (reply as { ok?: unknown }).ok === false && typeof (reply as { message?: unknown }).message === 'string') {
      // The extension is there and says what is wrong (damaged stored data, a fault): its words, with their fix, not a guess.
      const refused = reply as { code?: unknown; message: string };
      return { state: 'unknown', code: 'bad-reply', reason: refused.message.slice(0, 300) };
    }
    if (!isStatusReply(reply)) {
      return { state: 'unknown', code: 'bad-reply', reason: `${REASON['bad-reply']}: update the extension or the machine module` };
    }
    return { state: 'present', code: 'ok', reason: reply.extVersion === undefined ? 'the extension answered (it does not report its version)' : `the extension answered (version ${reply.extVersion.slice(0, 40)})`, status: reply };
  } catch (e) {
    if (e instanceof PortError) {
      return { state: e.state, code: e.code, reason: getErrorMessage(e) };
    }
    return { state: 'unknown', code: 'chrome-error', reason: `${REASON['chrome-error']}: ${(e as Error).message}` };
  }
}

/** Rejects with a `timeout` PortError when `promise` is still pending after `ms`. */
export function withTimeout<T>(promise: Promise<T>, ms: number | undefined): Promise<T> {
  if (ms === undefined) {
    return promise;
  }
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new PortError('timeout', `${Math.round(ms / 1000)} s`)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}
