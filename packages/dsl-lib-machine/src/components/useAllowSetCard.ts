import { useEffect, useRef, useState } from 'react';
import { auditNoteOf, reportAdminFailure, type AuditNote } from '../lib/adminFailure.js';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import { loadContext, readAdminKeyHint, type AllowApi, type AllowContext, type AllowResult } from '../lib/allowFlow.js';
import { initialProgress, reduceProgress, type ProgressRecord } from '../lib/allowProgress.js';
import { aliasTicks, aliasesOfSelection, entryLimits, prepareSetAllow, selectionOf, signAndSubmitSet, type AllowSet, type PreparedSet, type SetLifetime } from '../lib/allowSetFlow.js';
import { ONCE_CHOICE, setLifetimeSentence } from '../lib/allowSetText.js';
import { lifetimeInput, type LifetimeChoice } from '../lib/lifetimeChoice.js';
import { cardFlags, lifetimeMemory } from '../lib/quickAllow.js';
import { extensionReadyIn } from '../lib/signer/extensionReady.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { useAdminKey } from './useAdminKey.js';
import { useSetMark } from './useSetMark.js';

export type SetCardPhase =
  | { kind: 'idle' }
  /** Safer mode, key unlocked, a flagged lifetime: a second click. */
  | { kind: 'confirm' }
  | { kind: 'loading' }
  | { kind: 'ready'; context: AllowContext; prepared: PreparedSet; hint: string | undefined }
  | { kind: 'signing' }
  | { kind: 'progress' }
  | { kind: 'failed'; message: string; auditNote?: AuditNote }
  | { kind: 'denying' };

export interface AllowSetCardFlowOptions {
  set: AllowSet;
  machineRef: string;
  saferMode: boolean;
  api: AllowApi;
  onActive: (set: AllowSet | null) => void;
}

/** The state and the actions of the card of one set: the ticks, the lifetime, the checks before anything is read, the preparation of the policy, the signature and the progress after it. */
export function useAllowSetCard({ set, machineRef, saferMode, api, onActive }: AllowSetCardFlowOptions) {
  const { unlocked } = useAdminKey();
  const [ticked, setTicked] = useState<ReadonlySet<number>>(() => new Set(set.entries.filter((e) => e.selected).map((e) => e.index)));
  // The aliases the owner ticked itself (alone, or before the entry that uses it): the ones a ticked entry uses are ticked and locked on top of these (`aliasTicks`).
  const [tickedAliases, setTickedAliases] = useState<ReadonlySet<string>>(() => new Set());
  // The lifetime comes from the hints of the caller when every entry that starts ticked has one (the owner reads them on the card); else the owner chooses one for all.
  const [mode, setMode] = useState<'hints' | 'chosen'>(() => (set.entries.filter((e) => e.selected).every((e) => e.times !== undefined || e.for !== undefined) ? 'hints' : 'chosen'));
  const [choice, setChoice] = useState<LifetimeChoice>(() => lifetimeMemory.get() ?? ONCE_CHOICE);
  const [phase, setPhase] = useState<SetCardPhase>({ kind: 'idle' });
  const [problem, setProblem] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorNote, setErrorNote] = useState<AuditNote | null>(null);
  const [busy, setBusy] = useState(false);
  const [record, setRecord] = useState<ProgressRecord | null>(null);
  const [outcomeResult, setOutcomeResult] = useState<AllowResult | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const mounted = useRef(true);
  const marker = useSetMark(api, machineRef);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // One tick a second: the countdown, and the elapsed time of a progress that is not finished.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const selection = selectionOf(set.entries, ticked);
  const { picked } = selection;
  const aliasSel = aliasTicks(set, ticked, tickedAliases);
  const signedAliases = aliasesOfSelection(set, picked, tickedAliases);
  // Definitions signed ALONE decide nothing about the entries: none is marked declined, the set keeps waiting and the entries are allowed next, AFTER the alias (an entry never comes before its alias).
  const toDecline = picked.length === 0 && signedAliases.length > 0 ? [] : selection.toDecline;
  const lifetime: SetLifetime = mode === 'hints' ? { mode: 'hints' } : { mode: 'chosen', flags: (() => { const r = lifetimeInput(choice); return r.ok ? r.flags : {}; })() };
  // What is flagged: the hints the caller asked for (permanent, 50 calls or more, more than 7 days) when they are the lifetime, or the lifetime the owner chose.
  const flags = mode === 'hints' ? picked.filter((e) => e.flag !== undefined).map((e) => `entry ${e.index}, asked by the caller: ${e.flag as string}`) : cardFlags(choice, undefined);
  const frozen = phase.kind !== 'idle' && phase.kind !== 'confirm';

  const tickAlias = (name: string, on: boolean) =>
    setTickedAliases((prev) => {
      const next = new Set(prev);
      if (on) next.add(name);
      else next.delete(name);
      return next;
    });

  const tick = (index: number, on: boolean) =>
    setTicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(index);
      else next.delete(index);
      return next;
    });

  // What can be said before anything is read: a lifetime that is not valid, an entry without a hint when the hints are the lifetime, nothing ticked.
  const problemOf = (): string | undefined => {
    if (picked.length === 0 && signedAliases.length === 0) return 'Tick at least one entry or alias to allow it, or Deny the set. Nothing was signed.';
    if (mode === 'chosen') {
      const r = lifetimeInput(choice);
      return r.ok ? undefined : r.message;
    }
    const nowSeconds = Math.floor(Date.now() / 1000);
    for (const e of picked) {
      const limits = entryLimits(e, { mode: 'hints' }, nowSeconds);
      if (!limits.ok) return limits.message;
    }
    return undefined;
  };

  const lifetimeSentence = (p: PreparedSet): string => setLifetimeSentence(p, choice, Math.floor(Date.now() / 1000));

  const sign = (context: AllowContext, prepared: PreparedSet, take: () => string | null) => {
    // The passphrase is a local variable of this call: read and cleared from the field at once, never stored, never passed anywhere but the signature.
    let passphrase = take();
    setError(null);
    setBusy(true);
    setPhase((p) => (p.kind === 'ready' ? p : { kind: 'signing' }));
    let signed = false;
    const nowSeconds = Math.floor(Date.now() / 1000);
    const startedAt = Date.now();
    const target = set.machine;
    signAndSubmitSet(api, context, { setId: set.id, machineRef, picked, toDecline, lifetime, aliases: signedAliases }, passphrase, nowSeconds, () => {
      signed = true;
      const what = `${picked.length} ${picked.length === 1 ? 'entry' : 'entries'} of "${set.name}"`;
      setRecord(reduceProgress(initialProgress({ machineName: target.name, held: false, now: startedAt }), { type: 'signed', summary: { short: what, full: `${what} on ${target.name}: ${lifetimeSentence(prepared)}` } }, Date.now()));
      setPhase({ kind: 'progress' });
      onActive(set);
    }).then(
      (out) => {
        passphrase = '';
        setOutcomeResult(out.result);
        marker.setMark(out.mark);
        marker.remember(set.id, toDecline);
        setRecord((r) => (r === null ? r : reduceProgress(r, { type: 'result', result: out.result }, Date.now())));
        setBusy(false);
      },
      (e: unknown) => {
        passphrase = '';
        const message = (e as Error).message;
        if (signed) {
          const failedNote = auditNoteOf(e);
          setRecord((r) => (r === null ? r : reduceProgress(r, { type: 'failed', message, ...(failedNote !== undefined ? { auditNote: failedNote } : {}) }, Date.now())));
          setBusy(false);
          return;
        }
        if (mounted.current) {
          setError(message);
          setErrorNote(auditNoteOf(e) ?? null);
          setBusy(false);
          // Back to the form (with the passphrase field when the key is locked now) to try again.
          setPhase({ kind: 'ready', context, prepared, hint: undefined });
        }
      },
    );
  };

  const open = async () => {
    setPhase({ kind: 'loading' });
    setError(null);
    const target = set.machine;
    let context: AllowContext | undefined;
    try {
      context = await loadContext(api, target.uuid);
      const prepared = await prepareSetAllow(context, picked, lifetime, Math.floor(Date.now() / 1000), signedAliases);
      if (!mounted.current) return;
      // The key held in this page signs at once; locked, the passphrase form shows (its hint is stored in clear: on screen before the passphrase is typed).
      if (adminKeyHolder.current() !== null) {
        sign(context, prepared, () => null);
        return;
      }
      // The extension answers and is paired: its own window is the confirmation (and asks the passphrase when its key is locked), so no second form here.
      if (extensionReadyIn(signerRoute.snapshot())) {
        sign(context, prepared, () => null);
        return;
      }
      const hint = await readAdminKeyHint(api);
      if (mounted.current) setPhase({ kind: 'ready', context, prepared, hint });
    } catch (e) {
      // The refusal happens here, before any daemon route: ONE audit line (decision 125), and the card says so.
      const note = await reportAdminFailure(api, { action: 'allow', target: { uuid: target.uuid, name: target.name } }, e, 'derive');
      if (mounted.current) setPhase({ kind: 'failed', message: (e as Error).message, ...(note !== undefined ? { auditNote: note } : {}) });
    }
  };

  const go = (confirmed: boolean) => {
    const found = problemOf();
    if (found !== undefined) {
      setProblem(found);
      return;
    }
    setProblem(null);
    if (mode === 'chosen') lifetimeMemory.remember(choice);
    // Safer mode only (off by default): a flagged hint, or a flagged lifetime the owner chose, is not signed by one click of an unlocked key.
    if (saferMode && unlocked && !confirmed && flags.length > 0) {
      setPhase({ kind: 'confirm' });
      return;
    }
    void open();
  };

  return { ticked, tick, tickedAliases, tickAlias, aliasSel, signedAliases, mode, setMode, choice, setChoice, phase, setPhase, problem, error, errorNote, busy, record, setRecord, outcomeResult, now, marker, picked, toDecline, flags, frozen, lifetimeSentence, sign, go };
}
