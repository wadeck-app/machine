import type { SignedDocument, SignedRegistration } from '@wadeck-app/machine-core';
import type { Json } from './canonical.js';
import { REGISTRATION_DOMAIN } from './documents.js';
import { keyId } from './keys.js';
import { assertNoticeRecipientsBody, nextNoticeRecipientsBody, NOTICE_RECIPIENTS_DOMAIN, sealedNoticeRecipientsDocument, signNoticeRecipients, type SignedNoticeRecipients } from './noticeRecipients.js';
import { verifyBody, type AdminSigner } from './signed.js';

// The list of notice recipients from the page (request-notices.md, decisions 83 and 84; admin-ui.md): what `machine admin notify-to <machine>...` signs and sends, built
// in the browser with the unlocked admin key. Twin of machine-cli `noticeRecipientsStore.ts` `signNoticeRecipientsFor` (serial = the later of now and the stored serial + 1,
// recipients sorted and unique) and `distribute.ts` `putNoticeRecipients` (one sealed `notice-recipients` document per trusted peer, same id and dates). The list only
// decides who receives information: it is never a right. The daemon of the admin machine verifies all of it against the pinned key before it installs or sends anything.
// Pure: no I/O, `now` is given.

export interface BuildNoticeRecipientsInput {
  /** The unlocked, non-extractable admin signing key. */
  adminPrivateKey: AdminSigner;
  adminPublicKey: string;
  /** The machine that holds the admin key: it keeps the list itself and is not told. */
  adminUuid: string;
  /** The list stored on the admin machine, or null when there is none (verified against `adminPublicKey` here). */
  current: SignedNoticeRecipients | null;
  /** The uuids that receive request notices: this machine and/or trusted peers. */
  recipients: string[];
  /** Every machine that may receive notices: the trusted peers AND the admin machine. */
  machines: ReadonlyArray<{ uuid: string; name: string }>;
  /** The registrations the admin machine holds for the trusted peers (not the admin machine). Each is verified against `adminPublicKey` here. */
  registrations: SignedRegistration[];
  /** Epoch seconds. */
  now: number;
}

export interface NoticeRecipientsBuildFailure {
  toUuid: string;
  toName: string;
  kind: 'notice-recipients';
  message: string;
}

export interface BuiltNoticeRecipients {
  /** The new list, signed: installed on the admin machine and carried by every document. */
  signed: SignedNoticeRecipients;
  /** One sealed inbox document per trusted peer. */
  documents: SignedDocument[];
  /** What could not be built, per machine: the others are still built; the caller reports them with the retry command. */
  failures: NoticeRecipientsBuildFailure[];
}

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const ALTERED =
  'the page was given altered data, or the key file is not the one pinned on this machine. Nothing was signed; reload the page and check `machine admin show`';

export async function buildNoticeRecipients(input: BuildNoticeRecipientsInput): Promise<BuiltNoticeRecipients> {
  const { current, registrations } = input;
  if (current !== null) {
    let valid = false;
    try {
      assertNoticeRecipientsBody(current.body);
      valid = await verifyBody(NOTICE_RECIPIENTS_DOMAIN, current as unknown as { body: Json; signature: string }, input.adminPublicKey);
    } catch {
      valid = false;
    }
    if (!valid) {
      throw new Error(`the stored list of notice recipients is not signed by the admin key that was unlocked: ${ALTERED}`);
    }
  }
  for (const to of registrations) {
    if (to.body.uuid === input.adminUuid) {
      throw new Error(`the peers to inform include the admin machine "${to.body.name}": it keeps the list itself. Reload the page and try again. Nothing was signed`);
    }
    // The daemon serves these registrations through a backend the page does not trust: a registration is used (its identity key seals the document) only when the admin key signed it.
    if (!(await verifyBody(REGISTRATION_DOMAIN, to as unknown as { body: Json; signature: string }, input.adminPublicKey))) {
      throw new Error(`the registration of "${to.body.name}" (${to.body.uuid}) is not signed by the admin key that was unlocked: ${ALTERED}`);
    }
  }
  const known = new Set(input.machines.map((m) => m.uuid));
  for (const uuid of input.recipients) {
    if (!known.has(uuid)) {
      throw new Error(`${uuid} is not a machine this one trusts (and not this machine): a recipient must be this machine or a trusted peer. Reload the page and try again. Nothing was signed`);
    }
  }
  const adminKeyId = await keyId(input.adminPublicKey);
  const signed = await signNoticeRecipients(nextNoticeRecipientsBody({ adminKeyId, now: input.now, current, recipients: input.recipients }), input.adminPrivateKey);

  const documents: SignedDocument[] = [];
  const failures: NoticeRecipientsBuildFailure[] = [];
  for (const to of registrations) {
    try {
      documents.push(await sealedNoticeRecipientsDocument(signed, to.body.uuid, input.now, input.adminPrivateKey, to.body.identityPublicKey));
    } catch (e) {
      failures.push({ toUuid: to.body.uuid, toName: to.body.name, kind: 'notice-recipients', message: errorText(e) });
    }
  }
  return { signed, documents, failures };
}
