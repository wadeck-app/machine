import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chooseCarriers, classifyCarryRefusal, type DocumentKind, type PolicyBody, type SignedDocument, type SignedNoticeRecipients, getErrorMessage } from '@wadeck-app/machine-core';
import type { DirectAttempt } from './directDelivery.js';
import { withFileLock, writeFileAtomic } from './fsutil.js';

// The ORIGIN side of the carriers (carriers.md WP-11, D-C38 to D-C40): the machine that signs a document and could not hand it to its addressee gives it to the other
// trusted machines (`carry-put`) and keeps its own copy in `<configDir>/carry-origin.json`, with what the carriers CLAIMED (named, dated) and the sidecar the notices
// need. The daemon adopts these copies into its carry store (carryRuntime.ts), so the origin is a carrier too and hands the document over when the addressee
// returns, without a passphrase. A copy is dropped only when a verified signed ack came back: `markOriginApplied`. "held by" is a claim, "applied" is a signature.

export const ORIGIN_FILE = 'carry-origin.json';
export const ORIGIN_FILE_VERSION = 1;
/** Entries kept at most (live, applied and expired): the file stays small. */
export const ORIGIN_MAX_ENTRIES = 512;
/** An expired or applied entry stays this long for the display, then goes. */
const KEEP_AFTER_END_SECONDS = 7 * 86_400;
const DAY = 86_400;

export const originFile = (configDir: string): string => join(configDir, ORIGIN_FILE);

/** What a notice needs that is not inside the sealed document (deliveryRetry.ts keeps the same facts in memory). */
export type OriginSidecar = { kind: 'policy'; policy: PolicyBody } | { kind: 'notice-recipients'; noticeList: SignedNoticeRecipients };

export interface OriginHolder {
  uuid: string;
  name: string;
  /** Epoch seconds of the claim (`carry-stored`). */
  at: number;
}

export interface OriginMeta {
  id: string;
  to: string;
  toName: string;
  kind: string;
  issuedAt: number;
  expiresAt: number;
}

export interface OriginEntry {
  meta: OriginMeta;
  /** Absent once the target acknowledged it (the copy is no longer needed). */
  document?: SignedDocument;
  sidecar?: OriginSidecar;
  holders: OriginHolder[];
  applied?: { at: number };
}

export interface OriginCopyInput {
  document: SignedDocument;
  toName: string;
  holders: OriginHolder[];
  sidecar?: OriginSidecar;
}

const fixFile = (file: string): string => `move it aside (it is only a copy of what was signed here; \`machine admin resend <machine>\` signs the documents again)`;

function load(configDir: string, now: number): { entries: OriginEntry[]; pruned: boolean } {
  const file = originFile(configDir);
  if (!existsSync(file)) {
    return { entries: [], pruned: false };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    if (e instanceof SyntaxError) {
      throw new Error(`${file} is not valid JSON (${getErrorMessage(e)}): ${fixFile(file)}`);
    }
    throw new Error(`${file} cannot be read (${(e as Error).message}): check its permissions, or ${fixFile(file)}`);
  }
  const data = raw as { v?: unknown; entries?: unknown } | null;
  if (typeof data !== 'object' || data === null || Array.isArray(data) || typeof data.v !== 'number') {
    throw new Error(`${file} has no "v" version field: ${fixFile(file)}`);
  }
  if (data.v > ORIGIN_FILE_VERSION) {
    throw new Error(`${file} was written by a newer build (file version ${data.v}, this build reads version ${ORIGIN_FILE_VERSION}): run \`machine cli update\` on this machine; the file is left untouched`);
  }
  if (!Array.isArray(data.entries) || !data.entries.every(validEntry)) {
    throw new Error(`${file} does not hold a list of documents: ${fixFile(file)}`);
  }
  const entries = (data.entries as OriginEntry[]).filter((e) => now < (e.applied?.at ?? e.meta.expiresAt) + KEEP_AFTER_END_SECONDS);
  return { entries, pruned: entries.length !== data.entries.length };
}

function validEntry(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) {
    return false;
  }
  const { meta, holders } = e as OriginEntry;
  return typeof meta === 'object' && meta !== null && typeof meta.id === 'string' && typeof meta.to === 'string' && typeof meta.toName === 'string' && typeof meta.kind === 'string' && Number.isFinite(meta.issuedAt) && Number.isFinite(meta.expiresAt) && Array.isArray(holders);
}

const save = (configDir: string, entries: OriginEntry[]): void => writeFileAtomic(originFile(configDir), `${JSON.stringify({ v: ORIGIN_FILE_VERSION, entries })}\n`, 0o600);

/** The entries (oldest first). A missing file is an empty list; a damaged one throws with the file and the fix. */
export function readOrigin(configDir: string, now: number): OriginEntry[] {
  return load(configDir, now).entries.sort((a, b) => a.meta.issuedAt - b.meta.issuedAt || (a.meta.id < b.meta.id ? -1 : 1));
}

/** Keeps the copy of a document signed here (before any dial) and merges the claims of the carriers; the same id again changes nothing else. */
export function recordOriginCopy(configDir: string, input: OriginCopyInput, now: number): OriginEntry {
  const { body } = input.document;
  return withFileLock(originFile(configDir), () => {
    const { entries } = load(configDir, now);
    const known = entries.find((e) => e.meta.id === body.id);
    const merged = new Map<string, OriginHolder>();
    for (const h of [...(known?.holders ?? []), ...input.holders]) {
      const had = merged.get(h.uuid);
      if (had === undefined || h.at >= had.at) {
        merged.set(h.uuid, h);
      }
    }
    const entry: OriginEntry = known ?? { meta: { id: body.id, to: body.to, toName: input.toName, kind: body.kind, issuedAt: body.issuedAt, expiresAt: body.expiresAt }, holders: [] };
    entry.holders = [...merged.values()];
    if (known === undefined) {
      entry.document = input.document;
      if (input.sidecar !== undefined) {
        entry.sidecar = input.sidecar;
      }
      entries.push(entry);
    }
    // Full of live documents: refuse loudly, never drop a copy that is still needed.
    if (entries.length > ORIGIN_MAX_ENTRIES) {
      const room = entries.filter((e) => e.applied !== undefined || now > e.meta.expiresAt).sort((a, b) => a.meta.expiresAt - b.meta.expiresAt);
      while (entries.length > ORIGIN_MAX_ENTRIES && room.length > 0) entries.splice(entries.indexOf(room.shift() as OriginEntry), 1);
      if (entries.length > ORIGIN_MAX_ENTRIES) {
        throw new Error(`${originFile(configDir)} already holds ${ORIGIN_MAX_ENTRIES} documents that no machine acknowledged: this one was not kept. Fix: \`machine admin resend <machine>\` for the machines that are online, or wait for the older ones to expire`);
      }
    }
    save(configDir, entries);
    return entry;
  });
}

/** A verified signed ack arrived for these ids: the copy and the sidecar go, the facts stay for the display. Returns what changed, as it was (the sidecar clears the notices). */
export function markOriginApplied(configDir: string, ids: string[], at: number): OriginEntry[] {
  if (ids.length === 0 || !existsSync(originFile(configDir))) {
    return [];
  }
  return withFileLock(originFile(configDir), () => {
    const { entries } = load(configDir, at);
    const changed: OriginEntry[] = [];
    for (const e of entries) {
      if (!ids.includes(e.meta.id) || e.applied !== undefined) {
        continue;
      }
      changed.push({ ...e, meta: { ...e.meta }, holders: [...e.holders] });
      delete e.document;
      delete e.sidecar;
      e.applied = { at };
    }
    if (changed.length > 0) {
      save(configDir, entries);
    }
    return changed;
  });
}

export type OriginState = 'sent' | 'held' | 'applied' | 'expired';

export interface OriginRow {
  id: string;
  to: string;
  toName: string;
  kind: string;
  state: OriginState;
  /** Names of the machines that CLAIMED to hold it (never proof). */
  heldBy: string[];
  expiresAt: number;
  /** One sentence for a person. */
  text: string;
  /** A warning with its fix, when the document needs attention. */
  warn?: string;
}

const PROTECTED: readonly string[] = ['policy-op', 'revocation'];

/** Sent / held by / applied / expired per document signed here (carriers.md D-C23). `applied` only comes from a verified signed ack (`markOriginApplied`). */
export function originRows(entries: readonly OriginEntry[], now: number): OriginRow[] {
  return entries.map((e): OriginRow => {
    const { meta } = e;
    const heldBy = e.holders.map((h) => h.name);
    const base = { id: meta.id, to: meta.to, toName: meta.toName, kind: meta.kind, heldBy, expiresAt: meta.expiresAt };
    if (e.applied !== undefined) {
      return { ...base, state: 'applied', text: `${meta.kind} applied (acknowledged with the signature of ${meta.toName})` };
    }
    if (now > meta.expiresAt) {
      return { ...base, state: 'expired', text: `${meta.kind} expired without an acknowledgement`, warn: `${meta.toName}: the ${meta.kind} signed here expired without an acknowledgement, so ${meta.toName} did not apply it. Fix: run \`machine admin resend ${meta.toName}\` (it asks the admin passphrase and signs fresh documents)` };
    }
    const state: OriginState = heldBy.length > 0 ? 'held' : 'sent';
    const text = state === 'held' ? `${meta.kind} held by ${heldBy.join(', ')} (reported by them), not applied yet` : `${meta.kind} signed here, no machine confirmed holding it, not applied yet`;
    const parts: string[] = [];
    if (PROTECTED.includes(meta.kind)) {
      if (now - meta.issuedAt > DAY) {
        parts.push(`no acknowledgement from ${meta.toName} after 24 h`);
      }
      const left = meta.expiresAt - now;
      if (left < 10 * DAY) {
        parts.push(`expires in ${Math.max(1, Math.ceil(left / DAY))} day${Math.ceil(left / DAY) === 1 ? '' : 's'}`);
      }
    }
    return { ...base, state, text, ...(parts.length > 0 ? { warn: `the ${meta.kind} for ${meta.toName}: ${parts.join('; ')}. Fix: bring ${meta.toName} online, or run \`machine admin resend ${meta.toName}\`` } : {}) };
  });
}

/** The rows of `machine status` for the documents signed here: live ones as a fact line, an expired one or one that needs attention as a [warn] with its fix. A damaged file is one [warn]. */
export function originStatus(configDir: string, now: number): { lines: string[]; rows: OriginRow[] } {
  let rows: OriginRow[];
  try {
    rows = originRows(readOrigin(configDir, now), now);
  } catch (e) {
    return { lines: [`[warn] ${(e as Error).message}`], rows: [] };
  }
  const lines: string[] = [];
  for (const r of rows) {
    if (r.state === 'applied') {
      continue;
    }
    if (r.state !== 'expired') {
      lines.push(`carry: for ${r.toName}: ${r.text}`);
    }
    if (r.warn !== undefined) {
      lines.push(`[warn] ${r.warn}`);
    }
  }
  return { lines, rows };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// The fan-out at signing.

/** The outcome word `chooseCarriers` expects for a direct delivery that did not take, or undefined when there is nothing to carry (no channel at all). */
export function carryOutcomeOf(attempt: Extract<DirectAttempt, { ok: false }>): string | undefined {
  switch (attempt.code) {
    case 'unknown-peer':
      return undefined;
    case 'unreachable':
    case 'no-answer':
    case 'peer-too-old':
      return attempt.code;
    case 'refused': {
      const reason = attempt.refusal?.reason ?? 'refused';
      return classifyCarryRefusal(reason) === 'content' ? reason : 'deferred';
    }
    case 'unexpected-answer':
      return 'unexpected-answer';
  }
}

/** The answer of one `carry-put` to one carrier. `unreachable`: no connection at all (the peer is not asked again in this run). */
export type CarryPutResult = { status: 'stored' } | { status: 'duplicate' } | { status: 'refused'; reason: string; message: string } | { status: 'failed'; message: string; unreachable?: boolean };

export interface CarryHandOver {
  /** True when the planner chose to carry it (the origin copy was kept). */
  carried: boolean;
  skipped?: { reason: 'delivered' | 'refused' | 'not-carried-kind' | 'revoked-addressee'; message: string };
  /** Machines that answered `carry-stored` (a claim). */
  holders: Array<{ uuid: string; name: string }>;
  refusals: Array<{ uuid: string; name: string; cause: string }>;
  /** No other machine holds it: only this machine does. */
  noPeer: boolean;
  /** Cause and fix when `noPeer`. */
  message: string;
  /** The own copy could not be written (never fails the distribution). */
  problem?: string;
}

export interface CarryHandOverInput {
  to: { uuid: string; name: string };
  document: SignedDocument;
  /** `carryOutcomeOf` of the failed direct delivery. */
  outcome: string;
  sidecar?: OriginSidecar;
}

export interface CarryFanOut {
  /** Never throws. */
  handOver(input: CarryHandOverInput): Promise<CarryHandOver>;
}

export interface CarryFanOutDeps {
  configDir: string;
  /** Uuid of this machine. */
  origin: string;
  /** Epoch seconds. */
  now: () => number;
  /** The trusted, non-revoked peers of this machine (candidate carriers). */
  peers: () => Array<{ uuid: string; name: string }>;
  isRevoked: (uuid: string) => boolean;
  /** One `carry-put` to one peer; never throws. */
  putTo: (peer: { uuid: string; name: string }, document: SignedDocument) => Promise<CarryPutResult>;
  log: (line: string) => void;
}

/** ONE place that chooses and hands over (carryPlan.ts chooses): used by every distribution path through `put` of distribute.ts. */
export function createCarryFanOut(deps: CarryFanOutDeps): CarryFanOut {
  // A peer that could not be connected is not tried again by the same command: a distribution sends several documents (as the direct delivery does).
  const unreachable = new Set<string>();
  return {
    async handOver(input) {
      const { to, document } = input;
      const peers = deps.peers();
      const names = new Map(peers.map((p) => [p.uuid, p.name]));
      const plan = chooseCarriers({
        origin: deps.origin,
        documents: [{ id: document.body.id, to: to.uuid, kind: document.body.kind as DocumentKind, outcome: input.outcome }],
        candidates: peers.map((p) => ({ uuid: p.uuid, answer: unreachable.has(p.uuid) ? ('none' as const) : ('handshake' as const) })),
        isTrusted: (uuid) => names.has(uuid),
        isRevoked: deps.isRevoked,
      });
      const skipped = plan.skipped[0];
      const carried = plan.carried[0];
      if (skipped !== undefined || carried === undefined) {
        return { carried: false, holders: [], refusals: [], noPeer: false, message: skipped?.message ?? '', ...(skipped !== undefined ? { skipped: { reason: skipped.reason, message: skipped.message } } : {}) };
      }
      let problem: string | undefined;
      const keep = (holders: OriginHolder[]): void => {
        try {
          recordOriginCopy(deps.configDir, { document, toName: to.name, holders, ...(input.sidecar !== undefined ? { sidecar: input.sidecar } : {}) }, deps.now());
        } catch (e) {
          problem = (e as Error).message;
        }
      };
      // The own copy first: a crash while dialing loses nothing.
      keep([]);
      const holders: Array<{ uuid: string; name: string }> = [];
      const refusals: CarryHandOver['refusals'] = [];
      for (const uuid of carried.peers) {
        const peer = { uuid, name: names.get(uuid) ?? uuid };
        let result: CarryPutResult;
        try {
          result = await deps.putTo(peer, document);
        } catch (e) {
          result = { status: 'failed', message: (e as Error).message };
        }
        if (result.status === 'stored' || result.status === 'duplicate') {
          holders.push(peer);
        } else if (result.status === 'refused') {
          refusals.push({ ...peer, cause: `${result.reason}: ${result.message}` });
        } else {
          if (result.unreachable === true) {
            unreachable.add(uuid);
          }
          refusals.push({ ...peer, cause: result.message });
        }
      }
      if (holders.length > 0) {
        keep(holders.map((h) => ({ ...h, at: deps.now() })));
      }
      const noPeer = holders.length === 0;
      return {
        carried: true,
        holders,
        refusals,
        noPeer,
        message: noPeer ? `no other machine took it: only this machine holds the document for ${to.name}, run \`machine admin resend ${to.name}\` when another machine is online` : '',
        ...(problem !== undefined ? { problem } : {}),
      };
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// Which fan-out belongs to a direct delivery: `directDeliveryFor` (the real one, used by every command and by the page) registers its own, so every `put` reaches the
// carriers without each of the call sites passing it. A fake `direct` (tests) has none.

const registry = new WeakMap<object, CarryFanOut>();
export const registerCarry = (direct: object, fanOut: CarryFanOut): void => void registry.set(direct, fanOut);
export const carryOf = (direct: object | undefined): CarryFanOut | undefined => (direct === undefined ? undefined : registry.get(direct));
