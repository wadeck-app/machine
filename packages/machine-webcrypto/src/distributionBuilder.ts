import type { SignedDocument, SignedRegistration } from '@wadeck-app/machine-core';
import { ALIASES_DOMAIN, assertAliasesBody, type SignedAliases } from './aliases.js';
import { decodeBase64urlStrict } from './base64url.js';
import type { Json } from './canonical.js';
import { buildDocument, documentId, DOCUMENT_RETENTION_SECONDS, pairSecretDocumentContext, REGISTRATION_DOMAIN } from './documents.js';
import { keyId } from './keys.js';
import { NOTICE_RECIPIENTS_DOMAIN, nextNoticeRecipientsBody, sealedNoticeRecipientsDocument, signNoticeRecipients, type SignedNoticeRecipients } from './noticeRecipients.js';
import { derivePairSecretFromSignature } from './pairSecret.js';
import { sealTo } from './seal.js';
import { verifyBody, type AdminSigner } from './signed.js';

// Approve from the page, lot 5 (admin-ui.md): after the approval, the other peers learn the new machine and the new machine learns them. Built in the browser
// with the SAME unlocked key as the approval (one passphrase), delivered by the daemon of the admin machine, which verifies every document against the pinned
// admin key and the ids it derives itself. Twin of machine-cli `distribute.ts` (`distributeMachine`, `peerDocument`, `sendNoticeRecipients`): same ids, same
// dates, same pair secret (V2, D27), same list of notice recipients rule. Pure: no I/O, `now` is given.

export interface BuildDistributionInput {
  /** The unlocked, non-extractable admin signing key. */
  adminPrivateKey: CryptoKey;
  adminPublicKey: string;
  /** The machine that holds the admin key (bound into the seal context of the pair secrets, and the default notice recipient). */
  adminUuid: string;
  /** The registration of the new machine signed by `buildApproval` (the same one the admin machine imports). */
  subject: SignedRegistration;
  /** The registrations the admin machine holds for its OTHER trusted peers (neither the new machine nor the admin machine). Each is verified against `adminPublicKey` here. */
  others: SignedRegistration[];
  /** The list stored on the admin machine, or null when there is none: then `[adminUuid]` is signed. */
  noticeRecipients: SignedNoticeRecipients | null;
  /**
   * The network aliases stored on the admin machine (decision 116), or null when there is none. Verified against `adminPublicKey` here, then sealed AS IT IS to the
   * new machine only (the others already hold it): the page never creates or alters an alias. Required so that no caller forgets it; a rename passes null.
   */
  aliases: SignedAliases | null;
  /** Epoch seconds. When the SIGNER EXTENSION builds the documents it uses its own clock and ignores this value (the page does not choose the time). */
  now: number;
  /** Also build the `self-registration` document that gives the subject its own registration (a rename: the machine takes its new name). Default false. */
  selfRegistration?: boolean;
}

export interface DistributionBuildFailure {
  toUuid: string;
  toName: string;
  kind: 'peer' | 'notice-recipients' | 'aliases' | 'self-registration';
  message: string;
}

export interface BuiltDistribution {
  /** Sealed inbox documents: peer documents (both directions), the list of notice recipients for each machine reached and the stored network aliases for the new machine. */
  documents: SignedDocument[];
  /** The list signed here because the admin machine had none: the daemon keeps it (replace-newer). Null when the stored list was reused. */
  noticeRecipients: SignedNoticeRecipients | null;
  /** What could not be built, per machine: the others are still built; the caller reports them with the retry command. */
  failures: DistributionBuildFailure[];
}

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

async function peerDocument(input: BuildDistributionInput, to: SignedRegistration, about: SignedRegistration, secret: string): Promise<SignedDocument> {
  const sealedPairSecret = await sealTo(to.body.identityPublicKey, decodeBase64urlStrict(secret, 32, 'pair secret'), pairSecretDocumentContext(input.adminUuid, to.body.uuid, about.body.uuid));
  return peerDocumentSealed(input, to, about, sealedPairSecret);
}

/**
 * The `peer` document with a pair secret that is ALREADY sealed to `to` (context `pairSecretDocumentContext(adminUuid, to, about)`): the rename of the admin machine
 * (decision 120) re-sends the secret the pair already shares, sealed by the daemon that holds it, so the page never sees it.
 */
export async function peerDocumentSealed(input: Pick<BuildDistributionInput, 'adminUuid' | 'now'> & { adminPrivateKey: AdminSigner }, to: SignedRegistration, about: SignedRegistration, sealedPairSecret: string): Promise<SignedDocument> {
  // From the two registrations only: a retry builds the same dates.
  const issuedAt = Math.max(to.body.validFrom, about.body.validFrom);
  const expiresAt = Math.min(issuedAt + DOCUMENT_RETENTION_SECONDS, to.body.validTo, about.body.validTo);
  if (expiresAt <= input.now) {
    throw new Error(`the registration of "${to.body.name}" or of "${about.body.name}" is older than the 30 days the relay keeps a document, or has expired: approve the machine again (or \`machine admin register\`) instead of distributing it`);
  }
  return buildDocument(
    {
      kind: 'peer',
      to: to.body.uuid,
      id: await documentId(`v2:peer:${to.body.uuid}:${to.body.serial}:${about.body.uuid}:${about.body.serial}`),
      issuedAt,
      expiresAt,
      payload: { registration: about, sealedPairSecret, adminUuid: input.adminUuid } as unknown as Json as never,
      recipientIdentityPublicKey: to.body.identityPublicKey,
    },
    input.adminPrivateKey,
  );
}

export async function buildDistribution(input: BuildDistributionInput): Promise<BuiltDistribution> {
  const { subject, others } = input;
  if (subject.body.uuid === input.adminUuid) {
    throw new Error('the new machine is the admin machine itself: it has no other machine to be told about. Nothing was signed');
  }
  // The subject's identity key seals its documents: the daemon and the page that call this are not trusted, so only a registration the admin key signed is used.
  if (!(await verifyBody(REGISTRATION_DOMAIN, subject as unknown as { body: Json; signature: string }, input.adminPublicKey))) {
    throw new Error(
      `the registration of the new machine "${subject.body.name}" (${subject.body.uuid}) is not signed by the admin key that was unlocked: the page was given altered data, or the key file is not the one pinned on this machine. Nothing was signed; reload the page and check \`machine admin show\``,
    );
  }
  if (input.noticeRecipients !== null && !(await verifyBody(NOTICE_RECIPIENTS_DOMAIN, input.noticeRecipients as unknown as { body: Json; signature: string }, input.adminPublicKey))) {
    throw new Error(
      'the stored list of notice recipients is not signed by the admin key that was unlocked: the page was given altered data, or the key file is not the one pinned on this machine. Nothing was signed; reload the page and check `machine admin show`',
    );
  }
  for (const other of others) {
    if (other.body.uuid === subject.body.uuid) {
      throw new Error(`the peers to inform include the new machine "${other.body.name}" itself: reload the page and approve again. Nothing was signed`);
    }
    if (other.body.uuid === input.adminUuid) {
      throw new Error(`the peers to inform include the admin machine "${other.body.name}": it learns the new machine from the import, not from a document. Reload the page and approve again. Nothing was signed`);
    }
    // The daemon serves these registrations through a backend the page does not trust: a registration is used (its identity key seals the pair secret) only when the admin key signed it.
    if (!(await verifyBody(REGISTRATION_DOMAIN, other as unknown as { body: Json; signature: string }, input.adminPublicKey))) {
      throw new Error(
        `the registration of "${other.body.name}" (${other.body.uuid}) is not signed by the admin key that was unlocked: the page was given altered data, or the key file is not the one pinned on this machine. Nothing was signed; reload the page and check \`machine admin show\``,
      );
    }
  }
  if (input.aliases !== null) {
    let valid = false;
    try {
      assertAliasesBody(input.aliases.body);
      valid = await verifyBody(ALIASES_DOMAIN, input.aliases as unknown as { body: Json; signature: string }, input.adminPublicKey);
    } catch {
      valid = false;
    }
    if (!valid) {
      throw new Error(
        'the stored list of network aliases is not signed by the admin key that was unlocked: the page was given altered data, or the key file is not the one pinned on this machine. Nothing was signed; reload the page and check `machine admin show`',
      );
    }
  }
  const adminKeyId = await keyId(input.adminPublicKey);
  const documents: SignedDocument[] = [];
  const failures: DistributionBuildFailure[] = [];
  const attempt = async (to: SignedRegistration, kind: DistributionBuildFailure['kind'], build: () => Promise<SignedDocument>): Promise<void> => {
    try {
      documents.push(await build());
    } catch (e) {
      failures.push({ toUuid: to.body.uuid, toName: to.body.name, kind, message: errorText(e) });
    }
  };

  for (const other of others) {
    const secret = await derivePairSecretFromSignature(input.adminPrivateKey, { uuid: subject.body.uuid, serial: subject.body.serial }, { uuid: other.body.uuid, serial: other.body.serial });
    // About the new machine, to the old one; then about the old one, to the new machine.
    await attempt(other, 'peer', () => peerDocument(input, other, subject, secret));
    await attempt(subject, 'peer', () => peerDocument(input, subject, other, secret));
  }

  let list = input.noticeRecipients;
  let signedHere: SignedNoticeRecipients | null = null;
  if (list === null) {
    list = await signNoticeRecipients(nextNoticeRecipientsBody({ adminKeyId, now: input.now, current: null, recipients: [input.adminUuid] }), input.adminPrivateKey);
    signedHere = list;
  }
  const signedList = list;
  for (const target of [subject, ...others]) {
    await attempt(target, 'notice-recipients', () => sealedNoticeRecipientsDocument(signedList, target.body.uuid, input.now, input.adminPrivateKey, target.body.identityPublicKey));
  }
  const stored = input.aliases;
  if (stored !== null) {
    await attempt(subject, 'aliases', async () =>
      buildDocument(
        {
          kind: 'aliases',
          to: subject.body.uuid,
          id: await documentId(`v2:aliases:${subject.body.uuid}:${stored.body.serial}:${stored.signature}`),
          issuedAt: input.now,
          expiresAt: input.now + DOCUMENT_RETENTION_SECONDS,
          payload: stored as unknown as Json as never,
          recipientIdentityPublicKey: subject.body.identityPublicKey,
        },
        input.adminPrivateKey,
      ),
    );
  }
  if (input.selfRegistration === true) {
    // The renamed machine also receives its OWN registration so that it takes its new name (distribute.ts `selfRegistrationDocument`: id and dates from the registration only).
    await attempt(subject, 'self-registration', () => selfRegistrationDocument(subject, input.now, input.adminPrivateKey));
  }
  return { documents, noticeRecipients: signedHere, failures };
}

/** The `self-registration` document of the machine (id and dates from the registration only, so a retry builds the same one). */
export async function selfRegistrationDocument(signed: SignedRegistration, now: number, adminPrivateKey: AdminSigner): Promise<SignedDocument> {
  const issuedAt = signed.body.validFrom;
  const expiresAt = Math.min(issuedAt + DOCUMENT_RETENTION_SECONDS, signed.body.validTo);
  if (expiresAt <= now) {
    throw new Error(
      `the registration of "${signed.body.name}" is older than the 30 days the relay keeps a document, or has expired: the machine can no longer be told its new name this way. Run \`machine admin approve\` for it (it renews the registration and carries the name)`,
    );
  }
  return buildDocument(
    {
      kind: 'self-registration',
      to: signed.body.uuid,
      id: await documentId(`v2:self-registration:${signed.body.uuid}:${signed.body.serial}`),
      issuedAt,
      expiresAt,
      payload: { registration: signed } as unknown as Json as never,
      recipientIdentityPublicKey: signed.body.identityPublicKey,
    },
    adminPrivateKey,
  );
}
