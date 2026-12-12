import React, { useRef, useState } from 'react';
import { Badge, ButtonAction, DataTable, HorizontalStack, Notice, type TableColumn, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { deliveryNotice, noticeRecipientsText, prunedText, shellAllowApi, type AllowApi, type AllowResult } from '../lib/allowFlow.js';
import { dismissFailureMessage, dismissNotice } from '../lib/dismissNotice.js';
import { MachineName } from './MachineName.js';
import { AllowLifetimeSelect } from './AllowLifetimeSelect.js';
import { RowAllow } from './RowAllow.js';
import { useAllowLifetime } from './useAllowLifetime.js';
import { useSaferMode } from './useSaferMode.js';
import { entryTextOf } from '../lib/genericAllow.js';
import { StdinBadge } from './StdinBadge.js';
import type { InputDeclaration, WaitingRenewal } from '@wadeck-app/machine-core';
import type { CallerAsk } from '../lib/callerAsk.js';
import { LabelledStack } from './forks/LabelledStack.js';

export type PendingRequestRow = {
  peerText: string;
  peer: string;
  shell: string;
  command: string;
  countText: string;
  firstSeenText: string;
  lastSeenText: string;
  /** Epoch seconds of the last refusal (this page's clock): what the unified table sorts on and what a hidden request is compared with. Absent: an older module backend, or a notice that gave none. */
  lastSeenAt?: number;
  /** The `machine admin allow ...` command that does the same from a terminal. */
  nextCommand: string;
  nextWhere: string;
  /** Whether Allow is offered for this row. Default: `allow.available`. */
  canAllow?: boolean;
  /** Present: this row is a NOTICE another machine reported (not verified live); the text says by whom and when. */
  note?: string;
  /** The one-line form of `note` (a table cell is narrow): shown in the cell, the full `note` is the text of the info tip next to it. */
  noteShort?: string;
  /** The notice carries only the first part of the command. */
  commandTruncated?: boolean;
  /** A notice row only (decision 100): what Dismiss names, the machine that reported it and the request id. Present: the row has a Dismiss button. */
  notice?: { machine: string; id: string };
  /** The request waits for the renewal of an exhausted or expired entry: the Allow replaces that entry. */
  renewal?: WaitingRenewal;
  /** What the caller asked the owner for (a held request only): pre-fills the lifetime of the Allow, never applied by itself. */
  ask?: CallerAsk;
  /** The rule the CALLER declared for the stdin of the held request (stdin-input.md): the Allow writes it into the entry, otherwise the held run ends `input-not-allowed`. */
  inputDecl?: InputDeclaration;
};

export interface AllowRequestsTableProps {
  /** The pending requests of the Requests page (`$sources.requests.pending`). */
  rows?: PendingRequestRow[];
  /** Whether Allow is offered here and for which machine (`$sources.requests.allow`): the admin machine, in policy mode admin. */
  allow?: { available: boolean; machine: { uuid: string; name: string }; note: string };
  emptyMessage?: string;
  /**
   * Re-runs the page's sources, so the list is the daemon's own after an allow. Defaults to the page's `$refresh`.
   * @ctxDefault $refresh
   */
  onRefresh?: (source?: string) => Promise<void>;
}

type PendingRow = PendingRequestRow & { rowId: string };

const rowKey = (r: PendingRequestRow): string => `${r.peer}\u0000${r.shell}\u0000${r.command}`;

/**
 * The "Waiting for approval" table of the Requests page, with an Allow button on each row: it does what `machine admin allow <machine> --shell <s> -- <command>`
 * does, but the admin passphrase and the unlocked key exist ONLY in this page (decision 76). A confirmation names the machine, the shell and the exact command,
 * asks the passphrase, signs the next policy here (machine-webcrypto) and posts only the signed documents; the daemon verifies them before it stores them.
 *
 * @registryCategory composite
 * @registryTags requests allow policy admin
 */
export function AllowRequestsTable({ rows = [], allow, emptyMessage = 'No request is waiting for approval', onRefresh }: AllowRequestsTableProps) {
  const [selected, setSelected] = useState<PendingRequestRow | null>(null);
  const [allowed, setAllowed] = useState<ReadonlySet<string>>(new Set());
  const [result, setResult] = useState<{ tone: 'success' | 'warning'; text: string; machine: string } | null>(null);
  const [dismissing, setDismissing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [dismissError, setDismissError] = useState<string | null>(null);
  const lifetime = useAllowLifetime();
  const safer = useSaferMode();
  const api = useRef<AllowApi | null>(null);
  api.current ??= shellAllowApi();

  const visible = rows.filter(r => !allowed.has(rowKey(r)));
  const canAllow = allow?.available === true;
  const rowCanAllow = (r: PendingRequestRow): boolean => r.canAllow ?? canAllow;

  const done = (row: PendingRequestRow, answer: AllowResult, entry: string) => {
    setAllowed(prev => new Set(prev).add(rowKey(row)));
    setSelected(null);
    // Which path the policy took, in the words of the CLI: delivered directly or installed here (success colour), or the relay inbox with the cause (warning colour).
    const path = deliveryNotice(answer);
    setResult({ tone: path.tone, machine: answer.target.name, text: `Allowed ${row.shell} ${JSON.stringify(entry)}: policy version ${answer.version}. ${path.text}. \`machine allowed ${answer.target.name}\` lists it.${prunedText(answer) === '' ? '' : ` ${prunedText(answer)}`}${noticeRecipientsText(answer)}` });
    // The page's own data catches up (the allowed command leaves the pending list); a failure is reported by the page's notifier.
    void onRefresh?.('requests');
  };

  // Dismiss of a notice row (decision 100): local, no passphrase and no PIN; the row leaves notices.json of this machine, never an audit line.
  const removeNotice = async (row: PendingRequestRow, notice: { machine: string; id: string }): Promise<void> => {
    await dismissNotice(api.current as AllowApi, notice);
    setAllowed((prev) => new Set(prev).add(rowKey(row)));
    void onRefresh?.('requests');
  };
  const dismiss = (row: PendingRequestRow, notice: { machine: string; id: string }) => {
    setDismissing(true);
    setDismissError(null);
    removeNotice(row, notice).then(
      () => setDismissing(false),
      (e: unknown) => {
        setDismissing(false);
        setDismissError(dismissFailureMessage(e));
      },
    );
  };
  // The command is already allowed (the dialog has nothing to sign): the row is obsolete. A notice row is dismissed at once (it never ends by itself); a row of this machine leaves at the refresh.
  const alreadyAllowed = async (row: PendingRequestRow): Promise<void> => {
    if (row.notice !== undefined) {
      await removeNotice(row, row.notice);
      return;
    }
    void onRefresh?.('requests');
  };

  const columns: Array<TableColumn<PendingRow>> = [
    { key: 'peerText', label: 'From', nowrap: true, width: 36, render: (r) => <MachineName name={r.peerText} /> },
    // The shell is one of a fixed list (sh, bash, powershell, ...): a badge, like every column of that kind.
    { key: 'shell', label: 'Shell', nowrap: true, width: 20, render: (r) => <Badge label={r.shell} variant="default" tone="subtle" /> },
    {
      key: 'command',
      label: 'Command',
      mono: true,
      render: (r) => (
        <>
          {/* The command is untrusted text (a notice comes from another machine): a text node only, never interpreted. */}
          {r.command}
          {r.inputDecl !== undefined && (
            <LabelledStack direction="block">
              <StdinBadge decl={r.inputDecl} />
            </LabelledStack>
          )}
          {r.commandTruncated === true && (
            <LabelledStack direction="block">
              <Text tone="muted" size="xs" text="Truncated: only the first part of the command was reported." />
            </LabelledStack>
          )}
          {r.note !== undefined && (
            <LabelledStack direction="block" testId="notice-note">
              {/* The word as a badge; what it means (where the information comes from) is its tooltip. */}
              <Badge label={r.noteShort ?? 'Reported'} variant="default" tone="subtle" title={r.note} />
            </LabelledStack>
          )}
        </>
      ),
    },
    // One column for Times, First and Last (#293): six sized columns left the Command 92 px at 1024. The count and the LAST time are the first line of the cell, the first time is a second muted line
    // (#296: a tooltip is not keyboard reachable) when it differs from the last (a reported notice has the same time twice: said once).
    {
      key: 'countText',
      label: 'Seen',
      nowrap: true,
      width: 44,
      render: (r) => (
        <VerticalStack gap="gap-0">
          {/* Two pieces, no separator character (the layout separates them): the count, then the last time muted. */}
          <HorizontalStack gap="gap-1" wrap>
            <Text text={r.countText} />
            <Text tone="muted" text={r.lastSeenText} />
          </HorizontalStack>
          {r.firstSeenText !== r.lastSeenText && <Text tone="muted" size="xs" text={`First seen ${r.firstSeenText}`} />}
        </VerticalStack>
      ),
    },
    {
      key: 'action',
      label: canAllow ? 'Action' : 'To allow it',
      // Sized only when it holds the icon buttons (24 units: two icon-xs buttons and the cell padding): the CLI command of a row without Allow is as wide as it is. Every sized column has the same width in every table of a page (the
      // Command takes the rest), so two tables (one per machine) line their columns up.
      ...(canAllow ? { width: 24 } : {}),
      render: (r) => (
        // A row of buttons never wraps (stacked buttons in the real browser, scripts/check-layout.mjs). Icon only (#294): the label is the tooltip, the accessible name names the command.
        <HorizontalStack gap="gap-2" align="items-center">
          {rowCanAllow(r) ? (
            <ButtonAction label="Allow" icon="check" iconOnly ariaLabel={`Allow ${r.command}`} size="xs" onClick={() => setSelected(r)} />
          ) : (
            <Text mono text={r.nextCommand} />
          )}
          {r.notice !== undefined && <ButtonAction label="Dismiss" icon="x" iconOnly ariaLabel={`Dismiss ${r.command}`} variant="secondary" size="xs" disabled={dismissing} onClick={() => dismiss(r, r.notice as NonNullable<PendingRequestRow['notice']>)} />}
        </HorizontalStack>
      ),
    },
  ];

  return (
    <VerticalStack gap="gap-3">
      {dismissError !== null && <Notice variant="danger" label={dismissError} />}
      {failure !== null && <Notice variant="danger" label={failure} />}
      {result !== null && <Notice variant={result.tone} label={result.text} />}
      {allow !== undefined && !canAllow && allow.note !== '' && (
        <Notice variant="default" label={allow.note} />
      )}
      {lifetime.problem !== undefined && <Notice variant="warning" label={`Allow lifetime: ${lifetime.problem}`} />}
      {visible.length === 0 ? (
        <Notice variant="default" label={emptyMessage} />
      ) : (
        <DataTable<PendingRow>
          rows={visible.map((r) => ({ ...r, rowId: rowKey(r) }))}
          columns={columns}
          rowKey="rowId"
          {...(visible.some(rowCanAllow) ? { filtersTop: <HorizontalStack wrap align="items-center" gapX="gap-4" gapY="gap-2" paddingX="md" paddingY="sm" itemSizes={['end']}><AllowLifetimeSelect value={lifetime.id} onChange={lifetime.choose} /></HorizontalStack> } : {})}
        />
      )}
      {selected !== null && allow !== undefined && api.current !== null && (
        <RowAllow
          key={rowKey(selected)}
          row={{ ...selected, command: entryTextOf(selected, 'generic'), ...(entryTextOf(selected, 'generic') !== selected.command ? { typed: true } : {}) }}
          machine={allow.machine}
          lifetimeId={lifetime.id}
          saferMode={safer.on}
          api={api.current}
          onEvent={(event) => {
            // The row stays until its machine answered: a failure after the signature is told in the line above the table.
            if (event.type === 'failed') setFailure(`Allow of ${selected.command} on ${allow.machine.name} failed: ${event.message}`);
          }}
          onClose={() => setSelected(null)}
          onAlreadyAllowed={() => alreadyAllowed(selected)}
          onDone={(answer) => done(selected, answer, entryTextOf(selected, 'generic'))}
        />
      )}
    </VerticalStack>
  );
}
