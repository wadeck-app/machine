// The words of `machine requests <machine>` and `--all` when a peer cannot be read: one cause and one fix each (out.fail / out.warn).

/** Why one peer was not read, and what to do about it. `reason` is the code the peer answered with, when it did. */
export function askFailureText(name: string, error: string, reason: string | undefined): { cause: string; fix: string } {
  const cause = `${name}: ${error}`;
  if (reason === 'peer-too-old') {
    return { cause, fix: `run \`machine cli update\` on ${name}, then ask again` };
  }
  if (reason === 'not-a-recipient') {
    return { cause, fix: 'on the admin machine run `machine admin notify-to` to add this machine, or ask from the admin machine' };
  }
  return { cause, fix: `check that ${name} is on, then run \`machine ping ${name}\`` };
}

/** Said once when a peer asks for a signature and this machine holds no admin key. */
export const noAdminKeyText = (): { cause: string; fix: string } => ({
  cause: 'this machine holds no admin key: it can list the requests of a machine only when that machine lists it as a notice recipient',
  fix: 'run `machine admin notify-to` on the admin machine, or run this command there',
});
