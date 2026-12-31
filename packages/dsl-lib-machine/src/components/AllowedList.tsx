import { ButtonAction, HorizontalStack, Notice, type SortDir, Tabs, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { useMemo, useRef, useState } from 'react';
import { loadContext, shellAllowApi, type AllowApi } from '../lib/allowFlow.js';
import { auditNoteOf, NOT_ATTEMPTED, reportAdminFailure } from '../lib/adminFailure.js';
import { failedEdit, type EditAction, type EditOutcome } from '../lib/allowedEdit.js';
import { lifetimeInput, type LifetimeChoice } from '../lib/lifetimeChoice.js';
import { ReadUnavailableError } from '../lib/policyReadFlow.js';
import { cancelPendingExtensionAsks, SignerError } from '../lib/signer/bodySigner.js';
import { extensionReadyIn } from '../lib/signer/extensionReady.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { AllowedEditDialog, refOf, type EditFailure } from './AllowedEditDialog.js';
import { AllowedMachineBlock, matches } from './AllowedMachineBlock.js';
import { usePendingExtensionAsk } from './usePendingExtensionAsk.js';
import { useSignEdit } from './useSignEdit.js';
import type { SourceError } from '../lib/loadFailure.js';
import { SourceFailureNotice } from './SourceFailureNotice.js';
import { useSaferMode } from './useSaferMode.js';

// A type alias (not an interface): DataTable wants rows assignable to Record<string, unknown>.
export type AllowedEntryData = {
  /** Unique inside its machine. */
  key: string;
  /** `default` or `only for <peer>`. */
  listLabel: string;
  listTitle: string;
  /** Empty for the default list. */
  peerName: string;
  /** Place in its list, from 1. */
  index: number;
  shell: string;
  /** The command or template as signed: shown as text, never as HTML. */
  text: string;
  /** What the command runs when it uses a command alias; empty otherwise. */
  expanded?: string;
  /** For an entry that allows messages to an actor: its name and where its program is set. */
  actorLine?: string;
  typed: boolean;
  lifetimeText: string;
  limited: boolean;
  /** Why a value is not shown (the calls left of a list signed here); empty when there is nothing to say. */
  limitNote: string;
  /** The uuid of the peer of an own list (what a signed edit names); empty for the default list. */
  peerUuid: string;
  /** The limits as signed (null: none). */
  maxCalls: number | null;
  expiresAt: number | null;
  /** Epoch seconds, null when not known (see lastUsedText). */
  lastUsedAt: number | null;
  /** Seconds, or -1 when unknown (sorts as the oldest). */
  lastUsedSort: number;
  lastUsedText: string;
  lastUsedNote: string;
  /** The terminal command that withdraws the entry; empty when none is known. */
  removeCommand: string;
};

export interface AllowedMachineData {
  uuid: string;
  name: string;
  isSelf: boolean;
  source: 'installed' | 'signed-here';
  sourceText: string;
  mode: 'admin' | 'local';
  version: number | null;
  signedText: string;
  signedIso: string;
  entries: AllowedEntryData[];
  /** The command aliases of the policy (read-only here), with the number of entries that use each. */
  aliases?: Array<{ name: string; text: string; uses: number }>;
  deliveryNote: string;
  problem: string;
  emptyText: string;
  fillCommand: string;
  /** This machine can sign a change of this list: the page offers delete and change of lifetime (decision 112). */
  canEdit: boolean;
  /** Why not, with the terminal command, when the list has entries and cannot be changed here. */
  editNote: string;
}

/** The answer of `GET /api/modules/machine/allowed`. */
export interface AllowedPageData {
  machine: { uuid: string; name: string };
  entryCount: number;
  machineCount: number;
  machines: AllowedMachineData[];
  warnings: string[];
}

export interface AllowedListProps {
  /** The answer of `GET /api/modules/machine/allowed` (`$sources.allowed`, polled by the page). Absent: not read yet, or the read failed (the page's notifier says why). */
  data?: AllowedPageData;
  /**
   * The failed sources of the page (`$ctx.$sourceErrors`): a failed read of `allowed` is the notice of the page (what it is, Retry) instead of an empty list.
   * @ctxDefault $sourceErrors
   */
  sourceErrors?: Record<string, SourceError>;
  /** The search word (`$urlParam.search`, typed in the SearchBar of the page). */
  search?: string;
  /**
   * True until the first read of the page's sources has finished.
   * @ctxDefault $initialLoading
   */
  loading?: boolean;
  /**
   * A re-read is in flight while the rows are shown.
   * @ctxDefault $refreshing
   */
  refreshing?: boolean;
  /**
   * Re-runs the page's sources, so the list is the daemon's own after a change. Defaults to the page's `$refresh`.
   * @ctxDefault $refresh
   */
  onRefresh?: (source?: string) => Promise<void>;
}

// Only reached when the page gave neither the list nor a failure: the page is wrong, and says so (never an empty list).
const NOT_READ = 'The list of allowed commands is not available and the page reported no failure: this is a bug of the page. Reload the page; if it persists, report it.';

/** The tab label: name and entries (the entries that match the search while one is typed), and a word when the policy could not be read. */
const labelOf = (m: AllowedMachineData, count: number): string => `${m.name} (${count})${m.problem === '' ? '' : ' - unreadable policy'}`;

/** The edit whose dialog is open. */
interface Editing {
  machine: string;
  action: EditAction['kind'];
  rows: AllowedEntryData[];
  choice?: LifetimeChoice;
  failure?: EditFailure;
}

const STILL_WAITING = 'Still waiting for the extension on the previous change: nothing more was changed. Click Sign or Refuse in its window, or press Cancel, then pick again.';

/**
 * The Allowed page: the commands approved for each machine, the same lists `machine allowed <machine>` prints. One tab per machine, one table per tab. The page
 * (allowed.yaml) reads the route, polls it, owns the search field and the Refresh button; this component shows what it is given.
 * Where this machine can sign (the admin machine, policy mode admin), a row can be deleted or given another lifetime, one by one or by a selection of the
 * shared table (decision 112), signed IN THE BROWSER like Allow. A lifetime picked in the table goes straight to the signer extension, whose window names the
 * commands (MACH-338); a deletion, a custom lifetime, a failure or no usable extension opens the confirmation. Elsewhere it is read-only and says why. A command is shown as text, never as HTML.
 *
 * @registryCategory composite
 * @registryTags allowed whitelist allow list policy commands approved machines
 */
export function AllowedList({ data, sourceErrors, search = '', loading = false, refreshing = false, onRefresh }: AllowedListProps) {
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  // Most recent use first; kept here so that the choice survives a change of tab and a re-read.
  const [sortCol, setSortCol] = useState('lastUsedSort');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  // What the last change did (signed, delivered or not), kept until the next one.
  const [outcome, setOutcome] = useState<EditOutcome | null>(null);
  const api = useRef<AllowApi | null>(null);
  api.current ??= shellAllowApi();
  const safer = useSaferMode();
  // The dialog and the signature started from the table live here: a change of tab unmounts the block of a machine, not them.
  const [editing, setEditing] = useState<Editing | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const canCancel = usePendingExtensionAsk();
  const signEdit = useSignEdit(api.current);

  const onEdited = (done: EditOutcome): void => {
    setOutcome(done);
    // The list is the daemon's own again (a signed change is recorded here even when its delivery failed).
    void onRefresh?.('allowed');
  };

  // Picking a lifetime starts the extension signature; whatever that path cannot do opens the dialog.
  const signDirect = async (machine: AllowedMachineData, rows: AllowedEntryData[], choice: LifetimeChoice): Promise<void> => {
    const client = api.current as AllowApi;
    const open = (failed?: EditFailure): void => setEditing({ machine: machine.uuid, action: 'lifetime', rows, choice, ...(failed !== undefined ? { failure: failed } : {}) });
    const refs = rows.map(refOf);
    try {
      if (signerRoute.enabled() && signerRoute.snapshot().detection === null) {
        await signerRoute.check();
      }
      const route = signerRoute.snapshot();
      const resolution = lifetimeInput(choice);
      // Only an extension that shows what changes replaces the dialog.
      if (!extensionReadyIn(route) || route.detection?.state !== 'present' || route.detection.status?.previousPolicy !== true || !resolution.ok) {
        open();
        return;
      }
      const context = await loadContext(client, machine.uuid);
      onEdited(await signEdit({ context, machine, refs, action: { kind: 'lifetime', lifetime: resolution.flags }, passphrase: null }));
    } catch (e) {
      const message = (e as Error).message;
      // A choice of the person (Cancel, Refuse, no PIN) is a neutral line, not a failure.
      if ((e instanceof SignerError && e.code === 'cancelled') || NOT_ATTEMPTED.test(message)) {
        setOutcome({ tone: 'default', text: message });
        return;
      }
      // The signing flow has reported its own failures; what failed before it is reported here (one audit line, decision 125).
      const auditNote = auditNoteOf(e) ?? (await reportAdminFailure(client, failedEdit({ target: machine }, 'lifetime', refs), e, 'derive'));
      open({ message, auditNote: auditNote ?? null, unavailable: e instanceof ReadUnavailableError ? e : null });
    }
  };

  const begin = (machine: AllowedMachineData, action: EditAction['kind'], rows: AllowedEntryData[], choice?: LifetimeChoice): void => {
    if (pendingRef.current) {
      setOutcome({ tone: 'warning', text: STILL_WAITING });
      return;
    }
    // Custom without its value yet: the dialog asks it.
    if (action !== 'lifetime' || choice === undefined || (choice.kind === 'custom' && choice.customText === '')) {
      setEditing({ machine: machine.uuid, action, rows, ...(choice !== undefined ? { choice } : {}) });
      return;
    }
    pendingRef.current = true;
    setPending(true);
    setOutcome(null);
    void signDirect(machine, rows, choice).finally(() => {
      pendingRef.current = false;
      setPending(false);
    });
  };
  const editedMachine = editing === null ? undefined : data?.machines.find((m) => m.uuid === editing.machine);

  const failure = sourceErrors?.['allowed'];
  const needle = search.trim().toLowerCase();
  const machines = useMemo(() => data?.machines ?? [], [data]);
  const shown = useMemo(() => machines.map((m) => ({ machine: m, rows: m.entries.filter((e) => matches(needle, e)) })), [machines, needle]);
  const shownEntries = shown.reduce((n, s) => n + s.rows.length, 0);
  // The tab of the user, else the first machine that holds entries (the others are one click away), else the first.
  const active = shown.find((s) => s.machine.uuid === chosen)?.machine.uuid ?? (shown.find((s) => s.machine.entries.length > 0) ?? shown[0])?.machine.uuid;

  return (
    <VerticalStack as="section" gap="gap-3" ariaLabel="Allowed commands">
      {failure !== undefined && <SourceFailureNotice source="allowed" error={failure} onRefresh={onRefresh === undefined ? undefined : () => onRefresh()} />}
      {data !== undefined && needle !== '' ? <Notice variant="default" label={`${shownEntries} of ${data.entryCount} entries shown`} /> : null}

      {outcome !== null ? (
        <VerticalStack gap="gap-0" role="group" ariaLabel="Last change">
          <Notice variant={outcome.tone} label={outcome.text} />
        </VerticalStack>
      ) : null}

      {pending ? (
        <HorizontalStack gap="gap-2" align="items-center">
          <Text size="sm" text="Waiting for the extension..." />
          <ButtonAction label="Cancel" variant="secondary" size="sm" disabled={!canCancel} onClick={cancelPendingExtensionAsks} />
        </HorizontalStack>
      ) : null}

      {data !== undefined ? (
        <>
          {data.warnings.map((w) => (
            <Notice key={w} variant="warning" label={w} />
          ))}
          {shown.length > 0 && active !== undefined ? (
            <Tabs
              value={active}
              onChange={setChosen}
              tabs={shown.map(({ machine, rows }) => ({
                key: machine.uuid,
                label: labelOf(machine, rows.length),
                children: (
                  <AllowedMachineBlock
                    machine={machine}
                    rows={rows}
                    needle={needle}
                    sortCol={sortCol}
                    sortDir={sortDir}
                    onSortColChange={setSortCol}
                    onSortDirChange={setSortDir}
                    refreshing={refreshing}
                    onEdit={(action, chosenRows, choice) => begin(machine, action, chosenRows, choice)}
                    pending={pending}
                    onNotice={onEdited}
                  />
                ),
              }))}
            />
          ) : null}
        </>
      ) : loading ? (
        <Notice variant="default" label="Loading..." />
      ) : failure === undefined ? (
        <Notice variant="danger" label={NOT_READ} />
      ) : null}
      {editing !== null && editedMachine !== undefined && editing.rows.length > 0 ? (
        <AllowedEditDialog
          key={`${editing.action}:${editing.rows.map((r) => r.key).join('|')}:${editing.choice?.kind ?? ''}:${editing.choice?.customText ?? ''}`}
          {...(editing.choice !== undefined ? { initialChoice: editing.choice } : {})}
          {...(editing.failure !== undefined ? { failure: editing.failure } : {})}
          machine={editedMachine}
          rows={editing.rows}
          action={editing.action}
          api={api.current as AllowApi}
          saferMode={safer.on}
          onClose={() => setEditing(null)}
          onDone={(done) => {
            setEditing(null);
            onEdited(done);
          }}
        />
      ) : null}
    </VerticalStack>
  );
}
