import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateSigningKeyPair, keyId } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeCommands } from './commands.js';
import { ok } from './testing.js';

// MACH-242, class-wide: on a machine in policy mode local, whatever the user does that is NOT the allow flow must never be answered with allow-list wording ("manages its own
// allow list", "nothing was signed"): pairing the signer extension used to end that way because it asked the Allow context, which a machine in mode local refuses.
// What this covers: the daemon commands of the pages other than Requests and Allowed (whose subject IS the allow list), ok answers and failures alike.
// What it does NOT cover: the replies that need a relay or a peer (candidacies, introduction, remote requests), and the text the pages build themselves.

const FORBIDDEN = /allow list|nothing was signed|manages its own|policy mode local|policy allow/i;

let root: string;
let dir: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-localwording-'));
  dir = join(root, 'a');
  await ok(dir, ['init', '--name', 'desktop']);
  await ok(dir, ['admin', 'init', '--generate']);
  const pair = generateSigningKeyPair();
  writeFileSync(join(dir, 'policy-mode.json'), JSON.stringify({ v: 1, mode: 'local', localPublicKey: pair.publicKey, localKeyId: keyId(pair.publicKey), since: 1 }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** What a command answers, failures included (a throw is read by its message), as one text. */
async function replyOf(run: () => unknown): Promise<string> {
  try {
    return JSON.stringify(await run());
  } catch (e) {
    return (e as Error).message;
  }
}

describe('daemon commands of the pages that are not about the allow list, on a machine in policy mode local', () => {
  it('never answer with allow-list wording', async () => {
    const commands = makeCommands(dir, '0.0.0-test');
    const asked: Record<string, () => unknown> = {
      adminKeyFile: () => commands.adminKeyFile(),
      adminIdentity: () => commands.adminIdentity(),
      activity: () => commands.activity({}),
      heldInputs: () => commands.heldInputs(),
      revokeContext: () => commands.revokeContext({ uuid: 'nobody' }),
      renameContext: () => commands.renameContext({ machine: 'nobody', name: 'x' }),
      aliasesContext: () => commands.aliasesContext(),
      noticeRecipientsContext: () => commands.noticeRecipientsContext(),
      approveContext: () => commands.approveContext({ uuid: 'nobody' }),
    };
    const bad: string[] = [];
    for (const [name, run] of Object.entries(asked)) {
      const text = await replyOf(run);
      expect(text.length, `${name} answered nothing`).toBeGreaterThan(0);
      if (FORBIDDEN.test(text)) {
        bad.push(`${name}: ${text}`);
      }
    }
    expect(bad).toEqual([]);
  });

  // Negative control: the Allow context of the same machine IS allow-list wording, and the scan sees it (this is what the pairing used to receive).
  it('the scan catches the Allow context refusal', async () => {
    const commands = makeCommands(dir, '0.0.0-test');
    expect(FORBIDDEN.test(await replyOf(() => commands.allowContext({ machine: 'desktop' })))).toBe(true);
  });

  it('the pairing command answers the pinned key (the proof the scan above is not vacuous)', () => {
    expect(makeCommands(dir, '0.0.0-test').adminIdentity()).toMatchObject({ ok: true, adminKeyId: expect.any(String), adminPublicKey: expect.any(String) });
  });
});
