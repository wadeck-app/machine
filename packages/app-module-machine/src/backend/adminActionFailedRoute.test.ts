import { createServer, type Server } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import register from './index.js';
import { makeTempDir, removeTempDir } from './tempDir.testUtil.js';

// POST /admin-action-failed (decision 125): the page reports an admin action that failed in the browser (derivation, signature) or at the daemon, so that it leaves ONE line in
// the audit log of this machine. The route carries a bounded report: no passphrase, no key, no signature, no payload. It sets `via: page` itself (the page cannot claim another
// origin) and the daemon validates the report again.

const DAEMON_TOKEN = 'daemon-health-token-value';
const HEADER = { 'x-machine-module': '1' };
const UUID = '0b8a7a52-7f0d-4f0e-8a56-2f0d3a1c9e11';
const ROUTE = 'POST /admin-action-failed';
const REPORT = { action: 'allow', stage: 'derive', reason: 'not-signable', message: 'token 2 is not a valid fixed word', target: { uuid: UUID, name: 'mac-m2' }, shell: 'sh', command: 'git <name>' };

type Handler = (req: unknown, reply: Reply) => unknown;
interface Reply { code(status: number): Reply; send(body: unknown): unknown }
interface Registered { handler: Handler; options: unknown }

let configDir: string;
let servers: Server[];
let previous: string | undefined;
let events: string[];

beforeEach(() => {
  configDir = makeTempDir('app-module-machine-admin-failed-');
  servers = [];
  events = [];
  previous = process.env['MACHINE_CONFIG_DIR'];
  process.env['MACHINE_CONFIG_DIR'] = configDir;
});
afterEach(async () => {
  if (previous === undefined) {
    delete process.env['MACHINE_CONFIG_DIR'];
  } else {
    process.env['MACHINE_CONFIG_DIR'] = previous;
  }
  await Promise.all(servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
  removeTempDir(configDir);
});

function routes(): Map<string, Registered> {
  const map = new Map<string, Registered>();
  register({ registerRoute: (method: string, path: string, handler: Handler, options?: unknown) => { map.set(`${method} ${path}`, { handler, options }); } } as never);
  return map;
}

async function call(req: { headers?: Record<string, string>; body?: unknown }): Promise<{ status: number; body: any }> {
  const route = routes().get(ROUTE);
  if (route === undefined) {
    throw new Error(`route not registered: ${ROUTE}`);
  }
  let status = 200;
  let sent: unknown;
  const reply: Reply = { code(s) { status = s; return reply; }, send(b) { sent = b; return b; } };
  await route.handler({ headers: req.headers ?? {}, params: {}, query: {}, body: req.body }, reply);
  return { status, body: sent };
}

async function startDaemon(answers: Record<string, unknown>): Promise<Array<{ command: string; body: unknown }>> {
  const bodies: Array<{ command: string; body: unknown }> = [];
  const daemon = createServer((req, res) => {
    let text = '';
    req.on('data', (c: Buffer) => { text += c.toString(); });
    req.on('end', () => {
      const command = (req.url ?? '').slice(1);
      events.push(`daemon-${command}`);
      bodies.push({ command, body: text === '' ? undefined : JSON.parse(text) });
      const known = req.headers.authorization === `Bearer ${DAEMON_TOKEN}` && command in answers;
      res.writeHead(known ? 200 : 404, { 'content-type': 'application/json' });
      res.end(JSON.stringify(known ? { result: answers[command] } : { error: `Unknown command: ${command}` }));
    });
  });
  servers.push(daemon);
  await new Promise<void>((resolve) => daemon.listen(0, '127.0.0.1', resolve));
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, 'daemon.port.json'), JSON.stringify({ pid: process.pid, port: (daemon.address() as { port: number }).port, peerPort: 1 }));
  writeFileSync(join(configDir, 'health_token'), DAEMON_TOKEN);
  return bodies;
}

describe('POST /admin-action-failed', () => {
  it('is a sensitive route like the other admin routes (the app-core PIN)', () => {
    expect(routes().get(ROUTE)?.options).toEqual({ effect: 'sensitive' });
  });

  it('without the module header: 403, no daemon call', async () => {
    await startDaemon({ adminActionFailed: { ok: true } });
    expect((await call({ body: REPORT })).status).toBe(403);
    expect(events).toEqual([]);
  });

  it('forwards the report to the daemon command with via: page, set by the route, and answers ok', async () => {
    const bodies = await startDaemon({ adminActionFailed: { ok: true } });
    const out = await call({ headers: HEADER, body: REPORT });
    expect(out).toEqual({ status: 200, body: { ok: true } });
    expect(bodies).toEqual([{ command: 'adminActionFailed', body: { ...REPORT, via: 'page' } }]);
  });

  it.each([
    ['a via claimed by the page', { ...REPORT, via: 'cli' }],
    ['a passphrase', { ...REPORT, passphrase: 'x' }],
    ['a signature', { ...REPORT, signature: 'abc' }],
    ['an action outside the list', { ...REPORT, action: 'format-disk' }],
    ['a command on an action that has none', { ...REPORT, action: 'revoke' }],
    ['a bad uuid', { ...REPORT, target: { uuid: 'nope' } }],
    ['no message', { action: 'allow', stage: 'derive', reason: 'x-y' }],
    ['a message that is not text', { ...REPORT, message: { a: 1 } }],
    ['no body', undefined],
    ['a list', []],
  ])('refuses %s with a 400 that names the rule, before any daemon call', async (_name, body) => {
    await startDaemon({ adminActionFailed: { ok: true } });
    const out = await call({ headers: HEADER, body });
    expect(out.status).toBe(400);
    expect(out.body.kind).toBe('bad_request');
    expect(out.body.error.length).toBeGreaterThan(20);
    expect(events).toEqual([]);
  });

  it('refuses a body beyond 64 KiB before it looks at it', async () => {
    await startDaemon({ adminActionFailed: { ok: true } });
    const out = await call({ headers: HEADER, body: { ...REPORT, message: 'x'.repeat(70_000) } });
    expect(out.status).toBe(400);
    expect(out.body.error).toMatch(/too large|too long/);
    expect(events).toEqual([]);
  });

  it('keeps the reason and the message of a refusal of the daemon, with a status per reason (the page shows them: never silent)', async () => {
    const cases: Array<[string, number]> = [['bad-payload', 400], ['rate-limited', 429], ['audit-unavailable', 503]];
    for (const [reason, status] of cases) {
      await startDaemon({ adminActionFailed: { ok: false, reason, message: `cause of ${reason}: fix it` } });
      const out = await call({ headers: HEADER, body: REPORT });
      expect(out.status, reason).toBe(status);
      expect(out.body.error).toBe(`cause of ${reason}: fix it`);
    }
  });

  it('a daemon that is not running is a loud 503 naming the fix', async () => {
    const out = await call({ headers: HEADER, body: REPORT });
    expect(out.status).toBe(503);
    expect(out.body.error).toMatch(/daemon/);
  });
});
