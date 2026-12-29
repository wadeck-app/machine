import { isRecord } from '@wadeck-app/machine-core/src/isRecord.js';
import { describe, expect, it } from 'vitest';
import type { AllowApi } from './allowFlow.js';
import { auditNoteOf, reportAdminFailure, stagedApi, withFailureReport } from './adminFailure.js';

// A failed admin action of the page is reported to the daemon of this machine, which writes ONE audit line (decision 125). Never silent: the dialog says whether the line was
// written, or why not. Never a passphrase, a key or a signature: the report carries the text of the refusal and what was asked, nothing else.

const UUID = '3f1c2a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b';
const WHAT = { action: 'allow', target: { uuid: UUID, name: 'mac-m2' }, shell: 'sh', command: 'git <name>' } as const;

function recordingApi(over: Partial<AllowApi> = {}): { api: AllowApi; posts: Array<{ path: string; body: unknown }> } {
  const posts: Array<{ path: string; body: unknown }> = [];
  const api: AllowApi = {
    elevate: async () => undefined,
    get: async () => ({}),
    post: async (path, body) => {
      posts.push({ path, body });
      return { ok: true };
    },
    ...over,
  };
  return { api, posts };
}

describe('reportAdminFailure', () => {
  it('posts the action, the machine, the command, the stage and the plain message to /admin-action-failed, and notes that it was recorded', async () => {
    const { api, posts } = recordingApi();
    const error = new Error('token 2 is not a valid fixed word: nothing was signed');
    const note = await reportAdminFailure(api, WHAT, error, 'derive');
    expect(note).toEqual({ recorded: true, text: 'This failure is recorded in the audit log of this machine (Activity page, or the command machine log).' });
    expect(posts).toEqual([{ path: '/admin-action-failed', body: { action: 'allow', stage: 'derive', reason: 'not-signable', message: 'token 2 is not a valid fixed word: nothing was signed', target: { uuid: UUID, name: 'mac-m2' }, shell: 'sh', command: 'git <name>' } }]);
    expect(auditNoteOf(error)).toEqual(note);
  });

  it('is LOUD when the report itself fails: the note says it was not recorded and why', async () => {
    const { api } = recordingApi({
      post: async () => {
        throw new Error('the machine daemon is not running: start it with `machine startup enable`');
      },
    });
    const note = await reportAdminFailure(api, WHAT, new Error('x refused'), 'derive');
    expect(note).toEqual({ recorded: false, text: 'Could not be recorded in the audit log: the machine daemon is not running: start it with `machine startup enable`' });
  });

  it('reports a given error only once (the flow and the dialog may both see it)', async () => {
    const { api, posts } = recordingApi();
    const error = new Error('refused');
    await reportAdminFailure(api, WHAT, error, 'derive');
    await reportAdminFailure(api, WHAT, error, 'sign');
    expect(posts).toHaveLength(1);
  });

  it('does not report a PIN that was not entered (nothing was attempted)', async () => {
    const { api, posts } = recordingApi();
    expect(await reportAdminFailure(api, WHAT, new Error('Sensitive action cancelled: PIN not entered'), 'derive')).toBeUndefined();
    expect(posts).toEqual([]);
  });

  it('cuts the command at 2048 and the message at 1000 characters before it leaves the page', async () => {
    const { api, posts } = recordingApi();
    await reportAdminFailure(api, { ...WHAT, command: 'c'.repeat(5000) }, new Error('m'.repeat(5000)), 'derive');
    const body = posts[0]?.body as { command: string; message: string };
    expect(body.command).toHaveLength(2048);
    expect(body.message).toHaveLength(1000);
  });

  it('never puts anything but the known fields in the report, whatever the error carries', async () => {
    const { api, posts } = recordingApi();
    const error = Object.assign(new Error('refused'), { passphrase: 'hunter2 hunter2', signature: 'abc', reason: 'stale-base' });
    await reportAdminFailure(api, WHAT, error, 'send');
    const body = posts[0]?.body;
    if (!isRecord(body)) {
      throw new Error('the failure report was not posted with a JSON object body');
    }
    expect(Object.keys(body).sort()).toEqual(['action', 'command', 'message', 'reason', 'shell', 'stage', 'target']);
    expect(JSON.stringify(body)).not.toContain('hunter2');
    expect(body['reason']).toBe('stale-base');
  });

  it('words a missing reason by the stage', async () => {
    const reasons: string[] = [];
    for (const stage of ['derive', 'sign', 'send', 'apply'] as const) {
      const { api, posts } = recordingApi();
      await reportAdminFailure(api, WHAT, new Error(`${stage} failed`), stage);
      reasons.push((posts[0]?.body as { reason: string }).reason);
    }
    expect(reasons).toEqual(['not-signable', 'sign-failed', 'send-failed', 'refused']);
  });
});

describe('withFailureReport', () => {
  it('reports the failure at the stage the work had reached, then throws the SAME error', async () => {
    const { api, posts } = recordingApi();
    const error = new Error('wrong passphrase or damaged key file');
    await expect(
      withFailureReport(api, WHAT, async (at) => {
        at('sign');
        throw error;
      }),
    ).rejects.toBe(error);
    expect(posts).toHaveLength(1);
    expect((posts[0]?.body as { stage: string }).stage).toBe('sign');
    expect(auditNoteOf(error)?.recorded).toBe(true);
  });

  it('reports nothing when the work succeeds', async () => {
    const { api, posts } = recordingApi();
    expect(await withFailureReport(api, WHAT, async () => 42)).toBe(42);
    expect(posts).toEqual([]);
  });

  it('a failure that is not an Error is wrapped, never lost', async () => {
    const { api, posts } = recordingApi();
    await expect(withFailureReport(api, WHAT, async () => Promise.reject('plain text refusal'))).rejects.toThrow('plain text refusal');
    expect((posts[0]?.body as { message: string }).message).toBe('plain text refusal');
  });
});

describe('stagedApi', () => {
  it('tells the stage when the key file is read (sign) and when the documents are posted (send)', async () => {
    const { api } = recordingApi();
    const seen: string[] = [];
    const staged = stagedApi(api, (stage) => seen.push(stage));
    await staged.get('/admin-key');
    await staged.get('/allow/x');
    await staged.post('/rename', {});
    expect(seen).toEqual(['sign', 'send']);
  });

  it('a failure of the post that carries a status (the daemon answered) is the stage apply', async () => {
    const { api } = recordingApi({
      post: async () => {
        throw Object.assign(new Error('refused: stale base'), { status: 409 });
      },
    });
    const seen: string[] = [];
    const staged = stagedApi(api, (stage) => seen.push(stage));
    await expect(staged.post('/allow', {})).rejects.toThrow('stale base');
    expect(seen).toEqual(['send', 'apply']);
  });
});
