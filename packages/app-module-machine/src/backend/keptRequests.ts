import { offlineKindOf, parseSetView, type AdminSetView, type ReadRequestsListAnswer } from '@wadeck-app/machine-core';
import { remoteSets, type LoadSetsInput, type SetProvenance, type SetRow } from './allowSets.js';
import { remoteRequestsPage, type OfflineInfo, type RemoteRequestsPage } from './requests.js';

// The Requests page of a peer that does not answer (MACH-250): its owner still sees what the peer holds for them. Two local sources, no connection: the last good read of the peer
// ("as of <time>") and what THIS machine asked it for ("pending delivery", or delivered). Display data only: approving goes through the same signed document as a live row (delivered to the
// peer when it is reachable, kept for it by the relay inbox otherwise). A held request is a live connection: it is never listed from a copy.

/** The answer of the daemon command `remoteRequestsKept` (machine-cli requestsViaDaemon.ts). */
export type KeptAnswer =
  | { ok: true; peer: { uuid: string; name: string }; self: { uuid: string; name: string }; now: number; cache?: { at: number; answer: ReadRequestsListAnswer }; sent: Array<{ state: 'pending-delivery' | 'delivered'; sentAt: number; deliveredAt?: number; view: Record<string, unknown> }>; warnings: string[] }
  | { ok: false; reason: string; message: string };

export interface KeptPageInput {
  kept: KeptAnswer;
  failure: { reason: string; message: string };
  call: LoadSetsInput['call'];
  /** This machine's clock, epoch seconds. */
  nowSeconds: number;
  /** `refusedKeepDays` of this machine (decision 212). */
  keepDays?: number;
}

const tag = (rows: SetRow[], provenanceOf: (id: string) => SetProvenance | undefined): SetRow[] =>
  rows.map((row) => {
    const provenance = provenanceOf(row.id);
    return provenance === undefined ? row : { ...row, provenance };
  });

/** The page of the peer from what is kept, or undefined when nothing is kept for it (the caller then answers the failure as it is). */
export async function keptRemotePage(input: KeptPageInput): Promise<(RemoteRequestsPage & { offline: OfflineInfo }) | undefined> {
  const { kept, nowSeconds } = input;
  if (!kept.ok) {
    return undefined;
  }
  const { cache, peer } = kept;
  const notes: string[] = [...kept.warnings];
  const cachedViews: AdminSetView[] = [];
  let advancedNow = nowSeconds;
  if (cache !== undefined) {
    // The peer's clock moves on at the pace of this one: its "now" at the read, plus the time since, keeps the skew the read measured and the times left right.
    advancedNow = cache.answer.now + (nowSeconds - cache.at);
    for (const set of cache.answer.sets ?? []) if (set.expiresAt > advancedNow) {
      cachedViews.push(set);
    }
  }
  const sentViews: Array<{ view: AdminSetView; provenance: SetProvenance }> = [];
  let unreadable = 0;
  for (const s of kept.sent) {
    const view = parseSetView(s.view);
    if (view === undefined) {
      unreadable += 1;
      continue;
    }
    // Known from the read of the peer already: listed once, with the certainty of that read.
    if (cachedViews.some((c) => c.id === view.id || c.digest === view.digest)) {
      continue;
    }
    sentViews.push({ view, provenance: s.state === 'pending-delivery' ? { kind: 'pending-delivery', at: s.sentAt } : { kind: 'as-of', at: s.deliveredAt ?? s.sentAt } });
  }
  if (unreadable > 0) {
    notes.push(`${unreadable} request${unreadable === 1 ? '' : 's'} sent to ${peer.name} cannot be read and ${unreadable === 1 ? 'is' : 'are'} not shown (sent-sets.json: delete it, ${peer.name} keeps its own copy).`);
  }
  const pending = cache?.answer.pending ?? [];
  if (cachedViews.length === 0 && sentViews.length === 0 && pending.length === 0) {
    return undefined;
  }

  const machine = { uuid: peer.uuid, name: peer.name };
  const base: ReadRequestsListAnswer = cache !== undefined
    ? { ...cache.answer, now: advancedNow, waiting: [] }
    : { type: 'requests-list', id: '', machine, policyMode: 'admin', now: nowSeconds, chain: { ok: true }, pendingTotal: 0, allowedNow: 0, waiting: [], pending: [], truncated: false };
  if (cache === undefined) {
    notes.push(`The policy mode of ${peer.name} was never read from this machine: Allow checks it when you sign.`);
  }
  if ((cache?.answer.waiting.length ?? 0) > 0) {
    notes.push(`${peer.name} held ${cache?.answer.waiting.length} request${cache?.answer.waiting.length === 1 ? '' : 's'} for approval when it was last read: a held request is a live connection, so it is not listed until ${peer.name} answers.`);
  }

  const fromRead = await remoteSets({ call: input.call, machine, answer: { now: advancedNow, sets: cachedViews, setsTotal: cachedViews.length } });
  const fromSent = await remoteSets({ call: input.call, machine, answer: { now: nowSeconds, sets: sentViews.map((s) => s.view), setsTotal: sentViews.length } });
  const sets = [
    ...tag(fromRead.sets, () => (cache === undefined ? undefined : { kind: 'as-of', at: cache.at })),
    ...tag(fromSent.sets, (id) => sentViews.find((s) => s.view.id === id)?.provenance),
  ];
  const setsError = [fromRead.setsError, fromSent.setsError].filter((e) => e !== '').join(' ');
  const page = remoteRequestsPage(base, nowSeconds, { sets, setsError }, input.keepDays);
  return { ...page, notes: [...page.notes, ...notes], offline: { kind: offlineKindOf(input.failure.message) === 'asleep' ? 'asleep' : 'unreachable', message: input.failure.message, ...(cache === undefined ? {} : { cacheAt: cache.at }) } };
}
