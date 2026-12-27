import { createServer, type Server } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import register from './index.js';
import { makeTempDir, removeTempDir } from './tempDir.testUtil.js';

// `machine admin invite` from the page (relay-free.md section 10): the routes only carry the daemon commands introductionOpen / introductionStatus / introductionClose. The PIN (4 digits) is in the
// answer of the opening ONLY (shown once, never kept by the module); opening and closing make the machine act: sensitive (the app-core PIN) plus the module header.

const DAEMON_TOKEN = 'daemon-health-token-value';
const HEADER = { 'x-machine-module': '1' };

type Handler = (req: unknown, reply: Reply) => unknown;
interface Reply { code(status: number): Reply; send(body: unknown): unknown }
interface Registered { handler: Handler; options: unknown }

let configDir: string;
let servers: Server[];
let previous: string | undefined;

beforeEach(() => {
  configDir = makeTempDir('app-module-machine-introduction-');
  servers = [];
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

async function call(route: string, req: { headers?: Record<string, string>; body?: unknown } = {}): Promise<{ status: number; body: any }> {
  const found = routes().get(route);
  if (found === undefined) {
    throw new Error(`route not registered: ${route}`);
  }
  let status = 200;
  let sent: unknown;
  const reply: Reply = { code(s) { status = s; return reply; }, send(b) { sent = b; return b; } };
  await found.handler({ headers: req.headers ?? {}, params: {}, query: {}, body: req.body }, reply);
  return { status, body: sent };
}

async function withDaemon(answers: Record<string, unknown>): Promise<Array<{ command: string; body: unknown }>> {
  const seen: Array<{ command: string; body: unknown }> = [];
  const server = createServer((req, res) => {
    let text = '';
    req.on('data', (c: Buffer) => { text += c.toString(); });
    req.on('end', () => {
      const command = (req.url ?? '').slice(1);
      seen.push({ command, body: text === '' ? undefined : JSON.parse(text) });
      const known = req.headers.authorization === `Bearer ${DAEMON_TOKEN}` && command in answers;
      res.writeHead(known ? 200 : 404, { 'content-type': 'application/json' });
      res.end(JSON.stringify(known ? { result: answers[command] } : { error: `Unknown command: ${command}` }));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('no port');
  }
  writeFileSync(join(configDir, 'daemon.port.json'), JSON.stringify({ pid: process.pid, port: address.port, peerPort: 1 }));
  writeFileSync(join(configDir, 'health_token'), DAEMON_TOKEN);
  return seen;
}

const OPENED = { ok: true, pin: '0427', minutes: 15, expiresAt: 1_800_000_900, addresses: ['192.168.1.20:47921'] };

describe('POST /introduction (open)', () => {
  it('is sensitive and needs the module header; without it the daemon is not asked', async () => {
    expect(routes().get('POST /introduction')?.options).toEqual({ effect: 'sensitive' });
    const seen = await withDaemon({ introductionOpen: OPENED });
    const out = await call('POST /introduction', {});
    expect(out.status).toBe(403);
    expect(out.body.kind).toBe('module_header');
    expect(seen).toEqual([]);
  });

  it('forwards only the number of minutes and answers the PIN once with its expiry and addresses (field `pin`, no `key`)', async () => {
    const seen = await withDaemon({ introductionOpen: OPENED });
    const out = await call('POST /introduction', { headers: HEADER, body: { minutes: 5, relay: 'https://evil.example' } });
    expect(out).toEqual({ status: 200, body: OPENED });
    expect(out.body.pin).toMatch(/^\d{4}$/);
    expect(out.body).not.toHaveProperty('key');
    expect(seen).toEqual([{ command: 'introductionOpen', body: { minutes: 5 } }]);
  });

  it('the PIN is not kept by the module: a second open answers what the daemon says then, and the status route never shows the first PIN', async () => {
    await withDaemon({ introductionOpen: OPENED, introductionStatus: { ok: true, open: true, expiresAt: 1_800_000_900, failures: 1 } });
    await call('POST /introduction', { headers: HEADER });
    const status = await call('GET /introduction');
    expect(JSON.stringify(status.body)).not.toContain(OPENED.pin);
  });

  it('a body that is not a number of minutes is refused before the daemon is asked, with the rule', async () => {
    const seen = await withDaemon({ introductionOpen: OPENED });
    const out = await call('POST /introduction', { headers: HEADER, body: { minutes: 'ten' } });
    expect(out.status).toBe(400);
    expect(out.body.error).toMatch(/minutes/);
    expect(seen).toEqual([]);
  });

  it.each([
    ['no-daemon', 409],
    ['no-admin-key', 409],
    ['not-enrolled', 409],
    ['already-open', 409],
    ['bad-minutes', 400],
  ])('the refusal %s is HTTP %i and keeps the daemon sentence (cause and fix)', async (reason, status) => {
    await withDaemon({ introductionOpen: { ok: false, reason, message: `why ${reason}` } });
    const out = await call('POST /introduction', { headers: HEADER });
    expect(out.status).toBe(status);
    expect(out.body).toMatchObject({ status, kind: reason, error: `why ${reason}` });
  });
});

describe('GET /introduction (status) and POST /introduction/close', () => {
  it('the status is a plain read and never carries a PIN', async () => {
    expect(routes().get('GET /introduction')?.options).toBeUndefined();
    const seen = await withDaemon({ introductionStatus: { ok: true, open: true, expiresAt: 1_800_000_600, failures: 0 } });
    const out = await call('GET /introduction');
    expect(out).toEqual({ status: 200, body: { ok: true, open: true, expiresAt: 1_800_000_600, failures: 0 } });
    expect(seen).toEqual([{ command: 'introductionStatus', body: undefined }]);
    expect(JSON.stringify(out.body)).not.toContain(OPENED.pin);
    expect(out.body).not.toHaveProperty('pin');
  });

  it('closing is sensitive, needs the header and asks introductionClose', async () => {
    expect(routes().get('POST /introduction/close')?.options).toEqual({ effect: 'sensitive' });
    const seen = await withDaemon({ introductionClose: { ok: true, open: false, closedBecause: 'closed', failures: 0 } });
    expect((await call('POST /introduction/close', {})).status).toBe(403);
    const out = await call('POST /introduction/close', { headers: HEADER });
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ open: false, closedBecause: 'closed' });
    expect(seen).toEqual([{ command: 'introductionClose', body: undefined }]);
  });

  it('the daemon down is the usual 503 with its fix', async () => {
    const out = await call('GET /introduction');
    expect(out.status).toBe(503);
    expect(out.body.kind).toBe('daemon_unreachable');
  });
});
