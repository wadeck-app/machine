import { createServer, type Server } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendAudit, GENESIS_HASH, summarizeRequests, type Json } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import register from './index.js';
import { makeTempDir, removeTempDir } from './tempDir.testUtil.js';

const DAEMON_TOKEN = 'daemon-health-token-value';
const PEER = '11111111-1111-4111-8111-111111111111';
const SELF = '22222222-2222-4222-8222-222222222222';
const NOW = Math.floor(Date.now() / 1000);
const iso = (offset: number) => new Date((NOW + offset) * 1000).toISOString();

type Handler = (req: unknown, reply: Reply) => unknown;
interface Reply { code(status: number): Reply; send(body: unknown): unknown }
interface Registered { handler: Handler; options: unknown }

let configDir: string;
let servers: Server[];
let previous: string | undefined;

beforeEach(() => {
  configDir = makeTempDir('app-module-machine-requests-');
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

async function call(map: Map<string, Registered>, key: string, req: { headers?: Record<string, string>; body?: unknown } = {}): Promise<{ status: number; body: any }> {
  const route = map.get(key);
  if (route === undefined) {
    throw new Error(`route not registered: ${key}`);
  }
  let status = 200;
  let sent: unknown;
  const reply: Reply = { code(s) { status = s; return reply; }, send(b) { sent = b; return b; } };
  await route.handler({ headers: req.headers ?? {}, params: {}, query: {}, body: req.body }, reply);
  return { status, body: sent };
}

/** A fake daemon that answers named commands and records what it received (command and JSON body). */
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

function realLog(): string[] {
  const entries: Array<Record<string, Json>> = [
    { ts: iso(-300), event: 'refused', source: PEER, reason: 'not-listed', id: 'a', shell: 'sh', command: 'ls' },
    { ts: iso(-100), event: 'refused', source: PEER, reason: 'not-listed', id: 'b', shell: 'sh', command: 'ls' },
    { ts: iso(-50), event: 'accepted', source: PEER, id: 'c', shell: 'sh', command: 'uptime' },
    { ts: iso(-49), event: 'completed', id: 'c', exitCode: 0, timedOut: false, truncated: false, durationMs: 1000 },
  ];
  const out: string[] = [];
  let prev = GENESIS_HASH;
  entries.forEach((entry, seq) => {
    const r = appendAudit({ prevHash: prev, seq, entry });
    out.push(r.line);
    prev = r.hash;
  });
  return out;
}

const localAnswer = (): unknown => {
  const summary = summarizeRequests(realLog(), { now: NOW, isAllowed: () => false, nameOf: () => 'thinkcentre' });
  return { initialized: true, ok: true, self: { uuid: SELF, name: 'target' }, policyMode: 'admin', adminKeyHere: true, logFile: '/x', logPresent: true, now: NOW, summary, problems: [] };
};

describe('GET /requests', () => {
  it('is a plain read route (GET, no PIN, no header): the page and its tab count read it', () => {
    const route = routes().get('GET /requests');
    expect(route).toBeDefined();
    expect(route?.options).toBeUndefined();
  });

  it('answers the pending list and the history of the local machine, with humanized ages', async () => {
    await withDaemon({ requests: localAnswer() });
    const out = await call(routes(), 'GET /requests');
    expect(out.status).toBe(200);
    expect(out.body.count).toBe(1);
    expect(out.body.pending[0]).toMatchObject({ peerText: 'thinkcentre', countText: '2 times', nextCommand: 'machine admin allow target --shell sh -- ls' });
    // Newest first (the run is the latest entry of the audit).
    expect(out.body.history.map((h: { kind: string }) => h.kind)).toEqual(['run', 'refused', 'refused']);
  });

  it('answers 503 with the way to start the daemon when it is not reachable', async () => {
    const out = await call(routes(), 'GET /requests');
    expect(out.status).toBe(503);
    expect(out.body.kind).toBe('daemon_unreachable');
  });

  it('says the daemon is older than the module when it does not know the command', async () => {
    await withDaemon({});
    const out = await call(routes(), 'GET /requests');
    expect(out.status).toBe(502);
    expect(out.body.error).toMatch(/machine cli update/);
  });

  it('answers 409 when this machine is not initialized', async () => {
    await withDaemon({ requests: { initialized: false, message: 'run `machine init --name <name>`' } });
    const out = await call(routes(), 'GET /requests');
    expect(out.status).toBe(409);
    expect(out.body.error).toMatch(/machine init/);
  });
});

describe('POST /requests/remote (a request signed in the browser with the admin key, forwarded to a peer by the daemon)', () => {
  const signed = { body: { v: 1, id: 'x', nonce: 'n', source: SELF, target: PEER, limit: 100, issuedAt: NOW, expiresAt: NOW + 30 }, signature: 'sig' };
  const header = { 'x-machine-module': '1' };
  const peerAnswer = { ok: true, answer: { type: 'requests-list', id: 'x', machine: { uuid: PEER, name: 'laptop' }, policyMode: 'admin', now: NOW, chain: { ok: true }, pendingTotal: 1, allowedNow: 0, truncated: false, waiting: [], pending: [{ peer: SELF, peerName: 'desktop', shell: 'sh', command: 'ls', count: 1, firstSeen: NOW - 60, lastSeen: NOW - 60, reason: 'not-listed' }] } };

  it('is declared sensitive (the PIN of app-core), because it makes the daemon contact another machine', () => {
    expect(routes().get('POST /requests/remote')?.options).toEqual({ effect: 'sensitive' });
  });

  it('refuses a call that does not come from the pages of the module', async () => {
    await withDaemon({ remoteRequests: peerAnswer });
    const out = await call(routes(), 'POST /requests/remote', { body: { machine: 'laptop', request: signed } });
    expect(out.status).toBe(403);
  });

  it('refuses a body without a machine or a signed request, naming what is expected', async () => {
    await withDaemon({ remoteRequests: peerAnswer });
    const out = await call(routes(), 'POST /requests/remote', { headers: header, body: { machine: 'laptop' } });
    expect(out.status).toBe(400);
    expect(out.body.error).toMatch(/machine.*request/s);
  });

  it('forwards the document as is to the daemon and answers the peer rows', async () => {
    const seen = await withDaemon({ remoteRequests: peerAnswer });
    const out = await call(routes(), 'POST /requests/remote', { headers: header, body: { machine: 'laptop', request: signed } });
    expect(seen).toEqual([{ command: 'remoteRequests', body: { peer: 'laptop', request: signed } }]);
    expect(out.status).toBe(200);
    expect(out.body.machine.name).toBe('laptop');
    expect(out.body.pending[0]).toMatchObject({ peerText: 'desktop', nextCommand: 'machine admin allow laptop --shell sh -- ls' });
  });

  it.each([
    ['unknown-peer', 404],
    ['bad-payload', 400],
    ['wrong-target', 400],
    ['source-mismatch', 400],
    ['unreachable', 502],
    ['peer-too-old', 502],
    ['bad-signature', 403],
  ])('maps the failure "%s" to %i and keeps its message', async (reason, status) => {
    await withDaemon({ remoteRequests: { ok: false, reason, message: `because ${reason}` } });
    const out = await call(routes(), 'POST /requests/remote', { headers: header, body: { machine: 'laptop', request: signed } });
    expect(out.status).toBe(status);
    expect(out.body.kind).toBe(reason);
    expect(out.body.error).toBe(`because ${reason}`);
  });
});

// D-requests-peek: the same read WITHOUT the admin key. Nothing is signed in the browser; the target decides from the signed notice-recipients list it holds.
describe('POST /requests/peek (the daemon asks a peer that lists this machine as a notice recipient: no admin key, no signature)', () => {
  const header = { 'x-machine-module': '1' };
  const peerAnswer = { ok: true, answer: { type: 'requests-list', id: 'x', machine: { uuid: PEER, name: 'laptop' }, policyMode: 'admin', now: NOW, chain: { ok: true }, pendingTotal: 1, allowedNow: 0, truncated: false, waiting: [], pending: [{ peer: SELF, peerName: 'desktop', shell: 'sh', command: 'ls', count: 1, firstSeen: NOW - 60, lastSeen: NOW - 60, reason: 'not-listed' }] } };

  // Protection class: sensitive (the app-core PIN) like /requests/remote, which it replaces while the key is locked: it makes the daemon contact another machine and shows what that machine refused.
  it('is declared sensitive (the PIN of app-core), like the signed list it replaces', () => {
    // Listing needs no PIN (MACH-275, user rule): the peek is a read; the signed pull and everything that changes something stay sensitive.
    expect(routes().get('POST /requests/peek')?.options).toEqual({ effect: 'read' });
  });

  it('refuses a call that does not come from the pages of the module', async () => {
    await withDaemon({ remoteRequestsPeek: peerAnswer });
    expect((await call(routes(), 'POST /requests/peek', { body: { machine: 'laptop' } })).status).toBe(403);
  });

  it.each([[{}], [{ machine: '' }], [{ machine: 7 }], [{ machine: 'laptop', limit: 0 }], [{ machine: 'laptop', limit: 'many' }]])('refuses the body %j naming what is expected', async (body) => {
    await withDaemon({ remoteRequestsPeek: peerAnswer });
    const out = await call(routes(), 'POST /requests/peek', { headers: header, body });
    expect(out.status).toBe(400);
    expect(out.body.error).toMatch(/machine/);
  });

  it('forwards only the machine (and the limit) to the daemon: no signature, no document, and answers the peer rows', async () => {
    const seen = await withDaemon({ remoteRequestsPeek: peerAnswer });
    const out = await call(routes(), 'POST /requests/peek', { headers: header, body: { machine: 'laptop', request: { body: {}, signature: 'x' }, other: 1 } });
    expect(seen).toEqual([{ command: 'remoteRequestsPeek', body: { peer: 'laptop' } }]);
    expect(out.status).toBe(200);
    expect(out.body.machine.name).toBe('laptop');
    expect(out.body.pending[0]).toMatchObject({ peerText: 'desktop', nextCommand: 'machine admin allow laptop --shell sh -- ls' });
  });

  it('passes the limit when given', async () => {
    const seen = await withDaemon({ remoteRequestsPeek: peerAnswer });
    await call(routes(), 'POST /requests/peek', { headers: header, body: { machine: 'laptop', limit: 20 } });
    expect(seen).toEqual([{ command: 'remoteRequestsPeek', body: { peer: 'laptop', limit: 20 } }]);
  });

  it.each([
    ['unknown-peer', 404],
    ['bad-payload', 400],
    ['not-a-recipient', 403],
    ['recipients-unreadable', 502],
    ['unreachable', 502],
    ['peer-too-old', 502],
    ['rate-limited', 429],
  ])('maps the failure "%s" to %i and keeps its message', async (reason, status) => {
    await withDaemon({ remoteRequestsPeek: { ok: false, reason, message: `because ${reason}` } });
    const out = await call(routes(), 'POST /requests/peek', { headers: header, body: { machine: 'laptop' } });
    expect(out.status).toBe(status);
    expect(out.body.kind).toBe(reason);
    expect(out.body.error).toBe(`because ${reason}`);
  });
});

// MACH-174 D1: the page signs a `policy-read` document with the admin key IN THE BROWSER; the daemon reads the policy the target enforces now and verifies it.
describe('POST /policy-read (a read signed in the browser, forwarded by the daemon, answers the verified base or the choice to sign on the last copy)', () => {
  const signed = { body: { v: 1, id: 'x', nonce: 'n', source: SELF, target: PEER, issuedAt: NOW, expiresAt: NOW + 30 }, signature: 'sig' };
  const header = { 'x-machine-module': '1' };
  const verified = { ok: true, read: true, target: { uuid: PEER, name: 'laptop' }, version: 3, highestSeen: 3, current: null, notes: [], cache: { change: 'replaced' } };
  const choice = { ok: true, read: false, target: { uuid: PEER, name: 'laptop' }, reason: 'unreachable', message: 'laptop is not reachable', fix: 'start laptop and reload', notes: [], copy: { version: 2, current: null } };

  it('is declared sensitive (the PIN of app-core), because it makes the daemon contact another machine', () => {
    expect(routes().get('POST /policy-read')?.options).toEqual({ effect: 'sensitive' });
  });

  it('refuses a call that does not come from the pages of the module', async () => {
    await withDaemon({ policyRead: verified });
    const out = await call(routes(), 'POST /policy-read', { body: { machine: 'laptop', request: signed } });
    expect(out.status).toBe(403);
  });

  it('refuses a body without a machine or a signed request, naming what is expected', async () => {
    await withDaemon({ policyRead: verified });
    const out = await call(routes(), 'POST /policy-read', { headers: header, body: { machine: 'laptop' } });
    expect(out.status).toBe(400);
    expect(out.body.error).toMatch(/machine.*request/s);
  });

  it('forwards the document as is and answers the verified base', async () => {
    const seen = await withDaemon({ policyRead: verified });
    const out = await call(routes(), 'POST /policy-read', { headers: header, body: { machine: 'laptop', request: signed } });
    expect(seen).toEqual([{ command: 'policyRead', body: { peer: 'laptop', request: signed } }]);
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ read: true, version: 3 });
  });

  it('answers an unreachable or old-build target as a STATE (200, read false, with the fix), not as an error', async () => {
    await withDaemon({ policyRead: choice });
    const out = await call(routes(), 'POST /policy-read', { headers: header, body: { machine: 'laptop', request: signed } });
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ read: false, reason: 'unreachable', fix: 'start laptop and reload', copy: { version: 2 } });
  });

  it.each([
    ['unknown-peer', 404],
    ['bad-payload', 400],
    ['wrong-target', 400],
    ['source-mismatch', 400],
    ['bad-signature', 403],
    ['no-admin', 403],
    ['rate-limited', 429],
    ['mode-local', 502],
  ])('maps the refusal "%s" to %i and keeps its message', async (reason, status) => {
    await withDaemon({ policyRead: { ok: false, reason, message: `because ${reason}` } });
    const out = await call(routes(), 'POST /policy-read', { headers: header, body: { machine: 'laptop', request: signed } });
    expect(out.status).toBe(status);
    expect(out.body.kind).toBe(reason);
    expect(out.body.error).toBe(`because ${reason}`);
  });
});

// MACH-250: a peer that does not answer (it sleeps) still lists what is kept here for its owner; any other failure stays the failure it is.
describe('the remote listings when the peer does not answer (kept: last read, requests sent)', () => {
  const header = { 'x-machine-module': '1' };
  const signed = { body: { v: 1, id: 'x', nonce: 'n', source: SELF, target: PEER, issuedAt: NOW, expiresAt: NOW + 30 }, signature: 'sig' };
  const failure = { ok: false, reason: 'unreachable', message: 'cannot reach laptop: cannot connect to "laptop" at 10.0.0.2:4000 (timeout)' };
  const sentRecord = (() => {
    const wire = { v: 1, name: 'sbx ssh', entries: [{ id: 'a', shell: 'sh', text: 'flow status' }] };
    return wire;
  })();
  const kept = async () => {
    const { allowSetDigest, manifestToWire, parseManifest } = await import('@wadeck-app/machine-core');
    const parsed = parseManifest(JSON.stringify(sentRecord), 'sh');
    if (!parsed.ok) {
      throw new Error('invalid');
    }
    const view = { id: '5a4e28ba-2fa1-4d3b-a3f4-0123456789ab', peer: SELF, peerName: 'desktop', digest: allowSetDigest(parsed.manifest), name: 'sbx ssh', createdAt: NOW - 600, expiresAt: NOW + 80_000, declined: [], manifest: manifestToWire(parsed.manifest) };
    return { ok: true, peer: { uuid: PEER, name: 'laptop' }, self: { uuid: SELF, name: 'desktop' }, now: NOW, sent: [{ state: 'pending-delivery', sentAt: NOW - 600, view }], warnings: [] };
  };

  it.each([['POST /requests/remote', 'remoteRequests', { machine: 'laptop', request: signed }], ['POST /requests/peek', 'remoteRequestsPeek', { machine: 'laptop' }]])('%s: lists what is kept (200) and says the machine did not answer', async (route, command, body) => {
    const seen = await withDaemon({ [command]: failure, remoteRequestsKept: await kept(), allowContext: { ok: true, current: null } });
    const out = await call(routes(), route, { headers: header, body });
    expect(out.status).toBe(200);
    expect(out.body.offline).toMatchObject({ kind: 'unreachable', message: failure.message });
    expect(out.body.sets).toHaveLength(1);
    expect(out.body.sets[0]).toMatchObject({ name: 'sbx ssh', provenance: { kind: 'pending-delivery' } });
    expect(seen.map((s) => s.command)).toContain('remoteRequestsKept');
    expect(seen.find((s) => s.command === 'remoteRequestsKept')?.body).toEqual({ peer: 'laptop' });
  });

  it('nothing kept: the failure stays the failure (502, its message)', async () => {
    await withDaemon({ remoteRequestsPeek: failure, remoteRequestsKept: { ...(await kept()), sent: [] } });
    const out = await call(routes(), 'POST /requests/peek', { headers: header, body: { machine: 'laptop' } });
    expect(out.status).toBe(502);
    expect(out.body.error).toBe(failure.message);
  });

  it('a daemon older than the module (no kept command): the failure stays the failure', async () => {
    await withDaemon({ remoteRequestsPeek: failure });
    const out = await call(routes(), 'POST /requests/peek', { headers: header, body: { machine: 'laptop' } });
    expect(out.status).toBe(502);
    expect(out.body.error).toBe(failure.message);
  });

  it.each([['not-a-recipient', 403], ['peer-too-old', 502], ['bad-signature', 403]])('a refusal (%s) is never replaced by a copy: the daemon is not asked what is kept', async (reason, status) => {
    const seen = await withDaemon({ remoteRequestsPeek: { ok: false, reason, message: `because ${reason}` }, remoteRequestsKept: await kept() });
    const out = await call(routes(), 'POST /requests/peek', { headers: header, body: { machine: 'laptop' } });
    expect(out.status).toBe(status);
    expect(seen.map((s) => s.command)).not.toContain('remoteRequestsKept');
  });
});

// MACH-250: the Wake button. The daemon never wakes by itself; this route is the click of the person.
describe('POST /wake (the person asked to wake one machine)', () => {
  const header = { 'x-machine-module': '1' };

  it('is declared sensitive (the PIN of app-core): it makes the daemon send packets on the network', () => {
    expect(routes().get('POST /wake')?.options).toEqual({ effect: 'sensitive' });
  });

  it('refuses a call that does not come from the pages of the module, and a body without a machine', async () => {
    await withDaemon({ wakePeer: { ok: true } });
    expect((await call(routes(), 'POST /wake', { body: { machine: 'laptop' } })).status).toBe(403);
    const bad = await call(routes(), 'POST /wake', { headers: header, body: { machine: 7 } });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/machine/);
  });

  it('forwards only the machine to the daemon and answers what it answered', async () => {
    const seen = await withDaemon({ wakePeer: { ok: true, peer: { uuid: PEER, name: 'laptop' }, woke: true, address: '10.0.0.2:4000' } });
    const out = await call(routes(), 'POST /wake', { headers: header, body: { machine: 'laptop', other: 1 } });
    expect(seen).toEqual([{ command: 'wakePeer', body: { peer: 'laptop' } }]);
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ ok: true, woke: true });
  });

  it('MACH-260: forwards ifConfigured, the question the page asks before it signs', async () => {
    const seen = await withDaemon({ wakePeer: { ok: true, peer: { uuid: PEER, name: 'laptop' }, woke: false, address: '', skipped: true } });
    await call(routes(), 'POST /wake', { headers: header, body: { machine: 'laptop', ifConfigured: true } });
    expect(seen).toEqual([{ command: 'wakePeer', body: { peer: 'laptop', ifConfigured: true } }]);
  });

  it.each([
    ['unknown-peer', 404],
    ['no-wake-setup', 409],
    ['no-answer', 504],
    ['failed', 502],
  ])('maps the failure "%s" to %i and keeps its message', async (reason, status) => {
    await withDaemon({ wakePeer: { ok: false, reason, message: `because ${reason}` } });
    const out = await call(routes(), 'POST /wake', { headers: header, body: { machine: 'laptop' } });
    expect(out.status).toBe(status);
    expect(out.body.kind).toBe(reason);
    expect(out.body.error).toBe(`because ${reason}`);
  });
});

describe('GET /requests: requests-settings.json (decision 212)', () => {
  it('follows refusedKeepDays of this machine', async () => {
    writeFileSync(join(configDir, 'requests-settings.json'), '{"v":1,"refusedKeepDays":7}');
    await withDaemon({ requests: localAnswer() });
    const out = await call(routes(), 'GET /requests');
    expect(out.status).toBe(200);
    expect(out.body.refusedKeepDays).toBe(7);
  });

  it('fails with the path of a damaged file and the fix', async () => {
    writeFileSync(join(configDir, 'requests-settings.json'), '{"v":1,"refusedKeepDays":0}');
    await withDaemon({ requests: localAnswer() });
    const out = await call(routes(), 'GET /requests');
    expect(out.status).toBe(500);
    expect(out.body.kind).toBe('bad_settings');
    expect(out.body.error).toContain(join(configDir, 'requests-settings.json'));
  });
});
