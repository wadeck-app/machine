import { createRegistry } from '@wadeck-app/dsl-renderer';
import type { ComponentRegistryEntry } from '@wadeck-app/dsl-renderer';
import { ActivityLogEntry, AddMachineEntry, AdminKeyChipEntry, ExtensionStatusEntry, AllowedListEntry, CandidaciesTableEntry, FinalCodeDisplayEntry, MachinesTableEntry, NetworksPanelEntry, NoticeRecipientsPanelEntry, PageInfoTipEntry, PassphraseSignerEntry, RequestsOverviewEntry } from './generated/entries.js';

export { ActivityLog } from './components/ActivityLog.js'; // run-log
export type { ActivityLogProps, ActivityPageData, ActivityRowData } from './components/ActivityLog.js'; // run-log
export { AddMachine } from './components/AddMachinePanel.js';
export { AddMachinePanel } from './components/AddMachineFlow.js';
export type { AddMachinePanelProps } from './components/AddMachineFlow.js';
export { AdminKeyChip } from './components/AdminKeyChip.js';
export { ExtensionStatus } from './components/ExtensionStatus.js';
export { PageInfoTip } from './components/PageInfoTip.js';
export { AllowedList } from './components/AllowedList.js';
export type { AllowedListProps, AllowedPageData } from './components/AllowedList.js';
export type { HeldRequestRow, PendingRequestRow, AllowSetItem } from './components/requestRows.js';
export { CandidaciesTable } from './components/CandidaciesTable.js';
export type { CandidaciesTableProps, CandidacyTableRow } from './components/CandidaciesTable.js';
export { MachinesTable } from './components/MachinesTable.js';
export type { MachineTableRow, MachinesTableProps } from './components/MachinesTable.js';
export { PortError, STATUS_TIMEOUT_MS, detectVia, type Detection, type DetectState, type ExtensionPort, type PortFailureCode, type SendOptions } from './lib/signer/port.js';
export { createChromePort, type ChromeLike } from './lib/signer/chromePort.js';
export { createFakeExtensionPort, generateFakeKey, type FakeBehavior, type FakeExtension, type FakeKey, type PopupDecision, type UnlockOutcome } from './lib/signer/fakePort.js';
export { NOTHING_SIGNED, REFUSAL_WORDS, SIGN_TIMEOUT_MS, SignerError, cancelPendingExtensionAsks, hasPendingExtensionAsks, subscribePendingExtensionAsks, createExtensionBodySigner, withSigner, type SignerErrorCode, type SignerIdentity } from './lib/signer/bodySigner.js';
export { SCENARIO_GLOBAL, SETTING_KEY, signerRoute, type RouteSnapshot, type ScenarioSigner } from './lib/signer/signerRoute.js';
export { BUILD_SCRIPT, installSteps, pairSteps, type InstallInfo, type InstallStep } from './lib/signer/guide.js';
export { PAIR_TIMEOUT_MS, pairExtension } from './lib/signer/pairing.js';
export { ConfirmSignModal } from './components/ConfirmSignModal.js';
export type { ConfirmSignModalProps } from './components/ConfirmSignModal.js';

export { FinalCodeDisplay } from './components/FinalCodeDisplay.js';
export type { FinalCodeDisplayProps } from './components/FinalCodeDisplay.js';
export { NetworksPanel } from './components/NetworksPanel.js'; // MACH-197
export type { NetworksPanelProps } from './components/NetworksPanel.js';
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
  return Object.values(createRegistry([ActivityLogEntry, AddMachineEntry, AdminKeyChipEntry, ExtensionStatusEntry, AllowedListEntry, CandidaciesTableEntry, FinalCodeDisplayEntry, MachinesTableEntry, NetworksPanelEntry, NoticeRecipientsPanelEntry, PageInfoTipEntry, PassphraseSignerEntry, RequestsOverviewEntry]));
}
