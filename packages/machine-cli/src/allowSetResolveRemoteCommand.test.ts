import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeCommands } from './commands.js';

// The daemon command `allowSetResolveRemote` (allow-set-request.md, slice 3): the Requests page resolves a set held on ANOTHER machine (mark entries declined, or deny the
// set) through the daemon of this one. Restricting only: no signature. The payload is checked here BEFORE any connection, so a malformed page call names the field.

const NOW = 1_800_000_000;
const SET_ID = '0f6a2c1e-3b4d-4e5f-8a9b-0c1d2e3f4a5b';
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-set-resolve-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const run = (payload: unknown) => makeCommands(dir, 'test', () => NOW).allowSetResolveRemote(payload);

describe('daemon command allowSetResolveRemote: the payload is refused before any connection', () => {
  it('names the expected shape for a payload that is not an object', async () => {
    const r = await run(undefined);
    expect(r).toMatchObject({ ok: false, reason: 'bad-payload' });
    expect((r as { message: string }).message).toMatch(/"peer"/);
  });

  it('refuses a missing peer or id and names the field', async () => {
    expect(await run({ id: SET_ID })).toMatchObject({ ok: false, reason: 'bad-payload', message: expect.stringContaining('"peer"') });
    expect(await run({ peer: 'thinkcentre' })).toMatchObject({ ok: false, reason: 'bad-payload', message: expect.stringContaining('"id"') });
  });

  it('refuses an unknown field: only what restricts travels', async () => {
    const r = await run({ peer: 'thinkcentre', id: SET_ID, deny: true, policy: {} });
    expect(r).toMatchObject({ ok: false, reason: 'bad-payload' });
    expect((r as { message: string }).message).toContain('"policy"');
  });

  it('refuses deny together with declined entries, and a resolve that does nothing', async () => {
    expect(await run({ peer: 'thinkcentre', id: SET_ID, deny: true, declined: [1] })).toMatchObject({ ok: false, reason: 'bad-payload' });
    expect(await run({ peer: 'thinkcentre', id: SET_ID })).toMatchObject({ ok: false, reason: 'bad-payload' });
  });

  it('refuses a reason without deny and a bad list of entries', async () => {
    expect(await run({ peer: 'thinkcentre', id: SET_ID, declined: [1], reason: 'no' })).toMatchObject({ ok: false, reason: 'bad-payload' });
    expect(await run({ peer: 'thinkcentre', id: SET_ID, declined: [0] })).toMatchObject({ ok: false, reason: 'bad-payload' });
    expect(await run({ peer: 'thinkcentre', id: SET_ID, declined: ['1'] })).toMatchObject({ ok: false, reason: 'bad-payload' });
  });

  it('a well-formed payload on a config dir without identity fails loudly, never claims success', async () => {
    await expect(run({ peer: 'nobody', id: SET_ID, deny: true })).rejects.toThrow();
  });
});
