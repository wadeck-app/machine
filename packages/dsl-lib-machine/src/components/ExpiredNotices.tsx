import React, { useRef, useState } from 'react';
import { ButtonAction, Card, Collapsible, HorizontalStack, InfoTip, Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { shellAllowApi, type AllowApi } from '../lib/allowFlow.js';
import { dismissFailureMessage, dismissNotice, type DismissTarget } from '../lib/dismissNotice.js';
import { MachineName } from './MachineName.js';
import { BlockTitle } from './forks/BlockTitle.js';
import { ShellMark } from './ShellMark.js';

/** Above this many rows the Clear expired button is offered. */
export const CLEAR_ABOVE = 2;

export interface ExpiredRow {
  id: string;
  /** The machine that reported the request (uuid and name): where it was held. */
  machine: { uuid: string; name: string };
  peerText: string;
  shell: string;
  command: string;
  /** What the command alias stands for, or the note that says why there is none (read time): shown muted under the command after `=`. */
  expanded?: string;
  /** Why there is no expansion although the command uses an alias: a muted note, not an expansion. */
  expansionNote?: string;
  commandTruncated?: boolean;
  /** Muted text: who reported it and when. */
  note: string;
}

export interface ExpiredNoticesProps {
  rows: ExpiredRow[];
  /**
   * Re-runs the page's sources, so the list is the daemon's own after a dismiss. Defaults to the page's `$refresh`.
   * @ctxDefault $refresh
   */
  onRefresh?: (source?: string) => Promise<void>;
  /** Layout B: a closed "Expired (N)" fold, a row = from/to, command, Dismiss, one short tip instead of the explainer and the sentences of each card. */
  collapsed?: boolean;
}

const keyOf = (r: ExpiredRow): string => `${r.machine.uuid}\u0000${r.id}`;

/**
 * Held requests whose deadline passed with no end notice received (decision 100): the machine that held them never said how they ended (an older build, a
 * lost frame). They are NOT live: no Allow, no Deny (a caller no longer waits), only Dismiss, which removes the notice from this machine's notices.json (never an audit
 * line). Dismiss is a local action on a display row: no passphrase and no PIN. Clear expired removes all of them at once.
 */
export function ExpiredNotices({ rows, onRefresh, collapsed = false }: ExpiredNoticesProps) {
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const api = useRef<AllowApi | null>(null);
  api.current ??= shellAllowApi();

  const visible = rows.filter((r) => !gone.has(keyOf(r)));
  if (visible.length === 0) {
    return null;
  }

  const run = (target: DismissTarget, keys: string[]) => {
    setBusy(true);
    setError(null);
    dismissNotice(api.current as AllowApi, target).then(
      () => {
        setGone((prev) => new Set([...prev, ...keys]));
        setBusy(false);
        // The page's own data catches up; a failure is reported by the page's notifier.
        void onRefresh?.('requests');
      },
      (e: unknown) => {
        setBusy(false);
        setError(dismissFailureMessage(e));
      },
    );
  };

  if (collapsed) {
    return (
      <Collapsible title={`Expired (${visible.length})`}>
        <VerticalStack gap="gap-2">
          <HorizontalStack wrap align="items-center" justify="justify-between" gap="gap-2">
            <InfoTip label="About expired requests" text="Nobody waits for these any more. Dismiss only hides them." />
            {visible.length > CLEAR_ABOVE && <ButtonAction label="Clear expired" variant="secondary" size="sm" disabled={busy} onClick={() => run({ expired: true }, visible.map(keyOf))} />}
          </HorizontalStack>
          {error !== null && <Notice variant="danger" label={error} />}
          <VerticalStack as="ul" gap="gap-1">
            {visible.map((r) => (
              <VerticalStack gap="gap-0" as="li" key={keyOf(r)} ariaLabel={`Expired request ${r.command}`} data-testid="expired-row">
                <HorizontalStack wrap align="items-center" justify="justify-between" gap="gap-2">
                  {/* The command is untrusted text (a notice comes from another machine): a text node only, never interpreted. */}
                  <Text mono weight="bold" wrap="anywhere" text={r.command} />
                  {r.expanded !== undefined && <Text mono size="xs" tone="muted" wrap="anywhere" text={`= ${r.expanded}`} />}
                  {r.expanded === undefined && r.expansionNote !== undefined && <Text size="xs" tone="muted" wrap="anywhere" text={r.expansionNote} />}
                  <Text size="sm" tone="muted" text="">
                    <MachineName name={r.peerText} />
                    <Text size="sm" tone="muted" text=" to " />
                    <MachineName name={r.machine.name} />
                  </Text>
                  <ButtonAction label="Dismiss" icon="x" iconOnly ariaLabel={`Dismiss ${r.command}`} variant="secondary" size="sm" disabled={busy} onClick={() => run({ machine: r.machine.uuid, id: r.id }, [keyOf(r)])} />
                </HorizontalStack>
              </VerticalStack>
            ))}
          </VerticalStack>
        </VerticalStack>
      </Collapsible>
    );
  }

  return (
    <VerticalStack gap="gap-2">
      <HorizontalStack wrap align="items-baseline" justify="justify-between" gap="gap-2">
        <BlockTitle title="Expired (no end notice received)" />
        {visible.length > CLEAR_ABOVE && <ButtonAction label="Clear expired" variant="secondary" size="sm" disabled={busy} onClick={() => run({ expired: true }, visible.map(keyOf))} />}
      </HorizontalStack>
      <Notice variant="default" label="The deadline of these held requests has passed and the machine that held them never said how they ended: nobody waits for an answer any more. Dismiss removes them from this list only." />
      {error !== null && <Notice variant="danger" label={error} />}
      <VerticalStack as="ul" gap="gap-2">
        {visible.map((r) => (
          <VerticalStack gap="gap-0" as="li" key={keyOf(r)} ariaLabel={`Expired request ${r.command}`} data-testid="expired-row">
            <Card padding="sm">
              <VerticalStack gap="gap-1.5">
                <HorizontalStack wrap align="items-baseline" justify="justify-between" gap="gap-0" gapX="gap-2">
                  <Text size="sm" tone="muted" text="From ">
                    <MachineName name={r.peerText} />
                    <Text size="sm" tone="muted" text=" on " />
                    <MachineName name={r.machine.name} />
                    <Text size="sm" tone="muted" text=" in " />
                    <ShellMark shell={r.shell} />
                  </Text>
                  <Text size="sm" weight="medium" tone="muted" text="expired, no end notice received" />
                </HorizontalStack>
                {/* The command is untrusted text (a notice comes from another machine): a text node only, never interpreted. */}
                <Text mono size="lg" weight="bold" wrap="anywhere" text={r.command} />
                {r.expanded !== undefined && <Text mono size="xs" tone="muted" wrap="anywhere" text={`= ${r.expanded}`} />}
                {r.expanded === undefined && r.expansionNote !== undefined && <Text size="xs" tone="muted" wrap="anywhere" text={r.expansionNote} />}
                {r.commandTruncated === true && <Notice variant="default" label="Truncated: only the first part of the command was reported." />}
                <Text size="xs" tone="muted" text={r.note} />
                {/* In a row of its own: a button directly in the column stack would stretch over the whole card. */}
                <HorizontalStack>
                  <ButtonAction label="Dismiss" icon="x" iconOnly ariaLabel={`Dismiss ${r.command}`} variant="secondary" size="sm" disabled={busy} onClick={() => run({ machine: r.machine.uuid, id: r.id }, [keyOf(r)])} />
                </HorizontalStack>
              </VerticalStack>
            </Card>
          </VerticalStack>
        ))}
      </VerticalStack>
    </VerticalStack>
  );
}
