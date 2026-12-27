import { tryKeyId } from './keys.js';
import { POLICY_MODES, type PolicyMode } from './policy.js';
import { isUuid, machineNameProblem } from './reference.js';
import { candidacyCode } from './sas.js';

// The review of a candidacy the relay lists, and the rules of a relay URL. Pure (no I/O): the CLI and the module of the app both call them and keep their own
// wording and types. The relay is untrusted: the verification code is recomputed from the key and random AS RECEIVED, a code the relay sends is only compared.

/** Text from the relay or the candidate that is shown with printable ASCII only: no escape sequence reaches the terminal or the page. */
export const printableAscii = (text: string): string => text.replace(/[^\x20-\x7e]/g, '?');

const normalizeCode = (code: string): string => code.toUpperCase().replace(/[\s-]/g, '');
// Fields in which a relay (or its web UI) might hand over a code of its own: compared, never trusted.
const RELAY_CODE_FIELDS = ['code', 'verificationCode', 'candidacyCode'] as const;

const asObject = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const typeName = (value: unknown): string => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value);

/** Epoch seconds of an ISO 8601 string (strict start `YYYY-MM-DDT`) or of a positive finite number; undefined for anything else. */
function epochSecondsOf(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) {
    return undefined;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined;
}

/** Why a candidacy must not be approved (it can still be rejected). The caller words each kind; the detail carries what the wording needs. */
export type CandidacyProblem =
  | { kind: 'missing'; field: string }
  | { kind: 'bad-date'; field: string; type: string }
  | { kind: 'bad-name'; detail: string }
  | { kind: 'bad-key' }
  /** `message` comes from the computation and may hold text of the relay: sanitize it before showing it. */
  | { kind: 'code-uncomputable'; message: string }
  /** `given` is the text of the relay: sanitize it before showing it. */
  | { kind: 'relay-code-mismatch'; field: string; given: string; computed: string }
  | { kind: 'uuid-missing' }
  | { kind: 'uuid-invalid' }
  | { kind: 'bad-boolean'; field: 'uuidBound' | 'boundToCandidateToken' }
  | { kind: 'expired'; expiresAt: number };

export interface CandidacyReview {
  /** Text fields are AS RECEIVED (empty string when absent): sanitize with `printableAscii` before showing them. */
  id: string;
  name: string;
  hostname: string;
  observedIp: string;
  identityPublicKey: string;
  random: string;
  /** Epoch seconds; undefined when the relay sent no usable date (a problem says so). */
  createdAt: number | undefined;
  expiresAt: number | undefined;
  uuid: string | undefined;
  /** The status the relay states for the entry; undefined when it states none (never assumed). */
  relayStatus: string | undefined;
  /** The relay says the uuid is already bound to a token. Undefined: it did not say (or sent a non-boolean). */
  uuidBound: boolean | undefined;
  /** The label of the token the uuid is bound to, as the relay says it (informative only). AS RECEIVED. */
  boundTokenLabel: string | undefined;
  /** The uuid is bound to the token of THIS candidacy (a re-approval). Undefined: not said, or a non-boolean. */
  boundToCandidateToken: boolean | undefined;
  /** Approving replaces a binding to ANOTHER token: `uuidBound && !boundToCandidateToken`. An unknown boundToCandidateToken is read as a rebind (safe reading). */
  rebind: boolean;
  /** The allow list the candidate says it will follow (decision 135): an intent, unsigned, shown and never trusted. Undefined: not declared (older build or relay), or an unusable value (see `policyModeUnusable`). */
  policyMode: PolicyMode | undefined;
  /** The relay sent a `policyMode` that is neither "admin" nor "local": shown as not declared, with that reason. It never blocks an approval. */
  policyModeUnusable: boolean;
  /** Recomputed from identityPublicKey and random, never taken from the relay. Undefined when it cannot be computed. */
  code: string | undefined;
  problems: CandidacyProblem[];
}

/** What the admin reads before signing for a candidate that chose to manage its own allow list (decisions 68, 135). `name` must be sanitized by the caller. */
export const localModeApprovalNotice = (name: string): string =>
  `"${name}" will manage its own allow list (policy mode local). Policies you sign for it will be refused there, and you will not be able to allow commands for it from here: its owner allows them on that machine (\`machine policy allow\`; \`machine requests --full\` there lists what waits).`;

export function reviewCandidacy(raw: unknown, nowSeconds: number): CandidacyReview {
  const o = asObject(raw);
  const problems: CandidacyProblem[] = [];
  const text = (field: string): string => {
    const v = o[field];
    if (typeof v !== 'string' || v.length === 0) {
      problems.push({ kind: 'missing', field });
      return '';
    }
    return v;
  };
  // The REAL relay dates a candidacy with ISO 8601 strings; epoch seconds numbers are also accepted.
  const epoch = (field: string): number | undefined => {
    const v = o[field];
    if (v === undefined) {
      problems.push({ kind: 'missing', field });
      return undefined;
    }
    const seconds = epochSecondsOf(v);
    if (seconds === undefined) {
      problems.push({ kind: 'bad-date', field, type: typeName(v) });
    }
    return seconds;
  };
  const id = text('id');
  const name = text('name');
  const hostname = typeof o['hostname'] === 'string' ? o['hostname'] : '';
  const identityPublicKey = text('identityPublicKey');
  const random = text('random');
  const observedIp = typeof o['observedIp'] === 'string' ? o['observedIp'] : '';
  const createdAt = epoch('createdAt');
  const expiresAt = epoch('expiresAt');

  if (name !== '') {
    const detail = machineNameProblem(name);
    if (detail) {
      problems.push({ kind: 'bad-name', detail });
    }
  }
  if (identityPublicKey !== '' && tryKeyId(identityPublicKey) === undefined) {
    problems.push({ kind: 'bad-key' });
  }

  let code: string | undefined;
  if (identityPublicKey !== '' && random !== '') {
    try {
      code = candidacyCode(identityPublicKey, random);
    } catch (e) {
      problems.push({ kind: 'code-uncomputable', message: (e as Error).message });
    }
  }
  for (const field of RELAY_CODE_FIELDS) {
    const given = o[field];
    if (typeof given === 'string' && code !== undefined && normalizeCode(given) !== normalizeCode(code)) {
      problems.push({ kind: 'relay-code-mismatch', field, given, computed: code });
    }
  }

  let uuid: string | undefined;
  if (o['uuid'] === undefined) {
    problems.push({ kind: 'uuid-missing' });
  } else if (typeof o['uuid'] !== 'string' || !isUuid(o['uuid']) || o['uuid'] !== o['uuid'].toLowerCase()) {
    problems.push({ kind: 'uuid-invalid' });
  } else {
    uuid = o['uuid'];
  }
  const flag = (field: 'uuidBound' | 'boundToCandidateToken'): boolean | undefined => {
    const v = o[field];
    if (v === undefined) {
      return undefined;
    }
    if (typeof v === 'boolean') {
      return v;
    }
    problems.push({ kind: 'bad-boolean', field });
    return undefined;
  };
  const uuidBound = flag('uuidBound');
  const boundToCandidateToken = flag('boundToCandidateToken');
  const label = o['boundTokenLabel'];
  const boundTokenLabel = typeof label === 'string' && label.length > 0 ? label : undefined;
  const declared = o['policyMode'];
  const policyMode = typeof declared === 'string' && (POLICY_MODES as readonly string[]).includes(declared) ? (declared as PolicyMode) : undefined;
  if (expiresAt !== undefined && nowSeconds >= expiresAt) {
    problems.push({ kind: 'expired', expiresAt });
  }

  return {
    id,
    name,
    hostname,
    observedIp,
    identityPublicKey,
    random,
    createdAt,
    expiresAt,
    uuid,
    relayStatus: typeof o['status'] === 'string' && o['status'].length > 0 ? o['status'] : undefined,
    uuidBound,
    boundTokenLabel,
    boundToCandidateToken,
    rebind: uuidBound === true && boundToCandidateToken !== true,
    policyMode,
    policyModeUnusable: declared !== undefined && policyMode === undefined,
    code,
    problems,
  };
}

// ---- relay URL ----

export type RelayUrlProblem =
  | { kind: 'not-a-url' }
  /** A name over plain http (even "localhost"): the resolver decides where it points, so it is never trusted as loopback. */
  | { kind: 'localhost-http'; hostname: string }
  | { kind: 'not-https' }
  | { kind: 'credentials' }
  | { kind: 'query-or-fragment' };

export type RelayUrlCheck = { url: URL; problem?: undefined } | { url?: undefined; problem: RelayUrlProblem };

/**
 * The rules of a relay URL: https, except plain http on the IP literals 127.0.0.1 and [::1]; no credentials, no query, no fragment. The caller words the problem
 * and builds the normalized text from `url`. `allowCredentialsAndQuery` skips the last two rules (the module of the app has never applied them).
 */
export function checkRelayUrl(input: string, options: { allowCredentialsAndQuery?: boolean } = {}): RelayUrlCheck {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return { problem: { kind: 'not-a-url' } };
  }
  // Only the IP literals: the resolver decides where a name (even "localhost") points.
  const loopback = url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.protocol === 'http:' && /^(.+\.)?localhost$/i.test(url.hostname)) {
    return { problem: { kind: 'localhost-http', hostname: url.hostname } };
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    return { problem: { kind: 'not-https' } };
  }
  if (options.allowCredentialsAndQuery !== true) {
    if (url.username !== '' || url.password !== '') {
      return { problem: { kind: 'credentials' } };
    }
    if (url.search !== '' || url.hash !== '') {
      return { problem: { kind: 'query-or-fragment' } };
    }
  }
  return { url };
}
