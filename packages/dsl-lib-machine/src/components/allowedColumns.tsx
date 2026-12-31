import { Badge, CompactSelect, HorizontalStack, Icon, IconButton, type TableColumn, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { LifetimeKind } from '../lib/lifetimeChoice.js';
import type { EditAction } from '../lib/allowedEdit.js';
import { allowedActionTips } from '../lib/allowedDetail.js';
import { SummaryLine } from './SummaryLine.js';
import { WhoBadge } from './WhoBadge.js';
import type { AllowedDetailVariant } from './allowedDetailVariant.js';
import type { AllowedEntryData } from './AllowedList.js';
import { PatternText } from './PatternText.js';

// The columns of the table of the Allowed page, by variant of the A/B `allowed-detail` (see allowedDetailVariant.ts), and its actions column.

// The variants that open nothing (A/B `allowed-detail`) carry their facts in the row itself.
export const OPENS_NOTHING: ReadonlySet<AllowedDetailVariant> = new Set(['line', 'chips', 'panel']);

function commandColumn(variant: AllowedDetailVariant, canEdit: boolean): TableColumn<AllowedEntryData> {
  return {
    key: 'text',
    label: 'Command',
    sortable: true,
    render: (r) => {
      const command = (
      <HorizontalStack gap="gap-2" align="items-baseline" itemSizes={variant === 'chips' ? ['shrink', 'auto', 'auto'] : ['shrink', 'auto']}>
        <Text tone="inherit" wrap="anywhere" text="">
          <PatternText size="sm" text={r.text} />
          {r.expanded !== undefined && r.expanded !== '' ? <Text block mono size="sm" tone="muted" wrap="anywhere" text={`= ${r.expanded}`} /> : null}
          {r.actorLine !== undefined ? <Text block size="sm" tone="muted" wrap="anywhere" text={r.actorLine} /> : null}
        </Text>
        {r.typed ? <Badge label="typed" variant="default" tone="subtle" title="A typed entry: each placeholder in it accepts only a value of its declared type" /> : null}
        {variant === 'chips' ? <WhoBadge row={r} canEdit={canEdit} /> : null}
      </HorizontalStack>
      );
      // The summary of the variant `line` is its own line under the command.
      return variant === 'line' ? (
        <VerticalStack gap="gap-0">
          {command}
          <SummaryLine row={r} canEdit={canEdit} />
        </VerticalStack>
      ) : (
        command
      );
    },
  };
}

// Module constants: DataTable normalises its columns once per identity of the array.
const OTHER_COLUMNS: Array<TableColumn<AllowedEntryData>> = [
  { key: 'shell', label: 'Shell', sortable: true, nowrap: true, render: (r) => <Badge label={r.shell} variant="default" tone="subtle" /> },
  {
    key: 'lifetimeText',
    label: 'Lifetime',
    nowrap: true,
    render: (r) => <Text tone={r.limited ? 'default' : 'muted'} text={r.lifetimeText} />,
    // The same text is in the details of the row: the tooltip is only a shortcut.
    cellTitle: (r) => (r.limitNote === '' ? undefined : r.limitNote),
  },
  {
    // Sorted on the number (seconds, -1 when unknown: the oldest), shown as the text the backend wrote.
    key: 'lastUsedSort',
    label: 'Last used',
    sortable: true,
    nowrap: true,
    render: (r) => <Text tone={r.lastUsedAt === null ? 'muted' : 'default'} text={r.lastUsedText} />,
    cellTitle: (r, ctx) => (r.lastUsedAt === null ? r.lastUsedNote : (ctx?.dates.exact(r.lastUsedAt * 1000) ?? new Date(r.lastUsedAt * 1000).toISOString())),
  },
];
const COLUMNS_BY_KEY = new Map<string, Array<TableColumn<AllowedEntryData>>>();
/** The columns of a variant, one array per (variant, canEdit) so that their identity is stable. */
export function columnsOf(variant: AllowedDetailVariant, canEdit: boolean): Array<TableColumn<AllowedEntryData>> {
  const key = `${variant}:${canEdit}`;
  let cols = COLUMNS_BY_KEY.get(key);
  if (cols === undefined) {
    cols = [commandColumn(variant, canEdit), ...OTHER_COLUMNS];
    COLUMNS_BY_KEY.set(key, cols);
  }
  return cols;
}

const TIPS = allowedActionTips();

const LIFETIME_SELECT_OPTIONS: Array<{ value: LifetimeKind; label: string }> = [
  { value: 'once', label: 'Once' },
  { value: '15m', label: '15 min' },
  { value: '1h', label: '1 hour' },
  { value: '1d', label: '1 day' },
  { value: 'permanent', label: 'Permanent' },
  { value: 'custom', label: 'Custom...' },
];

/** The Lifetime cell where this machine can sign: the current lifetime first, picking another one starts the signature. */
export function lifetimeColumn(pick: (row: AllowedEntryData, kind: LifetimeKind) => void, disabled: boolean): TableColumn<AllowedEntryData> {
  return {
    ...(OTHER_COLUMNS[1] as TableColumn<AllowedEntryData>),
    render: (r) => (
      <CompactSelect
        size="sm"
        value="current"
        // No limit already: "Permanent" would change nothing.
        options={[{ value: 'current', label: r.lifetimeText }, ...LIFETIME_SELECT_OPTIONS.filter((o) => r.limited || o.value !== 'permanent')]}
        onChange={(v) => {
          if (v !== 'current') {
            pick(r, v as LifetimeKind);
          }
        }}
        ariaLabel={`Change lifetime of ${r.text}`}
        tooltip={TIPS.lifetime}
        disabled={disabled}
      />
    ),
  };
}

/** The actions column: the icon button named with its command (a screen reader hears which row), present only where this machine can sign. */
export function actionsColumn(begin: (action: EditAction['kind'], rows: AllowedEntryData[]) => void): TableColumn<AllowedEntryData> {
  return {
    key: '_edit',
    // No header text: DataTable right-aligns the actions column and sizes it to its icons by default (a header word would widen it). The buttons carry the names.
    label: '',
    nowrap: true,
    render: (r) => (
      <HorizontalStack gap="gap-1" align="items-center" justify="justify-end">
        <IconButton icon={<Icon name="trash" size="sm" />} aria-label={`Delete ${r.text}`} size="icon-xs" variant="danger-outline" tooltip={TIPS.delete} onClick={() => begin('delete', [r])} />
      </HorizontalStack>
    ),
  };
}

