import type { SignedRegistration } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import type { AliasesContext } from '../../../../dsl-lib-machine/src/lib/aliasesFlow.js';
import type { ApproveContext } from '../../../../dsl-lib-machine/src/lib/approveFlow.js';
import type { RenameContext } from '../../../../dsl-lib-machine/src/lib/renameFlow.js';
import type { AliasesApplyAnswer as RealAliasesApplyAnswer, AliasesContextOk } from '../../../../machine-cli/src/aliasesFromPage.js';
import type { RenameApplyAnswer as RealRenameApplyAnswer, RenameContextOk } from '../../../../machine-cli/src/renameFromPage.js';
import type { AliasesApplyAnswer, AliasesContextAnswer, RenameApplyAnswer, RenameContextAnswer } from '../../commons/machinesActionsState.js';
import type { DeliveryMachine as PageDeliveryMachine } from '../../../../dsl-lib-machine/src/lib/approvalResult.js';
import type { AdminLoginState } from '../../../../dsl-lib-machine/src/lib/adminLoginFlow.js';
import type { AdminLoginAnswer } from '../../../../machine-cli/src/adminLoginFromPage.js';
import type { ApproveDistributeAnswer } from '../../../../machine-cli/src/approveDistribute.js';
import type { DeliveryMachine } from '../../../../machine-cli/src/deliveryMachines.js';
import type { RetryDeliveryAnswer } from '../../../../machine-cli/src/deliveryRetry.js';
import type { PolicyReadPageAnswer } from '../../../../machine-cli/src/policyReadViaDaemon.js';
import type { RecordedApproval } from '../approvalCodes.js';
import type { NetworkPeer, NetworkRow, SwitchResult } from '../networks.js';
import type { ReachabilityPeer } from '../networksRoute.js';
import type { CandidacyListView, SealedApprovalBody } from '../candidacies.js';
import type { TimelineStepRow as RealTimelineStepRow } from '../candidacyTimeline.js';
import type { ErrorBody as RealErrorBody } from '../errorBody.js';
import type { RefreshResult } from '../extensionRefresh.js';
import type {
  ApprovalCodeRequest,
  ApprovalReminder,
  ApproveContextAnswer,
  ApproveRequest,
  CandidacyRow,
  CandidacyView,
  DeliveryMachineWire,
  DistributeAnswer,
  RetryDeliveryAnswerWire,
  RetryDeliveryRequest,
  ErrorBody,
  NetworkPeerWire,
  NetworkReachabilityWire,
  NetworkWire,
  SwitchNetworkAnswer,
  ExtensionRefreshAnswer,
  PolicyReadAnswerWire,
  SignedRegistrationWire,
  TimelineStepRow,
} from '../../commons/routeContracts.js';

// The wire contracts of src/commons/routeContracts.ts are re-declared (they must not import a Node module). This file is the guard against drift: it is checked by
// `npm run typecheck`, not by the test runner. `Same<A, B>` is true when each type is assignable to the other; `Into<A, B>` when A is assignable to B (used where the
// wire type is deliberately looser than the real one: an opaque signed document, a union of codes read as text). A drift makes `Is<...>` a type error on that line.

type Is<T extends true> = T;
type Into<A, B> = [A] extends [B] ? true : false;
type Same<A, B> = Into<A, B> extends true ? Into<B, A> : false;

export type Checks = [
  Is<Same<CandidacyView, CandidacyListView>>,
  // `candidacyRow` of the backend index.ts is not exported: its return type is `CandidacyListView & {...}`; the row keys are also compared at runtime on the real route (seeds.test.ts).
  Is<Same<CandidacyRow, CandidacyListView & { ageText: string; bindingText: string; statusText: string; canDecide: boolean; canApprove: boolean }>>,
  Is<Same<TimelineStepRow, RealTimelineStepRow>>,
  Is<Same<ErrorBody, RealErrorBody>>,
  Is<Same<ExtensionRefreshAnswer, RefreshResult>>,
  Is<Same<ApprovalReminder, Pick<RecordedApproval, 'uuid' | 'name' | 'code'> & { ageText: string }>>,
  Is<Same<ApprovalCodeRequest, Pick<RecordedApproval, 'uuid' | 'name' | 'code'>>>,
  Is<Same<ApproveRequest['approval'], SealedApprovalBody>>,
  Is<Same<SignedRegistrationWire, SignedRegistration>>,
  // The context the page consumes (dsl-lib-machine) is what the wire promises, and the wire is not looser except for the opaque list of notice recipients.
  Is<Into<ApproveContext, ApproveContextAnswer>>,
  Is<Into<Omit<ApproveContextAnswer, 'noticeRecipients' | 'aliases'>, Omit<ApproveContext, 'noticeRecipients' | 'aliases'>>>,
  Is<Into<DeliveryMachine, DeliveryMachineWire>>,
  Is<Into<PageDeliveryMachine, DeliveryMachineWire>>,
  Is<Into<DeliveryMachineWire, PageDeliveryMachine>>,
  Is<Into<Extract<ApproveDistributeAnswer, { ok: true }>, DistributeAnswer>>,
  // The retry answers the shape of the delivery it finishes plus the optional `stillOffline` (#279): the page reads one type for both, and the wire promises exactly what the daemon answers.
  Is<Into<Extract<ApproveDistributeAnswer, { ok: true }>, Extract<RetryDeliveryAnswer, { ok: true }>>>,
  Is<Into<Extract<RetryDeliveryAnswer, { ok: true }>, RetryDeliveryAnswerWire>>,
  Is<Into<Extract<RetryDeliveryAnswer, { ok: true }>, DistributeAnswer>>,
  Is<Same<RetryDeliveryRequest, { uuid: string }>>,
  // The relay login started from the page: what the page reads is exactly what the daemon answers when it does not refuse (a refusal is an HTTP error).
  Is<Same<AdminLoginState, Extract<AdminLoginAnswer, { ok: true }>>>,
  // Rename and network aliases: what the mock serves is what the page consumes, and the wire is what the daemon answers (the opaque list of notice recipients aside).
  Is<Into<Omit<RenameContextAnswer, 'noticeRecipients'>, Omit<RenameContext, 'noticeRecipients'>>>,
  Is<Into<Omit<RenameContextOk, 'noticeRecipients'>, Omit<RenameContextAnswer, 'noticeRecipients'>>>,
  Is<Into<AliasesContextAnswer, AliasesContext>>,
  Is<Into<AliasesContextOk, AliasesContextAnswer>>,
  Is<Into<RenameApplyAnswer, DistributeAnswer>>,
  Is<Into<Omit<Extract<RealRenameApplyAnswer, { ok: true }>, 'report'>, Omit<RenameApplyAnswer, 'report'>>>,
  Is<Into<Omit<Extract<RealAliasesApplyAnswer, { ok: true }>, 'report'>, Omit<AliasesApplyAnswer, 'report'>>>,
  // MACH-174: what the daemon answers to the page for a read of a policy is what the scenarios (and the page) parse.
  Is<Into<Extract<PolicyReadPageAnswer, { ok: true }>, PolicyReadAnswerWire>>,
  // MACH-197: the networks the backend reads and the switch it answers are what the page and the scenarios carry (the peer name comes from the daemon, hence the Omit).
  Is<Same<Omit<NetworkWire, 'peers'>, Omit<NetworkRow, 'peers'>>>,
  Is<Same<Omit<NetworkPeerWire, 'name'>, NetworkPeer>>,
  Is<Same<NetworkReachabilityWire, ReachabilityPeer>>,
  Is<Same<SwitchNetworkAnswer, { ok: true } & SwitchResult & { switchedAt: number }>>,
];

describe('route contracts', () => {
  it('are proved against the real types by `npm run typecheck` (this file has no runtime assertion of its own)', () => {
    const checks: Checks | undefined = undefined;
    expect(checks).toBeUndefined();
  });
});
