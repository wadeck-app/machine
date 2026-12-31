import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAttachmentSupport, type AttachmentSupport } from './attachmentSupport.js';
import { makeTestCluster, type TestCluster } from './logTestCluster.js';

// A submit with files needs every target PROVEN to support them (attachments.md section 12): learned from `log-fetch` and `log-entries`, kept per machine.

let dir: string;
const cleanups: Array<() => void> = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'attach-support-'));
});
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
  rmSync(dir, { recursive: true, force: true });
});

/** m1 has the real gate; m2 and m3 are its targets. */
function setup(): { c: TestCluster; gate: AttachmentSupport; targets: string[] } {
  const targets = ['m2', 'm3'];
  let c: TestCluster | undefined;
  const gate = createAttachmentSupport({
    configDir: dir,
    targets: () => targets,
    ask: (uuids) => c!.m('m1').node.askPeers(uuids),
    nameOf: (uuid) => `name-${uuid}`,
    log: (line) => {
      throw new Error(line);
    },
  });
  c = makeTestCluster(3, { support: (id) => (id === 'm1' ? gate.heard : undefined) });
  cleanups.push(() => c!.ids.forEach((id) => c!.m(id).node.stop()));
  return { c, gate, targets };
}

describe('attachment support of the targets', () => {
  it('asks the awake machines and passes when they all answer that they support attachments', async () => {
    const { gate } = setup();
    expect(await gate.refusal()).toBeUndefined();
  });

  it('refuses for a machine never heard from, naming it and the fix', async () => {
    const { c, gate } = setup();
    c.sleep('m3');
    const refused = await gate.refusal();
    expect(refused?.message).toMatch(/name-m3/);
    expect(refused?.message).not.toMatch(/name-m2/);
    expect(refused?.message).toMatch(/Nothing was submitted/);
    expect(refused?.fix).toMatch(/machine cli update/);
    expect(refused?.fix).toMatch(/machine wake/);
    expect(refused?.fix).toMatch(/machine admin revoke/);
    expect(refused?.fix).toMatch(/leftAside.*log-settings\.json/);
  });

  it('keeps passing for a capable machine that sleeps, also after a restart of the daemon', async () => {
    const { c, gate } = setup();
    expect(await gate.refusal()).toBeUndefined();
    c.sleep('m2');
    c.sleep('m3');
    expect(await gate.refusal()).toBeUndefined();
    const again = createAttachmentSupport({ configDir: dir, targets: () => ['m2', 'm3'], ask: async () => undefined, nameOf: (u) => u, log: () => undefined });
    expect(await again.refusal()).toBeUndefined();
  });

  it('forgets a machine that speaks again without saying it (downgraded)', async () => {
    const { c, gate } = setup();
    expect(await gate.refusal()).toBeUndefined();
    c.sleep('m2');
    await c.m('m1').node.handle('log-fetch', 'm2', Buffer.from(JSON.stringify({ rid: 'r', from: 1 })));
    expect((await gate.refusal())?.message).toMatch(/name-m2/);
  });

  it('a machine that answers without the field (an older build, even one that sends done) stays unproven', async () => {
    const gate = createAttachmentSupport({
      configDir: dir,
      targets: () => ['m2'],
      ask: async () => gate.heard('m2', false),
      nameOf: (u) => u,
      log: () => undefined,
    });
    expect((await gate.refusal())?.message).toMatch(/m2/);
  });

  it('a damaged record is an error that names the file', () => {
    mkdirSync(join(dir, 'log'), { recursive: true });
    writeFileSync(join(dir, 'log', 'attachment-support.json'), '{');
    expect(() => createAttachmentSupport({ configDir: dir, targets: () => [], ask: async () => undefined, nameOf: (u) => u, log: () => undefined })).toThrow(/attachment-support\.json/);
  });
});
