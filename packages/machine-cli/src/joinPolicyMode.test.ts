import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startFakeRelay, type FakeRelay } from './fakeRelay.js';
import { readPolicyMode } from './policyMode.js';
import { readCandidacy, writeCandidacy } from './relayStore.js';
import { cliRaw, fakeTiming } from './testing.js';

// Release R1 of policy-mode-exposure.md (decision 135): `join` and `setup` ask the "Allow list" question BEFORE posting the candidacy, and the
// candidacy carries `policyMode`. A relay that still refuses the field gets one repost without it, loudly.

const MACHINE_CODE = '12345678';
const LOCAL_PASSPHRASE = 'a long local passphrase 42';
const POSTS = '/api/machines/candidacies';

let root: string;
let a: string;
let relay: FakeRelay;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-pmode-'));
  a = join(root, 'a');
  mkdirSync(a);
});
afterEach(async () => {
  await relay.close();
  rmSync(root, { recursive: true, force: true });
});

const consoleApprovesAll = (): void => {
  for (;;) {
    try {
      relay.deviceApprove();
    } catch {
      return;
    }
  }
};
const refuseHidden = async (): Promise<string> => {
  throw new Error('a hidden prompt must not be asked');
};
const posts = () => relay.requests.filter((r) => r.method === 'POST' && r.path === POSTS);
const headers = (text: string): string[] => text.split('\n').filter((l) => /^ {2}Step \d+\/\d+ {3}/.test(l)).map((l) => l.trim());

/** Answers the allow-list question and records whether the candidacy had already been posted when it was asked. */
function human(choice: string) {
  const asked: { label: string; postedBefore: number }[] = [];
  return {
    asked,
    ask: async (label: string) => {
      asked.push({ label, postedBefore: posts().length });
      return label.trim().startsWith('Choice') ? choice : '';
    },
    prompt: async () => LOCAL_PASSPHRASE,
  };
}

const setup = (extra: string[], h: { ask: (l: string) => Promise<string>; prompt?: (l: string) => Promise<string> }) =>
  cliRaw(a, ['setup', relay.url, '--generate', ...extra], h.prompt ?? refuseHidden, { timing: fakeTiming(consoleApprovesAll), ask: h.ask, hostname: () => 'desktop' });

describe('setup: the Allow list question comes before the candidacy', () => {
  beforeEach(async () => {
    relay = await startFakeRelay({ code: MACHINE_CODE });
  });

  it('asks before anything is posted, and the candidacy carries the answer (admin)', async () => {
    const h = human('');
    const r = await setup([], h);
    expect(r.code, r.err).toBe(0);
    const choice = h.asked.filter((q) => q.label.trim().startsWith('Choice'));
    expect(choice).toHaveLength(1);
    expect(choice[0]?.postedBefore).toBe(0);
    expect(posts()).toHaveLength(1);
    expect((posts()[0]?.body as { policyMode?: string }).policyMode).toBe('admin');
  });

  it('answer 2: the candidacy says local, and the local key is still created after the enrolment', async () => {
    const h = human('2');
    const r = await setup([], h);
    expect(r.code, r.err).toBe(0);
    expect((posts()[0]?.body as { policyMode?: string }).policyMode).toBe('local');
    expect(readPolicyMode(a).mode).toBe('local');
    // The key is created once the candidacy is approved, so after the step that posts it (and after the POST itself: the question came first).
    expect(r.out.indexOf('Policy mode local for "desktop"')).toBeGreaterThan(r.out.indexOf('Enrolment of this machine'));
  });

  it('the timeline shows the step before the enrolment of this machine', async () => {
    const r = await setup([], human(''));
    const titles = headers(r.out);
    const allow = titles.findIndex((t) => t.endsWith('Allow list'));
    const candidacy = titles.findIndex((t) => t.includes('Enrolment of this machine'));
    expect(allow).toBeGreaterThan(-1);
    expect(allow).toBeLessThan(candidacy);
  });

  it('--policy local is sent without asking', async () => {
    const h = human('never asked');
    const r = await setup(['--policy', 'local'], h);
    expect(r.code, r.err).toBe(0);
    expect(h.asked.filter((q) => q.label.trim().startsWith('Choice'))).toEqual([]);
    expect((posts()[0]?.body as { policyMode?: string }).policyMode).toBe('local');
  });

  it('without a terminal the default admin is sent, with the existing warning', async () => {
    const r = await setup([], {
      ask: async () => {
        throw new Error('no terminal');
      },
    });
    expect(r.code, r.err).toBe(0);
    expect(r.err).toContain('[warn] no terminal to ask who manages the allow list');
    expect((posts()[0]?.body as { policyMode?: string }).policyMode).toBe('admin');
  });
});

describe('a relay that refuses the field (before poc-node 73b4465)', () => {
  beforeEach(async () => {
    relay = await startFakeRelay({ code: MACHINE_CODE, candidacyPolicyMode: 'unsupported' });
  });

  it('warns loudly, posts once more without the field, tells what was chosen, and the enrolment goes on', async () => {
    const r = await setup(['--policy', 'local'], human(''));
    expect(r.code, r.err).toBe(0);
    expect(posts()).toHaveLength(2);
    expect((posts()[0]?.body as Record<string, unknown>).policyMode).toBe('local');
    expect('policyMode' in (posts()[1]?.body as Record<string, unknown>)).toBe(false);
    expect(r.err).toContain('[warn] this relay does not carry the allow-list type yet');
    expect(r.err).toContain('tell them you chose local');
    // Repeated in the final summary: the warning alone scrolls away.
    expect(r.out).toContain('the relay did not carry the allow list choice');
    expect(r.out).toContain('local');
    expect(readPolicyMode(a).mode).toBe('local');
  });
});

describe('another 400 stays an error', () => {
  it('is not retried and not turned into a repost', async () => {
    relay = await startFakeRelay({ code: MACHINE_CODE });
    relay.force(POSTS, 400, { success: false, error: 'invalid_body', message: 'name must be 1-32 characters' });
    const r = await setup(['--policy', 'admin'], human(''));
    expect(r.code).toBe(1);
    expect(posts()).toHaveLength(1);
    expect(r.err).toContain('name must be 1-32 characters');
    expect(r.err).not.toContain('does not carry the allow-list type');
  });
});

describe('join --no-wait and --resume', () => {
  beforeEach(async () => {
    relay = await startFakeRelay({ code: MACHINE_CODE });
    expect((await cliRaw(a, ['init', '--name', 'laptop'])).code).toBe(0);
  });

  it('--no-wait asks too, posts with the answer and saves it with the pending candidacy', async () => {
    const h = human('2');
    const r = await cliRaw(a, ['join', MACHINE_CODE, '--relay', relay.url, '--no-wait'], refuseHidden, { ask: h.ask });
    expect(r.code, r.err).toBe(0);
    expect(h.asked[0]?.postedBefore).toBe(0);
    expect((posts()[0]?.body as { policyMode?: string }).policyMode).toBe('local');
    expect(readCandidacy(a)?.policyMode).toBe('local');
  });

  it('--resume reuses the saved answer and does not ask again', async () => {
    const first = await cliRaw(a, ['join', MACHINE_CODE, '--relay', relay.url, '--no-wait'], refuseHidden, { ask: human('2').ask });
    expect(first.code, first.err).toBe(0);
    const r = await cliRaw(a, ['join', '--resume', '--no-wait'], refuseHidden, {
      ask: async () => {
        throw new Error('the answer was saved with the candidacy: nothing must be asked');
      },
    });
    expect(r.code, r.err).toBe(0);
    expect(r.err).not.toContain('[warn] no terminal');
    expect(readCandidacy(a)?.policyMode).toBe('local');
  });

  it('--resume of a pending file without the answer asks the question and saves it', async () => {
    expect((await cliRaw(a, ['join', MACHINE_CODE, '--relay', relay.url, '--no-wait'], refuseHidden, { ask: human('') .ask })).code).toBe(0);
    const saved = readCandidacy(a);
    if (saved === undefined) {
      throw new Error('the pending candidacy was not saved');
    }
    const { policyMode: _dropped, ...old } = saved;
    writeCandidacy(a, old);
    const h = human('2');
    const r = await cliRaw(a, ['join', '--resume', '--no-wait'], refuseHidden, { ask: h.ask });
    expect(r.code, r.err).toBe(0);
    expect(h.asked.filter((q) => q.label.trim().startsWith('Choice'))).toHaveLength(1);
    expect(readCandidacy(a)?.policyMode).toBe('local');
  });
});

describe('--resume after the approval applies the answer saved with the candidacy', () => {
  it('post with --no-wait --policy local, approve on the admin machine, resume: no question, the local key is created', async () => {
    relay = await startFakeRelay({ code: MACHINE_CODE, moreCodes: ['22223333'], adminCode: '87654321' });
    const admin = join(root, 'admin');
    mkdirSync(admin);
    expect((await cliRaw(admin, ['init', '--name', 'desktop'])).code).toBe(0);
    const init = await cliRaw(admin, ['admin', 'init', '--generate']);
    const passphrase = /passphrase[^\n]*\n\s*([A-Z0-9 -]{20,})/i.exec(init.err)?.[1]?.trim() ?? '';
    expect(passphrase).not.toBe('');
    expect((await cliRaw(admin, ['admin', 'login', '87654321', '--full-access', '--relay', relay.url])).code).toBe(0);
    expect((await cliRaw(a, ['init', '--name', 'laptop'])).code).toBe(0);
    const posted = await cliRaw(a, ['join', MACHINE_CODE, '--relay', relay.url, '--no-wait', '--policy', 'local'], refuseHidden, { ask: async () => '' });
    expect(posted.code, posted.err).toBe(0);
    const approved = await cliRaw(admin, ['admin', 'approve', relay.pendingIds()[0] as string, '--relay', relay.url], async () => passphrase, { ask: async () => 'y' });
    expect(approved.code, approved.err).toBe(0);
    expect(approved.out).toContain('candidate chose allow list: local');
    const asked: string[] = [];
    const r = await cliRaw(a, ['join', '--resume'], async () => LOCAL_PASSPHRASE, {
      timing: fakeTiming(),
      ask: async (label) => (asked.push(label), 'y'),
    });
    expect(r.code, r.err).toBe(0);
    expect(asked.filter((l) => l.trim().startsWith('Choice'))).toEqual([]);
    // Nothing to say on the screen (the person already chose); the join log keeps it.
    expect(readFileSync(join(a, 'join.log'), 'utf8')).toContain('(the answer saved with the pending candidacy)');
    expect(readPolicyMode(a).mode).toBe('local');
  });
});
