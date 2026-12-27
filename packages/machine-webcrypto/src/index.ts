export { decodeBase64urlAny, decodeBase64urlStrict, encodeBase64url } from './base64url.js';
export { canonicalize, signingInput, type Json } from './canonical.js';
export { keyId, tryKeyId } from './keys.js';
export { isBodySigner, signBody, verifyBody, type AdminSigner, type BodySigner, type SignedBody } from './signed.js';
export { MAX_ITERATIONS, MIN_ITERATIONS, adminKeyHint, unlockAdminKey, type UnlockedAdminKey } from './adminKey.js';
export {
  DOCUMENT_DOMAIN_V2,
  DOCUMENT_KINDS,
  DOCUMENT_RETENTION_SECONDS,
  MAX_DOCUMENT_BYTES,
  POLICY_DOMAIN,
  REGISTRATION_DOMAIN,
  REVOCATION_DOMAIN,
  SHELLS,
  assertPolicyBody,
  assertPolicyWindow,
  POLICY_MAX_WINDOW_SECONDS,
  assertRegistrationBody,
  assertRevocationBody,
  buildDocument,
  commandTextProblem,
  documentId,
  documentSealContext,
  pairSecretDocumentContext,
  sealedPolicyDocument,
  signPolicy,
  signRegistration,
  signRevocation,
} from './documents.js';
export { POLICY_READ_DOMAIN, POLICY_READ_LIFETIME_SECONDS, newPolicyReadBody, signPolicyRead, type PolicyReadBody } from './policyRead.js';
export { OP_DEFAULT_WINDOW_SECONDS, OP_MAX_BYTES, OP_MAX_ITEMS, OP_MAX_WINDOW_SECONDS, POLICY_OP_DOMAIN, POLICY_OP_LEVEL, POLICY_OP_VERSION, assertPolicyOpBody, assertSignedPolicyOpSize, buildPolicyOp, newOpId, policyOpDigest, signPolicyOp, type BuildPolicyOpInput, type OpItem, type PolicyOpBody, type SignedPolicyOp } from './policyOp.js';
export { REQUESTS_LIST_DOMAIN, REQUESTS_LIST_LIFETIME_SECONDS, REQUESTS_LIST_MAX_LIMIT, newRequestsListBody, signRequestsList, type RequestsListBody } from './requestsList.js';
export { DEFAULT_APPLY_WINDOW_SECONDS, POLICY_MAX_ENTRIES_PER_LIST, entryCapOf, listCapMessage, entryFromText, nextPolicyBody, nextPolicyBodyMany, nextPolicyBodyRemoveMany, nextPolicyBodyRenewMany, nextPolicyBodyPruneExpired, type PolicyPrune, type EditContext, type EntryRef, type PolicyChange, type PolicyEdit, type PolicyEditEntries, type PolicyEditMany } from './policyEdit.js';
export { withAddedAliases } from './policyEdit.js';
export { effectiveTable, newProposals, proposalConflictMessage, proposalConflicts, usedProposals, type ProposalConflict } from '@wadeck-app/machine-core/src/aliasProposal.js';
export { candidacyCode, finalCode, formatFinalCode, formatVerificationCode } from './sas.js';
export { ed25519PublicToX25519, sealTo } from './seal.js';
export {
  buildApproval,
  approvalSealContext,
  importCandidateSealContext,
  pairSecretContext,
  type ApprovalCandidate,
  type ApprovalMachine,
  type BuildApprovalInput,
  type BuiltApproval,
  type CandidateImport,
  type SealContextParts,
  type SealedApproval,
} from './approvalBuilder.js';
export { PAIR_SECRET_V2_DOMAIN, derivePairSecretFromSignature, type PairMember } from './pairSecret.js';
export {
  MAX_NOTICE_RECIPIENTS,
  NOTICE_RECIPIENTS_DOMAIN,
  assertNoticeRecipientsBody,
  nextNoticeRecipientsBody,
  sealedNoticeRecipientsDocument,
  signNoticeRecipients,
  type NoticeRecipientsBody,
  type SignedNoticeRecipients,
} from './noticeRecipients.js';
export { MAX_VALID_DAYS, NO_EXPIRY_SECONDS, hasNoExpiry, registrationValidTo } from './validity.js';
export { MAX_LIFETIME_SECONDS, MAX_TIMES, describeLimits, limitsEqual, parseLifetime, type LifetimeInput, type LifetimeLimits } from '@wadeck-app/machine-core/src/lifetime.js';
export { MAX_READ_ONLY_TEXT, READ_ONLY_COMMANDS, SECRET_NAME_MARKERS, classifyReadOnly, type ReadOnlyRule, type ReadOnlyVerdict } from '@wadeck-app/machine-core/src/readOnly.js';
export { proposeGenericEntry, type GenericParam, type GenericProposal } from '@wadeck-app/machine-core/src/genericReadOnly.js';
export { buildDistribution, selfRegistrationDocument, type BuildDistributionInput, type BuiltDistribution, type DistributionBuildFailure } from './distributionBuilder.js';
export { approveWith, distributeWith, NO_OPERATIONS_MESSAGE, type ApprovalRequest, type DistributionRequest, type SignerOperations } from './operationSigner.js';
export { buildRevocation, type BuildRevocationInput, type BuiltRevocation, type RevocationBuildFailure } from './revocationBuilder.js';
export { machineNameProblem, normalizeMachineName, type MachineEntry, type NormalizedName } from './reference.js';
export { buildRenamedRegistration, buildRenamedSelfRegistration, type RenameFailure, type RenameRegistrationInput, type RenameResult, type RenameSelfInput } from './renameRegistration.js';
export {
  ALIASES_DOMAIN,
  MAX_ALIASES,
  assertAliasesBody,
  planAliasChange,
  signAliases,
  type AliasChange,
  type AliasChangeFailure,
  type AliasChangeInput,
  type AliasChangeResult,
  type AliasEntry,
  type AliasesBody,
  type SignedAliases,
} from './aliases.js';
export { buildRename, buildRenameSelf, type BuildRenameInput, type BuildRenameSelfInput, type BuiltRename, type RenameBuildFailure } from './renameBuilder.js';
export { buildNoticeRecipients, type BuildNoticeRecipientsInput, type BuiltNoticeRecipients, type NoticeRecipientsBuildFailure } from './noticeRecipientsBuilder.js';
export { buildAliases, type AliasesBuildFailure, type BuildAliasesInput, type BuiltAliases } from './aliasesBuilder.js';
export { INPUT_DEFAULT_MAX_BYTES, describeInput, type InputDeclaration } from '@wadeck-app/machine-core/src/inputDeclaration.js';
export { describePlaceholder, splitTypedText, type PlaceholderDescription, type TextSegment } from '@wadeck-app/machine-core/src/placeholderText.js';
export { CLOCK_BOUND_DOMAINS, DOMAINS_BEFORE_THE_LIST, OPERATION_KINDS, SIGNER_DOMAINS, isSignerDomain, type OperationKind, type SignerDomain, type SummaryDomain } from './signer/domains.js';
export {
  KEEP_CHOICES,
  MAX_DISTRIBUTE_BYTES,
  MAX_DISTRIBUTE_PEERS,
  MAX_BODY_BYTES,
  MAX_KEY_FILE_CHARS,
  MAX_LABEL_LENGTH,
  MESSAGE_TYPES,
  SIGNER_PROTOCOL_VERSION,
  parsePageMessage,
  REFUSAL_CODES,
  SIGN_REFUSAL_CODES,
  refusalReply,
  type ApproveCandidacyPageMessage,
  type DistributePageMessage,
  type KeepChoice,
  type MachineIdentityInput,
  type LockPageMessage,
  type MessageRefusal,
  type MessageType,
  type PageMessage,
  type PairPageMessage,
  type ParsedMessage,
  type RefusalCode,
  type SetKeepUnlockedPageMessage,
  type SignPageMessage,
  type SignRefusalCode,
  type SignReply,
  type StatusPageMessage,
  type StatusReply,
} from './signer/messages.js';
export { assertBodyForDomain } from './signer/bodies.js';
export { summarize, type LineKind, type PolicyBaselineInfo, type Summary, type SummaryLine, type SummaryOptions, type SummaryPlaceholder, type SummarySegment } from './signer/summary.js';
export { DOMAIN_RULES, decide, decideKeepChange, type DomainRule, type KeepChangeDecision, type SignDecision } from './signer/decide.js';
export {
  DEFAULT_KEEP,
  EXTENSION_DEFAULT_KEEP,
  KEEP_PRESETS,
  MAX_CUSTOM_DURATIONS,
  MAX_CUSTOM_MINUTES,
  MIN_CUSTOM_MINUTES,
  formatCountdown,
  keepChoices,
  keepMs,
  longestKeepMs,
  parseCustomMinutes,
  parseKeep,
  type CustomMinutesResult,
  type KeepOption,
  type KeepSetting,
} from './signer/keepTiming.js';
export { createKeyHolder, type HeldKey, type HolderClock, type HolderSnapshot, type KeyHolder, type KeyHolderDeps } from './signer/keyHolder.js';
export { WARN_BELOW_MS, KEY_TIME_CHARS, formatKeyTime, isWarning, msUntilNextChange, spokenCountdown } from './signer/keyChipTime.js';
export { prepareSign, type PreparedSign } from './signer/prepare.js';
export { executeOperation, prepareOperation, type ApproveCandidacyReply, type DistributeReply, type OperationOptions, type OperationReply, type PreparedOperation } from './signer/operations.js';
export { EXTENSION_ID, EXTENSION_PUBLIC_KEY, extensionIdFromPublicKey } from './signer/extensionId.js';
export { formatExtensionVersion, manifestVersionOf, parseExtensionVersion, type ExtensionVersion } from './signer/extensionVersion.js';
export { OperationReplyError, readApprovalReply, readDistributionReply } from './signer/operationReplies.js';
export { COMMAND_CHARS, MAX_VISIBLE_COMMANDS, executeMany, prepareMany, type BaselineChoice, type ManyOptions, type ManyView, type PreparedMany } from './signer/many.js';
export { MAX_MANY_BYTES, MAX_MANY_ITEMS, SIGNER_PROTOCOL_VERSION_MANY, type ManyItem, type ManyResult, type ManySealItem, type ManySignItem, type SignManyPageMessage, type SignManyReply } from './signer/messages.js';
export { POLICY_OP_ALLOW_VERSION, isWideningItem, type PolicyOpReadOptions } from './policyOp.js';
