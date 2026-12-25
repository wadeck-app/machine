import type { Json } from '../canonical.js';
import { signDocument, verifyDocument } from '../signed.js';
import type { LogCommand } from './slotValue.js';
import type { CommandCheck } from './voter.js';

// The origin signature of a command (ordered-log.md section 4, MACH-280). Pure: no I/O.
// - The ORIGIN machine signs every field of the command except `sig` itself (proposalId, origin, topic, args: all the applier sees), under its identity key.
// - A relaying or adopting proposer carries the command unchanged, so the signature verifies unchanged anywhere.
// - It proves that the machine named `origin` made this command, nothing more: a compromised enrolled machine still signs as itself.

export const COMMAND_DOMAIN = 'machine/ordered-log-command/v1';

/** The command with its `sig` set: `origin` must be the machine owning `privateKeyPkcs8`. */
export function signCommand(command: LogCommand, privateKeyPkcs8: Uint8Array): LogCommand {
  const { sig: _old, ...body } = command;
  return { ...body, sig: signDocument(COMMAND_DOMAIN, body as Json, privateKeyPkcs8) };
}

/** Voter check: the command is signed by the key registered for the machine it names as origin. */
export function checkCommandOrigin(command: LogCommand, resolveKey: (id: string) => string | undefined): ReturnType<CommandCheck> {
  const origin = command['origin'];
  if (typeof origin !== 'string' || resolveKey(origin) === undefined) {
    return { ok: false, cause: `the command origin ${JSON.stringify(origin)} is not a machine registered here`, fix: 'the origin must be an enrolled machine: check the admin documents of this machine (`machine list`)' };
  }
  const { sig, ...body } = command;
  if (typeof sig !== 'string') {
    return { ok: false, cause: `the command of ${origin} has no origin signature: the machine that submitted it runs a build without command signatures`, fix: 'update every machine to the same build (`machine cli update`), then submit the command again' };
  }
  if (!verifyDocument(COMMAND_DOMAIN, body as Json, resolveKey(origin)!, sig)) {
    return { ok: false, cause: `the origin signature of the command does not verify against the key registered for ${origin}: the command was altered, or signed by another machine that names ${origin} as its origin`, fix: `the command must be signed by ${origin} itself: submit it from that machine; if it was, check that this machine holds the current key of ${origin} (\`machine list\`)` };
  }
  return { ok: true };
}
