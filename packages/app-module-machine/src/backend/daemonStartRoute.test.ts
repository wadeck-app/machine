import { describe, expect, it } from 'vitest';
import { registerDaemonStartRoute } from './daemonStartRoute.js';
import { DaemonStartError, type DaemonStartDeps } from './daemonStart.js';

// POST /daemon/start: sensitive (the app-core PIN) plus the module header; the body names the mode, there is no default (no silent choice between supervised and not).

type Handler = (req: unknown, reply: Reply) => unknown;
interface Reply { code(status: number): Reply; send(body: unknown): unknown }

function setup(start: (d: DaemonStartDeps, mode: 'orch' | 'direct') => Promise<unknown>) {
  const registered: Array<{ method: string; path: string; handler: Handler; options: unknown }> = [];
  registerDaemonStartRoute({ registerRoute: (method: string, path: string, handler: Handler, options?: unknown) => { registered.push({ method, path, handler, options }); } } as never, () => '/cfg', start as never);
  const route = registered[0]!;
  const call = async (req: { headers?: Record<string, string>; body?: unknown }): Promise<{ status: number; body: any }> => {
    let status = 200;
    let sent: unknown;
    const reply: Reply = { code(s) { status = s; return reply; }, send(b) { sent = b; return b; } };
    await route.handler({ headers: req.headers ?? {}, body: req.body }, reply);
    return { status, body: sent };
  };
  return { registered, call };
}

const HEADER = { 'x-machine-module': '1' };

describe('POST /daemon/start', () => {
  it('is registered once, as a sensitive POST', () => {
    const { registered } = setup(async () => ({ started: true, pid: 1, port: 2 }));
    expect(registered).toHaveLength(1);
    expect(registered[0]).toMatchObject({ method: 'POST', path: '/daemon/start', options: { effect: 'sensitive' } });
  });

  it('refuses a request without the module header (403) and starts nothing', async () => {
    let started = 0;
    const { call } = setup(async () => { started += 1; return {}; });
    const r = await call({ body: { mode: 'orch' } });
    expect(r.status).toBe(403);
    expect(r.body.message).toContain('x-machine-module');
    expect(started).toBe(0);
  });

  it.each([[undefined], [{}], [{ mode: 'auto' }], [{ mode: 3 }]])('refuses a body without an explicit mode orch or direct (%j): 400 naming both', async (body) => {
    let started = 0;
    const { call } = setup(async () => { started += 1; return {}; });
    const r = await call({ headers: HEADER, body });
    expect(r.status).toBe(400);
    expect(r.body.message).toContain('"orch"');
    expect(r.body.message).toContain('"direct"');
    expect(started).toBe(0);
  });

  it.each(['orch', 'direct'] as const)('mode %s: passes the mode to the start and answers its result with 200', async (mode) => {
    const seen: string[] = [];
    const { call } = setup(async (d, m) => { seen.push(m, d.configDir); return { started: true, pid: 5, port: 6 }; });
    const r = await call({ headers: HEADER, body: { mode } });
    expect(r).toEqual({ status: 200, body: { started: true, pid: 5, port: 6 } });
    expect(seen).toEqual([mode, '/cfg']);
  });

  it('answers a refusal with its status, its kind and its sentence (orch text included)', async () => {
    const text = 'a run of machine is followed by another daemon (owner.json): pid 2576 is alive';
    const { call } = setup(async () => { throw new DaemonStartError('orch-refused', `orch did not start the job "machine": ${text}`); });
    const r = await call({ headers: HEADER, body: { mode: 'orch' } });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ kind: 'orch-refused' });
    expect(r.body.message).toContain(text);
  });

  it('an unexpected error is a 500 that says what failed', async () => {
    const { call } = setup(async () => { throw new Error('boom'); });
    const r = await call({ headers: HEADER, body: { mode: 'direct' } });
    expect(r.status).toBe(500);
    expect(r.body.message).toContain('boom');
  });

  it('a second press while a start runs is refused (409), never a second start', async () => {
    let release: () => void = () => undefined;
    let started = 0;
    const { call } = setup(() => new Promise((resolve) => { started += 1; release = () => resolve({ started: true, pid: 1, port: 2 }); }));
    const first = call({ headers: HEADER, body: { mode: 'direct' } });
    const second = await call({ headers: HEADER, body: { mode: 'direct' } });
    expect(second.status).toBe(409);
    expect(second.body.message).toContain('a start is already running');
    release();
    expect((await first).status).toBe(200);
    expect(started).toBe(1);
  });
});
