import { buildApproval, type BuildApprovalInput, type BuiltApproval } from './approvalBuilder.js';
import { buildDistribution, type BuildDistributionInput, type BuiltDistribution } from './distributionBuilder.js';
import { isBodySigner, type AdminSigner } from './signed.js';

// The two operations that derive pair secrets from the admin key (approve a candidacy, distribute a machine). With the unlocked key of the page they run here
// (`buildApproval`, `buildDistribution`); with the signer extension they run INSIDE the extension: the pair secrets never leave it except sealed in documents, and the
// extension shows what will be approved or distributed before one click (spec browser-signer-extension.md section 17.2, E4). The flows call `approveWith` and
// `distributeWith` and do not know which one answers.

/** What a page proposes to approve: the inputs of `buildApproval` without the key. The extension uses its own clock for `now` and refuses `validForDays`. */
export type ApprovalRequest = Omit<BuildApprovalInput, 'adminPrivateKey'>;
/** What a page proposes to distribute: the inputs of `buildDistribution` without the key. The extension uses its own clock for `now`. */
export type DistributionRequest = Omit<BuildDistributionInput, 'adminPrivateKey'>;

export interface SignerOperations {
  approveCandidacy(request: ApprovalRequest): Promise<BuiltApproval>;
  distribute(request: DistributionRequest): Promise<BuiltDistribution>;
}

export const NO_OPERATIONS_MESSAGE =
  'this signer cannot approve a candidacy or distribute a machine (it signs single documents only): update the Machine signer extension, or turn off signing only with the extension to type the passphrase in the page. Nothing was signed';

export async function approveWith(signer: AdminSigner, request: ApprovalRequest): Promise<BuiltApproval> {
  if (!isBodySigner(signer)) {
    return buildApproval({ ...request, adminPrivateKey: signer });
  }
  if (signer.operations === undefined) {
    throw new Error(NO_OPERATIONS_MESSAGE);
  }
  return signer.operations.approveCandidacy(request);
}

export async function distributeWith(signer: AdminSigner, request: DistributionRequest): Promise<BuiltDistribution> {
  if (!isBodySigner(signer)) {
    return buildDistribution({ ...request, adminPrivateKey: signer });
  }
  if (signer.operations === undefined) {
    throw new Error(NO_OPERATIONS_MESSAGE);
  }
  return signer.operations.distribute(request);
}
