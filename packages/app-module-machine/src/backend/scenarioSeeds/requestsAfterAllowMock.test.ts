import { describe, expect, it } from 'vitest';
import { requestsRoutes } from '../../commons/machinesRequestsMock.js';
import { requestsSetsSeed } from '../../commons/machinesRequestsSetsSeed.js';

// The scenario `requests-after-allow` exists to reproduce, in the layout check, the state of the Requests page (one table) in which the table was wider than its container after an Allow
// (#316): a long single command with an env prefix, a refused command to Allow (the green banner), a set of 18 commands to Allow (its answered row with the Installed card open) and a
// set that waits for 167 hours (the State cell says the hours left).

const P = '/api/modules/machine';
const START = 1_800_000_000_000;
const HOUR = 3600;

const get = () => {
  const routes = requestsRoutes(requestsSetsSeed('requests-after-allow', START), () => START);
  const handler = routes[`GET ${P}/requests`] as (i: unknown) => { body: any };
  return handler({ params: {} }).body;
};

describe('requests-after-allow seed', () => {
  it('this machine lists a refused single command of 60 characters or more that starts with an env prefix, and a short refused one to Allow', () => {
    const body = get();
    const commands = body.pending.map((p: { command: string }) => p.command);
    expect(commands.some((c: string) => c.startsWith('env XDG_RUNTIME_DIR=/run/user/1000 ') && c.length >= 60)).toBe(true);
    expect(commands).toContain('machine --version');
  });

  it('holds a set of 18 commands (todo factory box setup) and a set of 13 commands (flow remote) that waits 167 hours', () => {
    const body = get();
    const byName = Object.fromEntries(body.sets.map((s: { name: string }) => [s.name, s]));
    expect(byName['todo factory box setup'].entries).toHaveLength(18);
    expect(byName['flow remote'].entries).toHaveLength(13);
    expect(byName['flow remote'].secondsLeft).toBeGreaterThan(167 * HOUR);
    expect(byName['flow remote'].secondsLeft).toBeLessThanOrEqual(167 * HOUR + 17 * 60);
  });

  it('every entry of the set to Allow can be ticked (a status that blocks it would hide the answered row)', () => {
    const set = get().sets.find((s: { name: string }) => s.name === 'todo factory box setup');
    expect(set.entries.every((e: { pickable: boolean; selected: boolean }) => e.pickable && e.selected)).toBe(true);
  });
});
