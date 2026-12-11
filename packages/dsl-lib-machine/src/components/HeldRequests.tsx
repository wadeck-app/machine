import React, { useId } from 'react';
import { Notice, VerticalStack } from '@wadeck-app/dsl-ui';
import { BlockTitle } from './forks/BlockTitle.js';
import type { InputDeclaration, WaitingRenewal } from '@wadeck-app/machine-core';
import type { CallerAsk } from '../lib/callerAsk.js';
import { entryTextOf } from '../lib/genericAllow.js';
import { readOnlyDefaultKind } from '../lib/quickAllow.js';
import type { AllowStyle } from '../lib/allowStyle.js';
import { AllowDialog } from './AllowDialog.js';
import { BatchAllowBar } from './BatchAllowBar.js';
import { HeldCard } from './HeldCard.js';
import { RequestProgressCard } from './RequestProgressCard.js';
import { useHeldRequests } from './useHeldRequests.js';

export interface HeldRequestRow {
  /** What the Deny button posts: the id of the held request. */
  id: string;
  peerText: string;
  peer: string;
  shell: string;
  command: string;
  /** Seconds until the hold ends, by the clock of the daemon, at the time the page was fetched. */
  secondsLeft: number;
  askedText: string;
  /** Seconds between the ask and the moment the page got the row (when the backend knows it): the page makes "asked X ago" tick from it, like the countdown. Absent: `askedText` is shown as is. */
  askedSecondsAgo?: number;
  /** What the Allow dialog shows next to the peer. */
  countText: string;
  /** The `machine admin allow ...` command that does the same from a terminal. */
  nextCommand: string;
  nextWhere: string;
  /** Held on ANOTHER machine (the admin machine listed it): the machine Allow signs for. Absent: this machine (`allow.machine`). */
  machine?: { uuid: string; name: string };
  /** The machine that holds the request when it is THIS one (shown as "to <machine>"; `machine` is set only for another machine, it also routes Allow and Deny). */
  targetName?: string;
  /** Whether Allow is offered for the machine of this row. Default: `allow.available`. */
  canAllow?: boolean;
  /** Epoch milliseconds at which `secondsLeft` was read: the countdown runs from it. Default: when the list arrived. */
  fetchedAtMs?: number;
  /** Present: this row is a NOTICE another machine reported (not verified live); the text says by whom and when. Shown muted, the row has no "asked" text. */
  note?: string;
  /** The one-line form of `note` for a table cell. */
  noteShort?: string;
  /** A notice row only: epoch seconds at which the other machine reported it (the unified table sorts on it; the ask time itself is not known). */
  reportedAt?: number;
  /** The notice carries only the first part of the command. */
  commandTruncated?: boolean;
  /** The request waits for the renewal of an exhausted or expired entry (hold-for-approval.md, "Renewal"): the Allow replaces that entry. */
  renewal?: WaitingRenewal;
  /** What the CALLER asked the owner for (`machine run --times/--for/--why`, decision 96): its wish, untrusted text, only pre-fills the Allow. */
  ask?: CallerAsk;
  /** The rule the CALLER declared for the stdin of the held request (stdin-input.md): the Allow writes it into the entry, otherwise the held run ends `input-not-allowed`. */
  inputDecl?: InputDeclaration;
}

export interface HeldRequestsProps {
  /** The held requests of the Requests page (`$sources.requests.waiting`), soonest deadline first. */
  rows?: HeldRequestRow[];
  /** Whether Allow is offered here and for which machine (`$sources.requests.allow`): the admin machine, in policy mode admin. */
  allow?: { available: boolean; machine: { uuid: string; name: string }; note: string };
  /**
   * Whether each other machine is reachable directly now, by uuid (fields `reachableState` and `reachable` of `$sources.machines.machines`): a badge on the cards
   * of the requests it holds. Allow reaches a machine at once when it is, else through the relay inbox (decision 86). This machine shows no badge.
   */
  reachability?: Record<string, { state: string; text: string }>;
  /**
   * Re-runs the page's sources, so the list is the daemon's own after an allow or a deny. Defaults to the page's `$refresh`.
   * @ctxDefault $refresh
   */
  onRefresh?: (source?: string) => Promise<void>;
  /**
   * How Allow asks: in a confirmation `dialog` (default), or `inline` in the card, with a checkbox per card and a sticky bar that signs the selected requests
   * with one passphrase (one policy per machine). The Requests page passes the person's choice (AllowStyleSwitch).
   */
  allowStyle?: AllowStyle;
  /** Safer mode (default off): with the admin key unlocked, a flagged lifetime (permanent, 50 calls or more, over 7 days) needs a second click. The Requests page passes the person's choice. */
  saferMode?: boolean;
  /** Said when nothing waits and no answered card is left (the page decides: it also knows the allow sets). Absent: nothing is rendered. */
  emptyLabel?: string;
}

/**
 * The held requests of the Requests page: a caller ran `machine run <peer> --wait ... -- <command>` and waits for the owner to answer. Each shows the
 * exact command in large type, a live countdown (counted down here from the seconds left of the fetch), and two buttons. Allow is the same flow as the
 * table below (confirmation dialog, admin passphrase, signature in the page); the dialog closes as soon as the signing is submitted and the progress lives
 * on the card (one line and a thin stepper, RequestProgressCard). Deny is a restricting action: an optional reason, no signature, no passphrase (the app-core PIN only).
 *
 * @registryCategory composite
 * @registryTags requests allow deny hold policy admin
 */
export function HeldRequests({ rows, allow, reachability, onRefresh, allowStyle = 'dialog', saferMode = false, emptyLabel }: HeldRequestsProps) {
  const inline = allowStyle === 'inline';
  const panelBase = useId();
  const held = useHeldRequests({ rows, allow, onRefresh, inline });
  const { api, progress, selected, setSelected } = held;

  if (held.visible.length === 0 && held.result === null) {
    return emptyLabel === undefined ? null : <Notice variant="default" label={emptyLabel} />;
  }

  const renderCard = (r: HeldRequestRow) => {
    const left = Math.max(0, r.secondsLeft - held.secondsOf(r));
    const rowCanAllow = r.canAllow ?? held.canAllow;
    const progressOf = progress.entries[r.id]?.record;
    if (progressOf !== undefined) {
      const warning = held.warnings[r.id];
      const info = held.infos[r.id];
      return (
        <RequestProgressCard
          key={r.id}
          row={r}
          record={progressOf}
          now={progress.now}
          canRetry={rowCanAllow}
          {...(api.current !== null ? { api: api.current } : {})}
          onDelivered={() => progress.delivered(r.id)}
          {...(warning !== undefined ? { warning } : {})}
          {...(info !== undefined ? { info: info.text } : {})}
          {...(info?.more !== undefined ? { infoMore: info.more } : {})}
          onRetry={() => {
            if (inline) {
              // The card goes back to the held request with its Allow row (one click again when the key is unlocked).
              progress.dismiss(r.id);
              return;
            }
            setSelected(r);
          }}
          onDismiss={() => {
            progress.dismiss(r.id);
            // A request that ended left the daemon's list (the rows of the page may not have caught up yet); one whose signature or delivery failed is still held: its card comes back.
            if (progressOf.failed === undefined) {
              held.markAnswered(r.id);
            }
          }}
        />
      );
    }
    // Never null: the hook makes the API on its first render. The check only narrows the type.
    if (api.current === null) {
      return null;
    }
    return (
      <HeldCard
        key={r.id}
        row={r}
        left={left}
        elapsed={held.secondsOf(r)}
        api={api.current}
        inline={inline}
        saferMode={saferMode}
        canAllow={rowCanAllow}
        // The machine Allow signs for (absent when Allow is not offered for this row).
        target={rowCanAllow ? r.machine ?? allow?.machine : undefined}
        machineOf={held.machineOf}
        reach={r.machine !== undefined ? reachability?.[r.machine.uuid] : undefined}
        ticked={held.ticked.has(r.id)}
        onTick={(on) => held.tick(r.id, on)}
        detailsOpen={held.detailsOpen.has(r.id)}
        onToggleDetails={() => held.toggleDetails(r.id)}
        panelId={`${panelBase}-${r.id}`}
        scope={held.scopeOf(r)}
        onScope={(s) => held.setScope(r, s)}
        choice={held.choiceOf(r)}
        onChoice={(c) => held.choose(r, c)}
        denying={held.denying === r.id}
        onDeny={() => held.setDenying(r.id)}
        onCancelDeny={() => held.setDenying(null)}
        onDenied={(reason) => held.denied(r, reason)}
        onEvent={held.progressFor(r)}
        onDone={(answer) => held.allowed(r, answer)}
        onOpenDialog={() => setSelected(r)}
      />
    );
  };

  return (
    <VerticalStack gap="gap-4">
      {held.result !== null && <Notice variant="success" label={held.result} />}
      {held.waiting.length > 0 && (
        <VerticalStack as="section" ariaLabel="A caller is waiting now" gap="gap-2">
          <BlockTitle title="A caller is waiting now" hint="Allow answers it at once." />
          {allow !== undefined && !held.canAllow && allow.note !== '' && <Notice variant="default" label={allow.note} />}
          <VerticalStack as="ul" gap="gap-2">
            {held.waiting.map(renderCard)}
          </VerticalStack>
        </VerticalStack>
      )}
      {held.answeredCards.length > 0 && (
        <VerticalStack as="section" ariaLabel="Answered just now" gap="gap-2">
          <BlockTitle title="Answered just now" />
          <VerticalStack as="ul" gap="gap-2">
            {held.answeredCards.map(renderCard)}
          </VerticalStack>
        </VerticalStack>
      )}
      {inline && held.batchItems.length > 0 && api.current !== null && (
        <BatchAllowBar
          key={held.batchItems.map((i) => i.row.id).join('|')}
          items={held.batchItems}
          entryOf={(row) => entryTextOf(row, held.scopeOf(row))}
          api={api.current}
          onEvent={(item, event) => progress.handle(item.row, item.machine, item.machineRef, event)}
          onDone={(item, answer) => held.allowed(item.row, answer)}
          onClear={() => held.setTicked(new Set())}
        />
      )}
      {selected !== null && (selected.machine !== undefined || allow !== undefined) && api.current !== null && (
        <AllowDialog
          key={selected.id}
          defaultLifetime={readOnlyDefaultKind([selected])}
          initialScope={held.scopeOf(selected)}
          row={{ ...selected, firstSeenText: selected.askedText, lastSeenText: selected.askedText }}
          machine={held.machineOf(selected)}
          api={api.current}
          onEvent={(event) => progress.handle(selected, held.machineOf(selected), selected.machine?.uuid ?? 'self', event)}
          onClose={() => setSelected(null)}
          onDone={(answer) => held.allowed(selected, answer)}
        />
      )}
    </VerticalStack>
  );
}
