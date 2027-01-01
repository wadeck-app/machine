import { approveWith, distributeWith } from '@wadeck-app/machine-webcrypto';
import type { SignedAliases, SignedNoticeRecipients, SignedRegistration } from '@wadeck-app/machine-core';
import { LOCAL_MODE_NOTICE } from './policyModeNotice.js';
import { stagedApi, withFailureReport } from './adminFailure.js';
import { assertPinnedKey, trackSigning, withKeyOnce, type AllowApi } from './allowFlow.js';
import { dedupeReport, type DeliveryMachine } from './approvalResult.js';
import { canRetryFromPage, isWaiting, type DistributionLike } from './deliveryOutcome.js';
import { postDeliveryRetry, readDeliveryAnswer, type DeliveryAnswer } from './deliveryRetry.js';
import { proveCandidacy } from './candidacyProof.js';

// Approve from the page without React (admin-ui.md, "Approve from the page"; threat-model.md). What `machine admin approve <id>` does, with the admin
// passphrase and the unlocked key living ONLY in this page and for ONE approval:
//
//   1. context  (sensitive GET, after the PIN): the admin machine, the pinned admin key, whether the candidate is already trusted, the registrations of the
//      other peers and the stored list of notice recipients.
//   2. checks   (no secret): the candidacy code recomputed from the key and random as received (T-05, rule 5), the problems the list reported, a key change
//      the daemon would refuse. Everything that can be refused is refused BEFORE the passphrase is asked.
//   3. sign     (passphrase): the encrypted key file is read (sensitive GET), unlocked as a NON-EXTRACTABLE key, used for the approval, the import for the
//      admin machine and the documents for the other peers, and LOCKED again before anything is posted. No unlock window (no adminKeyHolder): the
//      passphrase is a parameter of `signAndApprove` only, never stored, logged or put in an error, and nothing posted can carry it.
//   4. post     (sensitive POST): the approval and the import, then, once the relay holds the approval, the documents for the other peers. A failed delivery
//      never undoes the approval: it is reported with the exact command that finishes the job.

const MODULE_API = '/candidacies';
const INTRODUCTION_API = '/introduction/candidates';

/** The route that takes the approval: the relay candidacy list, or the machine that joined through the acceptance window of this machine. */
const approvePath = (row: ApproveRow): string => `${row.source === 'introduction' ? INTRODUCTION_API : MODULE_API}/${encodeURIComponent(row.id)}/approve`;

/** One row of the Candidacies list, as the module backend answers it (only what the approval reads). */
export type ApproveRow = {
  id: string;
  name: string;
  hostname: string;
  uuid: string | undefined;
  observedIp: string;
  identityPublicKey: string | undefined;
  random: string | undefined;
  /** The candidacy code the backend recomputed: only cross-checked here, never shown. */
  code: string | undefined;
  /** Approving replaces a uuid binding to ANOTHER token at the relay. */
  rebind: boolean;
  boundTokenLabel?: string | undefined;
  bindingNote?: string | undefined;
  /** The allow list the candidate says it chose (decision 135, unsigned): "local" gets a notice before signing. Absent: not declared. */
  policyMode?: 'admin' | 'local' | undefined;
  /** Why this candidacy must not be approved (it can still be rejected). */
  problems: string[];
  /** `introduction`: a machine that joined through the acceptance window of this machine ("Add a machine"), not a relay candidacy. Absent: the relay. */
  source?: 'introduction';
};

/** The answer of the daemon command `approveContext`, served by `GET /approve-context/:uuid`. */
export interface ApproveContext {
  ok: true;
  adminMachine: { uuid: string; name: string; identityPublicKey: string };
  adminPublicKey: string;
  adminKeyId: string;
  candidate: { trusted: boolean; name?: string; identityPublicKey?: string; revokedSerial?: number };
  others: SignedRegistration[];
  noticeRecipients: SignedNoticeRecipients | null;
  /** The admin-signed network aliases stored on the admin machine (decision 116), or null when none: sealed as they are to the new machine, never created or changed here. */
  aliases: SignedAliases | null;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const unexpected = (what: string): Error =>
  new Error(`the module backend sent an unexpected answer for ${what}: the page and the module are not the same version: update the machine module (\`app-core-cli update\`) and reload the page`);

function asContext(raw: unknown): ApproveContext {
  if (!isObject(raw) || raw['ok'] !== true || !isObject(raw['adminMachine']) || typeof raw['adminMachine']['uuid'] !== 'string' || typeof raw['adminMachine']['name'] !== 'string' || typeof raw['adminMachine']['identityPublicKey'] !== 'string') {
    throw unexpected('the approval context');
  }
  if (typeof raw['adminPublicKey'] !== 'string' || typeof raw['adminKeyId'] !== 'string' || !isObject(raw['candidate']) || typeof raw['candidate']['trusted'] !== 'boolean') {
    throw unexpected('the approval context');
  }
  // `others` and `noticeRecipients` came with the distribution of lot 5: an older backend or daemon does not send them, and without them the other peers would never be told.
  if (!Array.isArray(raw['others']) || !raw['others'].every((r) => isObject(r) && isObject(r['body']) && typeof r['signature'] === 'string') || !('noticeRecipients' in raw)) {
    throw unexpected('the approval context (the peers to inform are missing: an older module or daemon would leave them uninformed)');
  }
  // `aliases` came with decision 116 (D-alias-on-approval): without it the new machine would silently never receive the network aliases.
  if (!('aliases' in raw) || (raw['aliases'] !== null && !(isObject(raw['aliases']) && isObject(raw['aliases']['body']) && typeof raw['aliases']['signature'] === 'string'))) {
    throw unexpected('the approval context (the network aliases are missing: an older module or daemon would leave the new machine without them)');
  }
  return raw as unknown as ApproveContext;
}

/** The PIN first (so it is asked before anything is shown), then the context of the candidate. */
export async function loadApproveContext(api: AllowApi, row: ApproveRow): Promise<ApproveContext> {
  if (row.uuid === undefined) {
    throw new Error('this candidacy carries no uuid (the list says why): it cannot be approved from the page. Reject it, and ask the candidate to run `machine join --resume`');
  }
  await api.elevate();
  return asContext(await api.get(`/approve-context/${encodeURIComponent(row.uuid)}`));
}

export interface Approvable {
  /** The security code, recomputed here from the keys held here: shown for the human to compare with the candidate screen. */
  finalCode: string;
  /** What the person must know before signing (a machine revoked earlier, a rebind of the relay binding). */
  warnings: string[];
  /** The machines that will be told about the new one (the other trusted peers). */
  peersToInform: Array<{ uuid: string; name: string }>;
  /** The candidate is the admin machine itself (the first machine of a network). */
  selfApproval: boolean;
  /** The machine was revoked here earlier, so it was enrolled before: its admin key is already pinned, it prints no security code and there is nothing to compare. */
  noCode: boolean;
}

/** Everything that needs no passphrase and can stop the approval. Throws a sentence naming the problem and the way out. */
export async function checkApprovable(row: ApproveRow, context: ApproveContext): Promise<Approvable> {
  if (row.problems.length > 0) {
    throw new Error(`this candidacy cannot be approved: ${row.problems.join('; ')}. Reject it, and ask the candidate to run \`machine join --resume\``);
  }
  if (row.uuid === undefined) {
    throw new Error('this candidacy carries no uuid (the list says why): it cannot be approved from the page. Reject it, and ask the candidate to run `machine join --resume`');
  }
  // T-05: the codes are recomputed HERE from the key and random as received; a mismatch with the list means the answer was altered on its way to the page.
  const proof = await proveCandidacy({ identityPublicKey: row.identityPublicKey, random: row.random, listedCode: row.code, adminPublicKey: context.adminPublicKey });
  const selfApproval = context.adminMachine.uuid === row.uuid;
  // The window of this machine admits a machine that is not part of the network: one that claims the uuid of this machine is a squatter, never "the first machine approving itself".
  if (row.source === 'introduction' && selfApproval) {
    throw new Error(`"${row.name}" claims the uuid of this machine (${row.uuid}) through the acceptance window: this machine is not a new machine. Nothing was signed; Reject it, and ask the person at the new machine to run \`machine join --via <address>\` with its own identity`);
  }
  if (context.candidate.trusted && context.candidate.identityPublicKey !== undefined && context.candidate.identityPublicKey !== row.identityPublicKey) {
    throw new Error(
      `"${context.candidate.name ?? row.name}" (${row.uuid}) is already trusted on this machine with another identity key, and this candidacy carries a different one: replacing a key needs the relay's binding information. Nothing was signed; run \`machine admin approve ${row.id}\` in a terminal, or reject the candidacy and revoke the old machine (\`machine admin revoke ${context.candidate.name ?? row.name}\`) first`,
    );
  }
  if (selfApproval && context.others.length > 0) {
    throw new Error(
      `this is the admin machine renewing its own registration, and ${context.others.length} other machine(s) must be told about the new one: the page does not do that yet. Nothing was signed; run \`machine admin approve ${row.id}\` in a terminal`,
    );
  }
  const warnings: string[] = [];
  if (context.candidate.revokedSerial !== undefined) {
    warnings.push(`This machine was REVOKED here earlier (serial ${context.candidate.revokedSerial}): approving it enrolls it again.`);
  }
  if (row.rebind) {
    // The relay's placeholder for a revoked token is not a label: it read as an error when quoted as one (UX review 6, 9).
    const which = row.boundTokenLabel === undefined ? 'another token (the relay did not say which)' : row.boundTokenLabel === '(revoked token)' ? 'a revoked token' : `the token labelled "${row.boundTokenLabel}"`;
    warnings.push(`The relay says this uuid is already bound to ${which}: approving replaces that binding.${row.bindingNote !== undefined ? ` Note: ${row.bindingNote}.` : ''}`);
  }
  // A candidate that manages its own allow list refuses what this machine signs for it: said before the passphrase, never a block (decision 68: it is the owner's right).
  if (row.policyMode === 'local') {
    warnings.push(LOCAL_MODE_NOTICE(row.name));
  }
  return { finalCode: proof.finalCode, warnings, peersToInform: context.others.map((r) => ({ uuid: r.body.uuid, name: r.body.name })), selfApproval, noCode: context.candidate.revokedSerial !== undefined };
}

export interface ApproveDistribution extends DistributionLike {
  /** `delivered`: every machine took its document or the relay inbox holds it for it. `partial`: the daemon delivered what it could and names the rest. `failed`: the daemon could not be asked. `none`: nobody to inform. */
  status: 'delivered' | 'partial' | 'failed' | 'none';
  /** The raw report in the words of the CLI (behind "Details"), without the lines it repeats; for `partial` and `failed` it names the exact retry command. */
  text: string;
  /** One entry per machine told: state, cause code, one short reason, one next action (empty when `none` or `failed`). */
  machines: DeliveryMachine[];
  /** The machines whose documents wait in the relay inbox (no direct connection when sent). */
  waiting: number;
}

export interface ApproveResult {
  /** The security code computed in this page: to compare with the one the candidate shows. */
  finalCode: string;
  message: string;
  distribution: ApproveDistribution;
  /**
   * Sends again what was not delivered, WITHOUT the passphrase (nothing is signed again): resolves with the new report. Present only when the delivery is `partial` or
   * `failed`. Rejects with the sentence of whoever refused (the daemon holds nothing to retry any more, no admin relay token ...).
   */
  retryDelivery?: () => Promise<ApproveDistribution>;
}

export interface ApproveHooks {
  /** The signatures are made and the key is locked: the one event that happens before the network. */
  onSigned?: () => void;
  /** The relay holds the approval (the decision went through). Receives the security code: the one moment to keep it (the relay purges the random of an approved candidacy). */
  onApproved?: (finalCode: string) => void;
}

/** The ONE sentence of the approval form about the validity: who trusts the new machine, and that it lasts until revoked. `informed`: the names of the other machines told. */
export function validitySentence(name: string, informed: string[]): string {
  const who = informed.length === 0 ? 'this machine will trust it' : `this machine and ${informed.join(', ')} will trust it`;
  return `Enrolls ${name} until you revoke it: ${who}.`;
}

/** `machine admin resend <uuid>`: finishes what a failed or partial delivery left. */
const retryCommand = (uuid: string): string => `machine admin resend ${uuid}`;

/**
 * Unlock the admin key with `passphrase` (once), sign the approval, the import for the admin machine and the documents for the other peers, lock the key, then post.
 * Throws with the actionable sentence of whoever refused (wrong passphrase, another key than the pinned one, the backend, the relay), before or at the approval; a
 * failure of the delivery AFTER the approval is part of the result, never a throw: the approval stands.
 */
export function signAndApprove(api: AllowApi, context: ApproveContext, row: ApproveRow, passphrase: string | null, now: number, hooks: ApproveHooks = {}): Promise<ApproveResult> {
  // A refusal before or at the approval (the checks, the key, the passphrase, the module) leaves ONE audit line (decision 125); the error is thrown again, with its note.
  return trackSigning(() => withFailureReport(api, { action: 'approve', target: { ...(row.uuid !== undefined ? { uuid: row.uuid } : {}), name: row.name } }, (at) => signAndApproveNow(stagedApi(api, at), context, row, passphrase, now, hooks)));
}

async function signAndApproveNow(api: AllowApi, context: ApproveContext, row: ApproveRow, passphrase: string | null, now: number, hooks: ApproveHooks): Promise<ApproveResult> {
  const checked = await checkApprovable(row, context);
  // `checkApprovable` proved these are present; the types do not know it.
  const uuid = row.uuid as string;
  const identityPublicKey = row.identityPublicKey as string;
  const random = row.random as string;

  // The key is never handed to a holder: the passphrase is asked again for the next approval. With the signer extension (setting ON) there is no key and no passphrase here:
  // the approval and the distribution run INSIDE the extension (E4), each behind a popup that shows its inputs, and only sealed material comes back.
  const { built, documents } = await withKeyOnce(api, passphrase, context, async (key) => {
    assertPinnedKey(key, context);
    const built = await approveWith(key.privateKey, {
      adminPublicKey: key.publicKey,
      adminKeyId: key.keyId,
      candidate: { uuid, name: row.name, identityPublicKey, random },
      adminMachine: context.adminMachine,
      now,
    });
    // Two paths to the same code (the proof of the checks, the builder): a difference is a bug or an alteration, never shown as a code to compare.
    if (built.finalCode !== checked.finalCode) {
      throw new Error('the security code computed while signing differs from the one computed before: nothing was sent. Reload the page; if it persists, reject this candidacy');
    }
    const documents = checked.selfApproval
      ? undefined
      : await distributeWith(key.privateKey, {
          adminPublicKey: key.publicKey,
          adminUuid: context.adminMachine.uuid,
          subject: built.registrations.candidate,
          others: context.others,
          noticeRecipients: context.noticeRecipients,
          aliases: context.aliases,
          now,
        });
    return { built, documents };
  });
  hooks.onSigned?.();

  const approved = await api.post(approvePath(row), { approval: built.approval, adminImport: built.adminImport });
  const message = isObject(approved) && typeof approved['message'] === 'string' ? approved['message'] : 'Candidacy approved';
  hooks.onApproved?.(built.finalCode);

  if (documents === undefined) {
    return { finalCode: built.finalCode, message, distribution: { status: 'none', text: 'No other machine to inform: this is the first machine of the network.', machines: [], said: 'No other machine to tell: this is the first machine of the network.', waiting: 0, retryCommand: retryCommand(uuid) } };
  }
  const buildNotes = documents.failures.map((f) => `[error] ${f.toName} (${f.toUuid}): ${f.kind} document not built: ${f.message}`);
  // A machine of the acceptance window has no address here and its key is not pinned yet: the daemon hands its documents over the introduction session it is still connected with.
  const body = { candidateUuid: uuid, documents: documents.documents, noticeRecipients: documents.noticeRecipients, ...(row.source === 'introduction' ? { introductionId: row.id } : {}) };
  const retry = retryCommand(uuid);
  // The documents are signed and sealed (no secret): the page keeps them for the dialog's lifetime, so a delivery the daemon could not even be asked can be sent again.
  const deliver = async (): Promise<ApproveDistribution> => {
    try {
      const answer = readDeliveryAnswer(await api.post('/approve-distribute', body));
      if (answer === undefined) {
        throw unexpected('the delivery of the documents (the list of machines is missing: an older module or daemon)');
      }
      return distributionOf(answer, buildNotes, retry);
    } catch (e) {
      return {
        status: 'failed',
        text: `[error] the other machines were NOT told about "${row.name}": ${(e as Error).message}\n[warn] the approval stands: nothing was undone. Retry the delivery, or run the terminal command: it is safe to run again`,
        machines: [],
        said: '',
        waiting: 0,
        retryCommand: retry,
      };
    }
  };
  const distribution = await deliver();
  if (!canRetryFromPage(distribution)) {
    return { finalCode: built.finalCode, message, distribution };
  }
  // `failed`: the daemon never held the documents, the page sends them again. `partial`: the daemon holds what is left (in memory) and sends it again.
  // The state moves with each attempt: a first `failed` that becomes `partial` (the daemon now holds what is left) is retried through the daemon from then on.
  let current = distribution;
  const retryDelivery = async (): Promise<ApproveDistribution> => {
    current = current.status === 'failed' ? await deliver() : distributionOf(await postDeliveryRetry(api, uuid, current.machines), [], retry);
    return current;
  };
  return { finalCode: built.finalCode, message, distribution, retryDelivery };
}

/** The report of the daemon as the dialog shows it; `buildNotes` are the documents the page could not build (they stay failures: only a signature can make them). */
function distributionOf(answer: DeliveryAnswer, buildNotes: string[], retry: string): ApproveDistribution {
  const failed = answer.failed || buildNotes.length > 0;
  const stands = buildNotes.length > 0 && !answer.failed ? ['[warn] the approval stands: nothing was undone. A document could not be built in this page: only the terminal command can send it; it is safe to run again'] : [];
  const lines = [answer.text.out.trimEnd(), ...buildNotes, answer.text.err.trimEnd(), ...stands].filter((l) => l !== '');
  const status = failed ? 'partial' : 'delivered';
  return { status, text: dedupeReport(lines.join('\n')), machines: answer.machines, said: '', waiting: answer.machines.filter(isWaiting).length, retryCommand: retry };
}

/**
 * Keeps the security code of the approval it just made with the module, so it can be read again after the dialog is closed (the relay purges the candidacy random once
 * approved: the code cannot be recomputed later). Public values only. A refusal says the code is still on screen and why it was not kept.
 */
export async function recordApprovalCode(api: AllowApi, candidate: { uuid: string; name: string }, code: string): Promise<void> {
  try {
    await api.post('/approval-codes', { uuid: candidate.uuid, name: candidate.name, code });
  } catch (e) {
    throw new Error(`the security code could not be kept for later (${(e as Error).message}): note it now, it is on this screen`);
  }
}
