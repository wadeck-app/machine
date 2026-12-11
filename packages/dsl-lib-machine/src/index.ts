import { createRegistry } from '@wadeck-app/dsl-renderer';
import type { ComponentRegistryEntry } from '@wadeck-app/dsl-renderer';
import { ActivityLogEntry, AddMachineEntry, AdminKeyChipEntry, ExtensionStatusEntry, AllowedListEntry, AllowRequestsTableEntry, CandidaciesTableEntry, FinalCodeDisplayEntry, HeldRequestsEntry, MachinesTableEntry, NoticeRecipientsPanelEntry, PageInfoTipEntry, PassphraseSignerEntry, RequestsOverviewEntry } from './generated/entries.js';

export { ActivityLog } from './components/ActivityLog.js'; // run-log
export type { ActivityLogProps, ActivityPageData, ActivityRowData } from './components/ActivityLog.js'; // run-log
export { AddMachine, AddMachinePanel } from './components/AddMachinePanel.js';
export type { AddMachinePanelProps } from './components/AddMachinePanel.js';
export { AdminKeyChip } from './components/AdminKeyChip.js';
export { ExtensionStatus } from './components/ExtensionStatus.js';
export { PageInfoTip } from './components/PageInfoTip.js';
export { AllowedList } from './components/AllowedList.js';
export type { AllowedListProps, AllowedPageData } from './components/AllowedList.js';
export { AllowRequestsTable } from './components/AllowRequestsTable.js';
export type { AllowRequestsTableProps, PendingRequestRow } from './components/AllowRequestsTable.js';
export { CandidaciesTable } from './components/CandidaciesTable.js';
export type { CandidaciesTableProps, CandidacyTableRow } from './components/CandidaciesTable.js';
export { MachinesTable } from './components/MachinesTable.js';
export type { MachineTableRow, MachinesTableProps } from './components/MachinesTable.js';
export * from './lib/signer/index.js';
export { ConfirmSignModal } from './components/ConfirmSignModal.js';
export type { ConfirmSignModalProps } from './components/ConfirmSignModal.js';

export { FinalCodeDisplay } from './components/FinalCodeDisplay.js';
export type { FinalCodeDisplayProps } from './components/FinalCodeDisplay.js';
export { HeldRequests } from './components/HeldRequests.js';
export type { HeldRequestRow, HeldRequestsProps } from './components/HeldRequests.js';
export { NoticeRecipientsPanel } from './components/NoticeRecipientsPanel.js';
export type { NoticeRecipientsPanelProps } from './components/NoticeRecipientsPanel.js';
export { PassphraseSigner } from './components/PassphraseSigner.js';
export type { PassphraseSignerProps } from './components/PassphraseSigner.js';
export { RequestsOverview } from './components/RequestsOverview.js';
export type { RequestsOverviewProps } from './components/RequestsOverview.js';

/**
 * The registry entries the library ships. The names are the types the views use, prefixed by the host with the module id
 * (`machine:CandidaciesTable`).
 */
export function createMachineLibEntries(): ComponentRegistryEntry[] {
  return Object.values(createRegistry([ActivityLogEntry, AddMachineEntry, AdminKeyChipEntry, ExtensionStatusEntry, AllowedListEntry, AllowRequestsTableEntry, CandidaciesTableEntry, FinalCodeDisplayEntry, HeldRequestsEntry, MachinesTableEntry, NoticeRecipientsPanelEntry, PageInfoTipEntry, PassphraseSignerEntry, RequestsOverviewEntry]));
}
