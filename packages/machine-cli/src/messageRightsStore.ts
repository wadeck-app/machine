import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { acceptMessageRights, canonicalSignedMessageRights, canonicalize, verifyMessageRights, type Json, type SignedMessageRights } from '@wadeck-app/machine-core';
import { withFileLock, writeFileAtomic } from './fsutil.js';

// <configDir>/message-rights.json: the admin-signed manifest of which machine may send which topic to which machine, and the quorum K (distributed-mode.md step 5).
// Public data (uuids, topics, a number), re-verified against the pinned admin key on every read. No file means no right: every application message is refused.

export const messageRightsFile = (configDir: string): string => join(configDir, 'message-rights.json');

const unusable = (file: string, why: string): Error =>
  new Error(`${file} cannot be used (${why}): it holds the message rights and the quorum K, nothing secret. Delete it, then run \`machine admin message-rights k <n>\` and \`machine admin message-rights allow <topic> <origin> <receiver>\` on the admin machine to sign it again`);

/** Undefined when no manifest is stored. A file that does not parse, or no longer verifies against the pinned admin key, stops the caller. */
export function readMessageRights(configDir: string, adminPublicKey: string): SignedMessageRights | undefined {
  const file = messageRightsFile(configDir);
  if (!existsSync(file)) return undefined;
  let signed: SignedMessageRights;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { v?: unknown; signed?: unknown };
    if (typeof raw !== 'object' || raw === null || raw.v !== 1) throw new Error('unexpected content');
    signed = canonicalSignedMessageRights(raw.signed);
  } catch (e) {
    throw unusable(file, e instanceof SyntaxError ? 'not valid JSON' : (e as Error).message);
  }
  const checked = verifyMessageRights(signed, { adminPublicKey });
  if (!checked.ok) throw unusable(file, `the stored manifest does not verify against the pinned admin key: ${checked.message}`);
  return signed;
}

/**
 * Keep a manifest: the admin signature is checked first, then the replace-newer rule (an equal or older serial changes nothing). Throws for a manifest that does not
 * verify: a widening without the admin signature never reaches the file. `already-installed`: these very bytes are held; `not-newer`: another content at an equal or
 * older serial (the caller of a RECEIVED document refuses it loudly, a replayed older manifest must never look like a success).
 */
export function installMessageRights(configDir: string, signed: SignedMessageRights, adminPublicKey: string): { changed: boolean; reason?: 'already-installed' | 'not-newer' } {
  return withFileLock(messageRightsFile(configDir), () => {
    const current = readMessageRights(configDir, adminPublicKey);
    const accepted = acceptMessageRights(current, signed, { adminPublicKey });
    if (!accepted.ok) {
      if (accepted.reason === 'not-newer') {
        const same = current !== undefined && current.signature === signed.signature && canonicalize(current.body as unknown as Json) === canonicalize(signed.body as unknown as Json);
        return { changed: false, reason: same ? ('already-installed' as const) : ('not-newer' as const) };
      }
      throw new Error(`message-rights manifest refused (${accepted.reason}): ${accepted.message}`);
    }
    writeFileAtomic(messageRightsFile(configDir), `${JSON.stringify({ v: 1, signed: canonicalSignedMessageRights(signed) })}\n`, 0o644);
    return { changed: true };
  });
}
