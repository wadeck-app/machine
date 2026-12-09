import React, { useEffect, useRef, useState } from 'react';
import { Badge, ButtonAction, Card, CompactSelect, HorizontalStack, Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { auditNoteOf, reportAdminFailure, type AuditNote } from '../lib/adminFailure.js';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import { loadContext, noticeRecipientsText, prunedMore, prunedText, readAdminKeyHint, type AllowApi, type AllowContext } from '../lib/allowFlow.js';
import { entryLimits, prepareSetAllow, resolveSet, selectionOf, signAndSubmitSet, type AllowSet, type MarkOutcome, type PreparedSet, type SetLifetime } from '../lib/allowSetFlow.js';
import { initialProgress, reduceProgress, type ProgressRecord } from '../lib/allowProgress.js';
import { lifetimeInput, lifetimeWords, type LifetimeChoice } from '../lib/lifetimeChoice.js';
import { cardFlags, lifetimeMemory } from '../lib/quickAllow.js';
import { AllowSetEntries } from './AllowSetEntries.js';
import { AuditNoteLine } from './AuditNoteLine.js';
import { CompactLifetime } from './CompactLifetime.js';
import { CustomLifetimeFields } from './CustomLifetimeFields.js';
import { DenyForm } from './DenyForm.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { TextRun } from './forks/TextRun.js';
import { InlineAllowForm } from './InlineAllowForm.js';
import { MachineName } from './MachineName.js';
import { RequestProgressCard } from './RequestProgressCard.js';
import { useAdminKey } from './useAdminKey.js';

// The card of ONE set of commands that a caller asked for in one request (allow-set-request.md, slice 3). The owner reads every entry exactly as it would be signed, ticks the ones it
// accepts, chooses the lifetime, and ONE Allow signs ONE policy for the ticked entries in this page (the same unlock as every Allow: the admin key held in the page, or the
// passphrase). A set grants nothing until that policy is signed (hard rule 4). Deny refuses the whole set: no signature, no passphrase, only the PIN. Every text of the set (name,
// entries, reasons) is the caller's: it is shown as text nodes only.

/** Under this many seconds the countdown turns red. */
const URGENT_SECONDS = 60;
const ONCE: LifetimeChoice = { kind: 'once', customKind: 'duration', customText: '' };
const MODE_OPTIONS = [
  { value: 'hints', label: "Caller's hints" },
  { value: 'chosen', label: 'Same for all' },
];

type Phase =
  | { kind: 'idle' }
  /** Safer mode, key unlocked, a flagged lifetime: a second click. */
  | { kind: 'confirm' }
  | { kind: 'loading' }
  | { kind: 'ready'; context: AllowContext; prepared: PreparedSet; hint: string | undefined }
  | { kind: 'signing' }
  | { kind: 'progress' }
  | { kind: 'failed'; message: string; auditNote?: AuditNote }
  | { kind: 'denying' };

export interface AllowSetCardProps {
  set: AllowSet;
  /** `self`, or the uuid of the machine that holds the set (what the resolve names). */
  machineRef: string;
  /** Whether Allow is offered for the machine that holds the set (the admin machine, policy mode admin). */
  canAllow: boolean;
  /** Why Allow is not offered and what to run instead; shown when `canAllow` is false. */
  allowNote?: string;
  /** Epoch milliseconds at which `secondsLeft` was read: the countdown runs from it. */
  fetchedAtMs: number;
  saferMode?: boolean;
  /** `card` (default): the card of the list of sets. `panel`: the inside of a row of the unified table (the row already says the name, who asked whom and the time left): no frame, no header. */
  variant?: 'card' | 'panel';
  api: AllowApi;
  /** The card has something to keep on screen (a progress): the list keeps it even when its set left the list of the page. */
  onActive: (set: AllowSet | null) => void;
  /** The card is done and was dismissed, or the set was denied: the list hides it. `line` is the one sentence of a Deny. */
  onAnswered: (id: string, line?: string) => void;
}

const leftText = (seconds: number): string => (seconds <= 0 ? 'expired' : seconds >= 3600 ? `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min left` : seconds >= 60 ? `${Math.floor(seconds / 60)} min ${seconds % 60} s left` : `${seconds} s left`);

export function AllowSetCard({ set, machineRef, canAllow, allowNote, fetchedAtMs, saferMode = false, variant = 'card', api, onActive, onAnswered }: AllowSetCardProps) {
  const { unlocked } = useAdminKey();
  const [ticked, setTicked] = useState<ReadonlySet<number>>(() => new Set(set.entries.filter((e) => e.selected).map((e) => e.index)));
  // The lifetime comes from the hints of the caller when every entry that starts ticked has one (the owner reads them on the card); else the owner chooses one for all.
  const [mode, setMode] = useState<'hints' | 'chosen'>(() => (set.entries.filter((e) => e.selected).every((e) => e.times !== undefined || e.for !== undefined) ? 'hints' : 'chosen'));
  const [choice, setChoice] = useState<LifetimeChoice>(() => lifetimeMemory.get() ?? ONCE);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [problem, setProblem] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorNote, setErrorNote] = useState<AuditNote | null>(null);
  const [busy, setBusy] = useState(false);
  const [record, setRecord] = useState<ProgressRecord | null>(null);
  const [mark, setMark] = useState<MarkOutcome>({ status: 'none' });
  const [outcomeResult, setOutcomeResult] = useState<Parameters<typeof prunedText>[0] | null>(null);
  const [marking, setMarking] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const mounted = useRef(true);
  const sentRef = useRef<{ id: string; declined: number[] } | null>(null);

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

  const left = Math.max(0, set.secondsLeft - Math.floor((now - fetchedAtMs) / 1000));
  const { picked, toDecline } = selectionOf(set.entries, ticked);
  const lifetime: SetLifetime = mode === 'hints' ? { mode: 'hints' } : { mode: 'chosen', flags: (() => { const r = lifetimeInput(choice); return r.ok ? r.flags : {}; })() };
  // What is flagged: the hints the caller asked for (permanent, 50 calls or more, more than 7 days) when they are the lifetime, or the lifetime the owner chose.
  const flags = mode === 'hints' ? picked.filter((e) => e.flag !== undefined).map((e) => `entry ${e.index}, asked by the caller: ${e.flag as string}`) : cardFlags(choice, undefined);
  const frozen = phase.kind !== 'idle' && phase.kind !== 'confirm';

  const tick = (index: number, on: boolean) =>
    setTicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(index);
      else next.delete(index);
      return next;
    });

  // What can be said before anything is read: a lifetime that is not valid, an entry without a hint when the hints are the lifetime, nothing ticked.
  const problemOf = (): string | undefined => {
    if (picked.length === 0) return 'Tick at least one entry to allow it, or Deny the set. Nothing was signed.';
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

  const open = async () => {
    setPhase({ kind: 'loading' });
    setError(null);
    const target = set.machine;
    let context: AllowContext | undefined;
    try {
      context = await loadContext(api, target.uuid);
      const prepared = await prepareSetAllow(context, picked, lifetime, Math.floor(Date.now() / 1000));
      if (!mounted.current) return;
      // The key held in this page signs at once; locked, the passphrase form shows (its hint is stored in clear: on screen before the passphrase is typed).
      if (adminKeyHolder.current() !== null) {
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

  const lifetimeSentence = (p: PreparedSet): string => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const parts: string[] = [];
    if (p.fromHint > 0) parts.push(`the lifetime the caller asked for, for ${p.fromHint} ${p.fromHint === 1 ? 'entry' : 'entries'} (asked by the caller, not decided by you; each entry shows it)`);
    if (p.chosen > 0) {
      const r = lifetimeInput(choice);
      parts.push(`${r.ok ? lifetimeWords(r.limits(nowSeconds), nowSeconds) : 'the lifetime you entered'}, chosen by you, for ${p.chosen} ${p.chosen === 1 ? 'entry' : 'entries'}`);
    }
    return parts.join('; ');
  };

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
    signAndSubmitSet(api, context, { setId: set.id, machineRef, picked, toDecline, lifetime }, passphrase, nowSeconds, () => {
      signed = true;
      const what = `${picked.length} ${picked.length === 1 ? 'entry' : 'entries'} of "${set.name}"`;
      setRecord(reduceProgress(initialProgress({ machineName: target.name, held: false, now: startedAt }), { type: 'signed', summary: { short: what, full: `${what} on ${target.name}: ${lifetimeSentence(prepared)}` } }, Date.now()));
      setPhase({ kind: 'progress' });
      onActive(set);
    }).then(
      (out) => {
        passphrase = '';
        setOutcomeResult(out.result);
        setMark(out.mark);
        sentRef.current = { id: set.id, declined: toDecline };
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

  const markAgain = async () => {
    const sent = sentRef.current;
    if (sent === null) return;
    setMarking(true);
    try {
      await resolveSet(api, { id: sent.id, machineRef, declined: sent.declined });
      setMark({ status: 'marked', declined: sent.declined });
    } catch (e) {
      setMark({ status: 'failed', declined: sent.declined, message: `The entries you did not tick (${sent.declined.join(', ')}) are still not marked declined: ${(e as Error).message}` });
    } finally {
      setMarking(false);
    }
  };

  // After the signature the card is the progress of this set (the same card as a held request).
  if (record !== null) {
    const warning = outcomeResult === null ? '' : noticeRecipientsText(outcomeResult).replace(/^ \[warn\] /, '');
    const info = outcomeResult === null ? '' : prunedText(outcomeResult);
    const infoMore = outcomeResult === null ? undefined : prunedMore(outcomeResult);
    return (
      <>
        <RequestProgressCard
          row={{ id: set.id, command: `Allow ${picked.length} of ${set.entries.length} entries of "${set.name}"` }}
          label={`Set ${set.name}`}
          record={record}
          now={now}
          canRetry
          api={api}
          onDelivered={() => setRecord((r) => (r === null ? r : reduceProgress(r, { type: 'redelivered' }, Date.now())))}
          {...(warning !== '' ? { warning } : {})}
          {...(info !== '' ? { info } : {})}
          {...(infoMore !== undefined ? { infoMore } : {})}
          onRetry={() => {
            // Back to the entries (the ticks are kept): the policy was not installed.
            setRecord(null);
            setPhase({ kind: 'idle' });
            onActive(null);
          }}
          onDismiss={() => {
            onActive(null);
            onAnswered(set.id);
          }}
        />
        {mark.status === 'failed' && (
          <HorizontalStack as="li" wrap align="items-center" gap="gap-2" ariaLabel={`Mark of set ${set.name}`}>
            <Notice variant="warning" label={mark.message} />
            <ButtonAction label="Mark again" variant="secondary" size="sm" disabled={marking} onClick={() => void markAgain()} />
          </HorizontalStack>
        )}
        {mark.status === 'marked' && (
          <VerticalStack gap="gap-0" as="li" ariaLabel={`Mark of set ${set.name}`}>
            <Notice variant="info" label={`Entries ${mark.declined.join(', ')} were not ticked: ${set.peerText} reads them declined.`} />
          </VerticalStack>
        )}
      </>
    );
  }

  const urgent = left <= URGENT_SECONDS;
  const other = machineRef === 'self' ? undefined : set.machine.name;
  const target = set.machine;
  const nextCommand = `machine admin allow-set ${target.name} ${set.id.slice(0, 8)} --entries ${set.entries.filter((e) => e.selected).map((e) => e.index).join(',') || '<numbers>'}`;

  const panel = variant === 'panel';
  const body = (
        <VerticalStack gap="gap-1.5">
          {panel ? (
            <Text mono size="xs" tone="muted" text={`digest ${set.digest}`} />
          ) : (
          <LabelledStack direction="row" wrap align="baseline" justify="between" gapX="2" testId="set-header">
            <LabelledStack direction="row" wrap align="baseline" gapX="2">
              <Text size="base" weight="semibold" wrap="words" text={set.name} />
              {set.tool !== undefined && <Text size="sm" tone="muted" text={set.tool} />}
              <Text size="sm" tone="muted" text="from ">
                <MachineName name={set.peerText} />
                {other !== undefined && (
                  <>
                    <Text size="sm" tone="muted" text=" to " />
                    <MachineName name={other} />
                  </>
                )}
              </Text>
              <Text mono size="xs" tone="muted" text={`digest ${set.digest}`} />
            </LabelledStack>
            <Badge label={leftText(left)} variant={urgent ? 'danger' : 'warning'} tone="subtle" />
          </LabelledStack>
          )}
          <Text size="xs" tone="muted" text={`${set.entries.length} ${set.entries.length === 1 ? 'command' : 'commands'} asked for in one request${set.why !== undefined ? `; reason given: ${set.why}` : ''}. Nothing is allowed until you sign: the ticked entries are signed in one policy.`} />
          {set.statusNote !== undefined && <Notice variant="warning" label={set.statusNote} />}
          {set.lookNote !== '' && canAllow && <Notice variant="info" label={set.lookNote} />}
          <AllowSetEntries entries={set.entries} ticked={ticked} canAllow={canAllow && left > 0} frozen={frozen} onToggle={tick} />
          {!canAllow && (
            <VerticalStack gap="gap-1">
              {allowNote !== undefined && allowNote !== '' && <Notice variant="default" label={allowNote} />}
              <TextRun wrap="all">
                <Text mono size="xs" text={nextCommand} />
              </TextRun>
            </VerticalStack>
          )}
          {left > 0 && phase.kind !== 'denying' && phase.kind !== 'ready' && phase.kind !== 'signing' && (
            <VerticalStack gap="gap-1.5">
              {canAllow && toDecline.length > 0 && picked.length > 0 && (
                <Text size="xs" tone="muted" text={`Not ticked: ${toDecline.length === 1 ? 'entry' : 'entries'} ${toDecline.join(', ')} will be marked declined once the policy is delivered (${set.peerText} reads ${toDecline.length === 1 ? 'it' : 'them'} declined).`} />
              )}
              <HorizontalStack wrap align="items-center" gap="gap-2" role="group" ariaLabel={`Answer set ${set.name}`}>
                {phase.kind === 'confirm' ? (
                  <>
                    <ButtonAction label="Confirm allow" variant="primary" size="sm" onClick={() => go(true)} />
                    <ButtonAction label="Cancel" variant="secondary" size="sm" onClick={() => setPhase({ kind: 'idle' })} />
                  </>
                ) : (
                  <>
                    {canAllow && (
                      <>
                    <CompactSelect size="sm" ariaLabel="Lifetime of the entries" tooltip="Where the lifetime of each entry comes from" value={mode} options={MODE_OPTIONS} disabled={frozen} onChange={(v) => setMode(v as 'hints' | 'chosen')} />
                    {mode === 'chosen' && <CompactLifetime choice={choice} onChange={setChoice} disabled={frozen} />}
                    <ButtonAction label={picked.length === 0 ? 'Allow' : `Allow ${picked.length} ${picked.length === 1 ? 'entry' : 'entries'}`} variant="primary" size="sm" disabled={frozen || picked.length === 0} onClick={() => go(false)} />
                      </>
                    )}
                    <ButtonAction label="Deny set" variant="danger-outline" size="sm" disabled={frozen} onClick={() => setPhase({ kind: 'denying' })} />
                  </>
                )}
              </HorizontalStack>
              {canAllow && mode === 'chosen' && <CustomLifetimeFields choice={choice} onChange={setChoice} disabled={frozen} problem={null} />}
              {phase.kind === 'confirm' && (
                <LabelledStack direction="block" testId="flagged-line">
                  <Text size="xs" tone="muted" text={`Flagged: ${flags.join('; ')}. A flagged lifetime needs a second click: Confirm allow signs it, Cancel signs nothing.`} />
                </LabelledStack>
              )}
              {problem !== null && <Notice variant="danger" label={problem} />}
            </VerticalStack>
          )}
          {left <= 0 && <Notice variant="default" label="This set expired on the machine that holds it: nothing was granted. The caller sends its manifest again if it still needs it." />}
          {phase.kind === 'loading' && <Notice variant="default" label="Checking the current policy..." />}
          {phase.kind === 'signing' && <Notice variant="default" label="Signing..." />}
          {phase.kind === 'failed' && (
            <VerticalStack gap="gap-1">
              <HorizontalStack wrap gap="gap-2" align="items-center">
                <Notice variant="danger" label={phase.message} />
                <ButtonAction label="Close" variant="secondary" size="sm" onClick={() => setPhase({ kind: 'idle' })} />
              </HorizontalStack>
              <AuditNoteLine note={phase.auditNote} />
            </VerticalStack>
          )}
          {phase.kind === 'ready' && (
            <VerticalStack gap="gap-1.5">
              <VerticalStack gap="gap-0.5" data-testid="set-summary">
                <Text size="sm" text={`Policy for "${phase.context.target.name}": version ${phase.prepared.fromVersion} to ${phase.prepared.toVersion}. Adds ${phase.prepared.added.length}${phase.prepared.renewed > 0 ? `, renews ${phase.prepared.renewed}` : ''}${phase.prepared.skipped > 0 ? `, already allowed ${phase.prepared.skipped} (skipped)` : ''}${toDecline.length > 0 ? `, declines ${toDecline.length}` : ''}.`} />
                <Text size="sm" tone="muted" text={`Lifetime: ${lifetimeSentence(phase.prepared)}.`} />
                <Text size="sm" tone="muted" text={`${phase.prepared.defaultCount} ${phase.prepared.defaultCount === 1 ? 'entry' : 'entries'} allowed to every trusted peer after this change; ${phase.prepared.sizeLine}.`} />
              </VerticalStack>
              {phase.prepared.sizeWarning !== undefined && <Notice variant="warning" label={phase.prepared.sizeWarning} />}
              {phase.prepared.peersWithOwnList.length > 0 && (
                <Notice variant="warning" label={`${phase.prepared.peersWithOwnList.length} ${phase.prepared.peersWithOwnList.length === 1 ? 'peer has' : 'peers have'} their own list and ${phase.prepared.peersWithOwnList.length === 1 ? 'is' : 'are'} NOT affected by this change: the entries go to the default list.`} />
              )}
              <InlineAllowForm
                label={`Allow ${picked.length} entries of ${set.name}`}
                hint={phase.hint}
                busy={busy}
                error={error}
                errorNote={error === null ? null : errorNote}
                fixedChoice={ONCE}
                extensionIdentity={{ adminKeyId: phase.context.adminKeyId, adminPublicKey: phase.context.adminPublicKey }}
                onCancel={() => setPhase({ kind: 'idle' })}
                onSubmit={(_lifetime, take) => sign(phase.context, phase.prepared, take)}
              />
            </VerticalStack>
          )}
          {phase.kind === 'denying' && (
            <DenyForm
              id={set.id}
              api={api}
              who={`the caller of "${set.name}"`}
              send={(reason) => resolveSet(api, { id: set.id, machineRef, deny: true, ...(reason !== undefined ? { reason } : {}) }, { pinAsked: true })}
              onCancel={() => setPhase({ kind: 'idle' })}
              onDenied={(reason) => onAnswered(set.id, `Denied the set "${set.name}"${other !== undefined ? ` on ${other}` : ''}: nothing was allowed. The caller reads it denied: ${reason ?? 'denied by the owner, no reason given'}`)}
            />
          )}
        </VerticalStack>
  );
  return (
    <LabelledStack as="li" direction="block" label={`Set of commands ${set.name}`} testId="set-card">
      {panel ? body : <Card padding="sm">{body}</Card>}
    </LabelledStack>
  );
}
