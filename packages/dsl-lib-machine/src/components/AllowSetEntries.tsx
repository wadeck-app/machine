import React from 'react';
import { Badge, type BadgeVariant, CodeBlock, InfoTip, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { AliasUseText } from './AliasUseText.js';
import { aliasNamesOf } from '../lib/aliasUse.js';
import { AllowSetRow } from './AllowSetRow.js';
import { entriesLeft, type AliasTicks, type AllowSetEntry, type ProposedAlias } from '../lib/allowSetFlow.js';
import { StdinBadge } from './StdinBadge.js';
import { FieldsTable } from './FieldList.js';
import { ShellMark } from './ShellMark.js';

// The rows of a set, each exactly as it would be signed. A command entry: the number, the shell, the text (a text node, in monospace, wrapped at any character: a caller wrote it),
// the lifetime hint of the caller and the stdin rule, then what the admin machine found against the policy it last signed. A command alias the set PROPOSES is a row of the SAME
// list, rendered by the same component (D-alias-as-entry-row): `Alias` badge, `<@flow> = text` in monospace, `used by entries 1, 2` under it. A checkbox per row that can be signed:
// ticking an entry that uses an alias ticks it and locks it, an alias can be ticked alone. Nothing here is a right: the card signs the ticked rows in one policy when the owner presses Allow.

const STATUS_BADGE: Partial<Record<AllowSetEntry['status'], { label: string; variant: BadgeVariant }>> = {
  renew: { label: 'Renew needed', variant: 'warning' },
  different: { label: 'Different shell', variant: 'warning' },
  declined: { label: 'Declined', variant: 'default' },
  refused: { label: 'Cannot be allowed', variant: 'danger' },
};

/** The `hintText` of an entry whose caller gave no lifetime (machine-core `allowSetAdmin`). */
const NO_HINT = 'no hint';

export interface AllowSetEntriesProps {
  entries: readonly AllowSetEntry[];
  ticked: ReadonlySet<number>;
  /** The definitions the set proposes: rows of the same list, BEFORE the entries that use them. */
  aliases?: readonly ProposedAlias[];
  /** Which aliases are ticked and which are locked by a ticked entry (`aliasTicks`). Absent with `aliases`: none ticked. */
  aliasTicks?: AliasTicks;
  /** False: nothing can be signed here (no admin key, mode local): the rows are only read, no checkbox. */
  canAllow: boolean;
  /** The signature is running: the boxes are frozen. */
  frozen?: boolean;
  onToggle: (index: number, on: boolean) => void;
  onToggleAlias?: (name: string, on: boolean) => void;
  /** The standalone terminal command that defines an alias no entry uses (shown in a copy block under it). Absent: no block. */
  aliasCommand?: (alias: ProposedAlias) => string;
}

const NO_TICKS: AliasTicks = { signed: new Set(), lockedBy: new Map() };
const entriesWord = (list: readonly number[]): string => `${list.length === 1 ? 'entry' : 'entries'} ${list.join(', ')}`;

/** `used by entries 1, 2, 3 (4 already allowed)`: the numbers are the original ones, the already allowed entries are not listed as rows. */
function usedByText(usedBy: readonly number[], hidden: ReadonlySet<number>): string {
  if (usedBy.length === 0) {
    return 'used by no entry of this set';
  }
  const shown = usedBy.filter((i) => !hidden.has(i));
  const left = usedBy.filter((i) => hidden.has(i));
  if (left.length === 0) {
    return `used by ${entriesWord(usedBy)}`;
  }
  return shown.length === 0 ? `used by ${entriesWord(left)} (already allowed)` : `used by ${entriesWord(shown)} (${left.join(', ')} already allowed)`;
}

/** The aliases the text names that the policy already defines (not proposed by the set): nothing to tick, the line says so. */
function definedNote(e: AllowSetEntry): string {
  const names = [...new Set([...e.text.matchAll(/<@([a-z][a-z0-9_-]*)>/g)].map((m) => m[1] as string))].filter((n) => e.proposed?.includes(n) !== true);
  return names.length === 0 ? '' : ` (${names.map((n) => `<@${n}>`).join(', ')} already defined)`;
}

export function AllowSetEntries({ entries, ticked, aliases = [], aliasTicks = NO_TICKS, canAllow, frozen = false, onToggle, onToggleAlias, aliasCommand }: AllowSetEntriesProps) {
  const shown = entriesLeft(entries);
  const hidden = entries.length - shown.length;
  const hiddenIndexes = new Set(entries.filter((e) => e.status === 'already-allowed').map((e) => e.index));
  return (
    <VerticalStack gap="gap-1.5">
      {/* What is already allowed is not a request: one line says how many entries are left out (the numbers of the others stay the original ones). */}
      {hidden > 0 && <Text size="xs" tone="muted" data={{ testid: 'set-entries-hidden' }} text={`${hidden} of ${entries.length} entries already allowed, not listed`} />}
      <VerticalStack as="ul" gap="gap-1.5" ariaLabel="Entries of the set">
        {aliases.map((a) => {
          const by = aliasTicks.lockedBy.get(a.name);
          return (
            <AllowSetRow
              key={`alias-${a.name}`}
              ariaLabel={`Alias <@${a.name}>`}
              testId={`proposed-alias-${a.name}`}
              status={a.pickable ? 'new' : 'refused'}
              {...(canAllow
                ? {
                    select: {
                      label: `Select alias <@${a.name}>`,
                      checked: aliasTicks.signed.has(a.name),
                      disabled: frozen || !a.pickable || by !== undefined,
                      onChange: (on: boolean) => onToggleAlias?.(a.name, on),
                      ...(by !== undefined ? { lockedBecause: `Signed with the ticked ${entriesWord(by)} that ${by.length === 1 ? 'uses' : 'use'} it. Untick ${by.length === 1 ? 'it' : 'them'} to choose this alias alone.` } : {}),
                    },
                  }
                : {})}
              lead={<Badge label="Alias" variant="warning" tone="subtle" title="A command alias the set proposes: nothing is defined until you sign. Ticking it defines it on the machine, with or without an entry that uses it." focusable />}
              text={
                <Text tone="inherit" wrap="anywhere" text="">
                  <Text mono size="sm" text={`<@${a.name}> = ${a.text}`} />
                </Text>
              }
              badges={!a.pickable ? <Badge label="Cannot be allowed" variant="danger" tone="subtle" {...(a.note !== undefined ? { title: a.note, focusable: true } : {})} /> : null}
              lines={
                <>
                  <Text size="xs" tone="muted" text={usedByText(a.usedBy, hiddenIndexes)} />
                  {!a.pickable && a.note !== undefined && <Text size="xs" tone="muted" text={a.note} />}
                  {/* An alias nothing uses (MACH-232): said in plain words, with the standalone command that defines it from a terminal. */}
                  {a.pickable && a.usedBy.length === 0 && <Text size="xs" tone="muted" text="No entry of this set uses it: it is signed on its own, nothing runs with it yet." />}
                  {a.pickable && a.usedBy.length === 0 && aliasCommand !== undefined && <CodeBlock text={aliasCommand(a)} wrap copyPlacement="end" copyLabel="Copy" ariaLabel={`Define <@${a.name}> from a terminal`} />}
                </>
              }
            />
          );
        })}
        {shown.map((e) => {
          const names = aliasNamesOf(e.text);
          const badge = STATUS_BADGE[e.status];
          return (
            <AllowSetRow
              key={`entry-${e.index}`}
              ariaLabel={`Entry ${e.index}`}
              testId="set-entry"
              status={e.status}
              {...(canAllow ? { select: { label: `Select entry ${e.index}`, checked: ticked.has(e.index), disabled: frozen || !e.pickable, onChange: (on: boolean) => onToggle(e.index, on) } } : {})}
              lead={
                <>
                  <Text size="xs" tone="muted" text={`${e.index}.`} />
                  <ShellMark shell={e.shell} />
                </>
              }
              text={
                <Text tone="inherit" wrap="anywhere" text="">
                  <AliasUseText text={e.text} expanded={e.expanded} />
                </Text>
              }
              badges={
                <>
                  {/* The set proposes the alias this entry uses: ticking the entry also signs its definition (its own row of this list, locked while this entry is ticked). */}
                  {e.proposed !== undefined && e.proposed.length > 0 && <Badge label="Proposed alias" variant="warning" tone="subtle" title={`${e.proposed.map((n) => `<@${n}>`).join(', ')} ${e.proposed.length === 1 ? 'is' : 'are'} defined by this set, not on the machine yet: ticking this entry also signs ${e.proposed.length === 1 ? 'its definition' : 'their definitions'}`} focusable />}
                  {/* What the caller asked is flagged by this badge; the sentence that says it was not the owner's decision is its tooltip, not a line of its own. No hint, no badge: "no hint" on every card is noise (the lifetime refusal says it when it matters). */}
                  {e.hintText !== NO_HINT && <Badge label={`Hint: ${e.hintText}`} variant={e.flag !== undefined ? 'warning' : 'default'} tone="subtle" {...(e.flag !== undefined ? { title: `Asked by the caller, not decided by you: ${e.flag}` } : {})} />}
                  {e.stdin !== undefined && <StdinBadge decl={e.stdin} tipOnBadge fieldsBelow />}
                  {/* The sentence that explains the status is the tooltip of its badge, not a line under the card. */}
                  {badge !== undefined && <Badge label={badge.label} variant={badge.variant} tone="subtle" {...(e.note !== undefined ? { title: e.note, focusable: true } : {})} />}
                  {e.why !== undefined && <InfoTip label={`Why entry ${e.index}`} text={e.why} />}
                </>
              }
              lines={
                <>
                  {/* A command alias: the alias form is what is signed, the full line is what runs; both are always shown, never cut. */}
                  {e.expanded !== undefined && <Text mono size="xs" tone="muted" wrap="anywhere" text={`expands to: ${e.expanded}${definedNote(e)}`} />}
                  {/* A message to an actor: who receives it and the program that starts, read before the box is ticked (never a tooltip, never cut). */}
                  {e.actorLine !== undefined && <Text size="xs" wrap="anywhere" text={e.actorLine} />}
                  {badge === undefined && e.note !== undefined && <Text size="xs" tone="muted" text={e.note} />}
                  {/* What is signed is what is shown: the closed field list of the stdin, every field. */}
                  {e.stdin?.fields !== undefined && <FieldsTable command={e.text} fields={e.stdin.fields} />}
                </>
              }
            />
          );
        })}
      </VerticalStack>
    </VerticalStack>
  );
}

