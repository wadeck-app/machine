import type { ErrorBody } from './routeContracts.js';

// The sets of commands on the Requests page, on mock data (dev-only scenarios, allow-set-request.md slice 3): the rows a machine reports, as the backend `setRows` builds them, and
// the state changes of the POST /allow-sets/resolve route and of an Allow that signs some entries. Pure, BROWSER-SAFE (no import of another package, no Node API).
// `backend/scenarioSeeds/setsMock.test.ts` proves the rows have the keys and the wording of the real ones.

export type SetEntryStatus = 'new' | 'renew' | 'already-allowed' | 'different' | 'refused' | 'declined';

export interface SetEntrySeed {
  id?: string;
  shell?: string;
  text: string;
  why?: string;
  times?: number;
  for?: string;
  stdin?: { format: 'text' | 'json'; maxBytes: number; chars: string[] };
  /** What the admin machine finds against the policy it signed: default `new`. */
  status?: SetEntryStatus;
  /** The sentence of a `refused` entry (the others have the standard ones). */
  note?: string;
}

export interface SetSeed {
  id: string;
  name: string;
  tool?: string;
  peerUuid: string;
  peerName: string;
  why?: string;
  /** Seconds the set lives from the start of the scenario. */
  ttlSeconds: number;
  /** Seconds before the start of the scenario at which it was asked (default 300). */
  askedSecondsAgo?: number;
  entries: SetEntrySeed[];
  /** Entries the owner declined before the scenario starts (1-based). */
  declined?: number[];
  statusNote?: string;
  /** The command aliases the manifest defines (`<@name>`): the page lists each as a row, ticked by default, with the entries that use it. */
  aliases?: Array<{ name: string; text: string }>;
}

/** What changes while a scenario runs. */
export interface SetsState {
  /** Sets that ended: `denied`, or `resolved` (every entry decided). */
  closed: Record<string, 'denied' | 'resolved'>;
  declined: Record<string, number[]>;
  /** `<machine uuid>|<shell>|<text>` of the entries a policy signed in this scenario. */
  allowed: string[];
  /** The route POST /allow-sets/resolve refuses with this sentence (the scenario of a mark that fails). */
  resolveRefusal?: string;
}

export const emptySetsState = (resolveRefusal?: string): SetsState => ({ closed: {}, declined: {}, allowed: [], ...(resolveRefusal === undefined ? {} : { resolveRefusal }) });

const NOTE: Record<'renew' | 'different' | 'already-allowed' | 'declined', string> = {
  renew: 'an entry for this text exists but it expired: signing it again renews it',
  different: 'the same command is allowed for the shell bash, not for "sh": picking it adds an entry for "sh"',
  'already-allowed': 'already allowed on this machine: nothing to sign for it (an entry that is used up is renewed with `machine admin allow <machine> --renew`)',
  declined: 'the owner declined it',
};
const LABEL: Record<string, string> = { renew: 'renew needed', different: 'different shell' };
const DAY = 86400;

/** The flag of a hint the owner must see (permanent, 50 calls or more, more than 7 days): machine-core `askRisk`. */
function flagOf(entry: SetEntrySeed): string | undefined {
  if (entry.for === 'permanent') {
    return 'permanent (no limit)';
  }
  if (entry.times !== undefined && entry.times >= 50) {
    return `a large number of calls (${entry.times})`;
  }
  const m = entry.for === undefined ? null : /^(\d+)([smhd])$/.exec(entry.for);
  if (m !== null && Number(m[1]) * ({ s: 1, m: 60, h: 3600, d: DAY }[m[2] as 's' | 'm' | 'h' | 'd'] ?? 1) > 7 * DAY) {
    return `a long duration (${entry.for})`;
  }
  return undefined;
}

const key = (machineUuid: string, shell: string, text: string): string => `${machineUuid}|${shell}|${text}`;

/** A set is over when the owner denied it or nothing in it can be decided any more (every entry allowed, declined or refused). */
function decided(seed: SetSeed, machineUuid: string, state: SetsState): boolean {
  if (state.closed[seed.id] !== undefined) {
    return true;
  }
  return rowEntries(seed, machineUuid, state).every((e) => !e.pickable);
}

function rowEntries(seed: SetSeed, machineUuid: string, state: SetsState) {
  const declined = [...(seed.declined ?? []), ...(state.declined[seed.id] ?? [])];
  return seed.entries.map((e, i) => {
    const index = i + 1;
    const shell = e.shell ?? 'sh';
    const status: SetEntryStatus = declined.includes(index) ? 'declined' : state.allowed.includes(key(machineUuid, shell, e.text)) ? 'already-allowed' : (e.status ?? 'new');
    const pickable = status === 'new' || status === 'renew' || status === 'different';
    const flag = flagOf(e);
    const note = status === 'new' ? undefined : status === 'refused' ? (e.note ?? 'this text can never be allowed') : NOTE[status];
    return {
      index,
      id: e.id ?? `entry-${index}`,
      shell,
      text: e.text,
      kind: e.text.includes('<') ? ('typed' as const) : ('exact' as const),
      ...(e.why === undefined ? {} : { why: e.why }),
      ...(e.times === undefined ? {} : { times: e.times }),
      ...(e.for === undefined ? {} : { for: e.for }),
      hintText: e.times !== undefined ? `${e.times} ${e.times === 1 ? 'call' : 'calls'}` : (e.for ?? 'no hint'),
      ...(flag === undefined ? {} : { flag }),
      ...(e.stdin === undefined ? {} : { stdin: e.stdin }),
      status,
      ...(note === undefined ? {} : { note }),
      pickable,
      selected: pickable && status === 'new',
    };
  });
}

/** The rows of the open sets of a machine, as `GET /requests` and `POST /requests/remote` carry them. `elapsed`: seconds since the start of the scenario. */
export function setRowsOf(seeds: readonly SetSeed[], machine: { uuid: string; name: string }, elapsed: number, state: SetsState) {
  return seeds
    .filter((s) => !decided(s, machine.uuid, state) && s.ttlSeconds - elapsed > 0)
    .map((s) => {
      const defined = new Set((s.aliases ?? []).map((a) => a.name));
      const entries = rowEntries(s, machine.uuid, state).map((e) => {
        const proposed = [...new Set([...e.text.matchAll(/<@([a-z][a-z0-9_-]*)>/g)].map((m) => m[1] as string))].filter((n) => defined.has(n));
        return { ...e, ...(proposed.length === 0 ? {} : { proposed }) } as typeof e & { proposed?: string[] };
      });
      const look = entries.filter((e) => e.pickable && e.status !== 'new');
      return {
        id: s.id,
        name: s.name,
        ...(s.tool === undefined ? {} : { tool: s.tool }),
        peer: s.peerUuid,
        peerText: s.peerName,
        digest: `${s.id.replace(/-/g, '')}c0ffee42`.slice(0, 12),
        ...(s.why === undefined ? {} : { why: s.why }),
        secondsLeft: Math.max(0, s.ttlSeconds - elapsed),
        askedSecondsAgo: (s.askedSecondsAgo ?? 300) + elapsed,
        machine,
        entries,
        ...(s.aliases === undefined ? {} : { proposedAliases: s.aliases.map((a) => ({ name: a.name, text: a.text, usedBy: entries.filter((e) => e.proposed?.includes(a.name) === true).map((e) => e.index), pickable: true })) }),
        lookNote:
          look.length === 0
            ? ''
            : `Not ticked, they need a look: ${look.map((e) => `entry ${e.index} (${LABEL[e.status] ?? e.status})`).join(', ')}. Tick one to sign it too; an entry that is neither ticked nor already allowed is marked declined for the caller.`,
        ...(s.statusNote === undefined ? {} : { statusNote: s.statusNote }),
      };
    });
}

/** The policy entries of a signed policy (`command` or `template`), as keys of `SetsState.allowed`. */
export function allowedKeys(machineUuid: string, defaults: ReadonlyArray<{ shell?: unknown; command?: unknown; template?: unknown }>): string[] {
  return defaults.flatMap((e) => (typeof e.shell === 'string' && (typeof e.command === 'string' || typeof e.template === 'string') ? [key(machineUuid, e.shell, (e.command ?? e.template) as string)] : []));
}

export type ResolveStep = { state: SetsState; answer: { status: number; body: unknown | ErrorBody } };

const fail = (status: number, kind: string, message: string): { status: number; body: ErrorBody } => ({ status, body: { status, kind, error: message, message } });

/** `POST /allow-sets/resolve`: mark entries declined, or deny the set. `seeds`: every set of every machine of the scenario. */
export function resolveSetStep(state: SetsState, seeds: readonly SetSeed[], body: unknown): ResolveStep {
  const b = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as { id?: unknown; declined?: unknown; deny?: unknown }) : {};
  if (typeof b.id !== 'string' || !Array.isArray(b.declined) === (b.deny !== true)) {
    return { state, answer: fail(400, 'bad_request', 'expected {"id": "<set id>", "declined": [<entry numbers>]} or {"id": "<set id>", "deny": true}') };
  }
  const seed = seeds.find((s) => s.id.startsWith(b.id as string));
  if (seed === undefined) {
    return { state, answer: fail(404, 'unknown-set', `this machine holds no set with the id "${b.id}": it was withdrawn, it expired and aged out, or the id is wrong (\`machine requests <machine>\` lists the sets that wait)`) };
  }
  if (state.resolveRefusal !== undefined) {
    return { state, answer: fail(409, 'set-closed', state.resolveRefusal) };
  }
  if (state.closed[seed.id] !== undefined) {
    return { state, answer: fail(409, 'set-closed', `the set "${seed.name}" already ended: ${state.closed[seed.id]}. Nothing to resolve`) };
  }
  if (b.deny === true) {
    return { state: { ...state, closed: { ...state.closed, [seed.id]: 'denied' } }, answer: { status: 200, body: { ok: true, id: seed.id, name: seed.name, state: 'denied', declined: state.declined[seed.id] ?? [] } } };
  }
  const union = [...new Set([...(state.declined[seed.id] ?? []), ...(b.declined as number[])])].sort((x, y) => x - y);
  return { state: { ...state, declined: { ...state.declined, [seed.id]: union } }, answer: { status: 200, body: { ok: true, id: seed.id, name: seed.name, state: 'partial', declined: union } } };
}
