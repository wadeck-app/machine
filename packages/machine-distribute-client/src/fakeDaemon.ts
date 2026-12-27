import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { getErrorMessage } from './errors.js';

// A loopback daemon for the tests: the same HTTP shape as the daemon-kit server (POST /<command>, bearer token of <configDir>/health_token, port file config.port, answer
// { result }, 404 for an unknown command, 401 for a bad token). Not part of the published package.

export type Handler = (payload: unknown) => unknown | Promise<unknown>;

export interface FakeDaemon {
  configDir: string;
  port: number;
  /** Every request received, in order. */
  requests: { command: string; payload: unknown }[];
  /** Closes the server and cuts the held connections, as a crashing daemon does. */
  stop(): Promise<void>;
  /** Starts the server again on the same port and configDir with new handlers. */
  restart(handlers: Record<string, Handler>): Promise<void>;
  /** Removes the config dir. */
  dispose(): Promise<void>;
}

export async function startFakeDaemon(handlers: Record<string, Handler>, existingConfigDir?: string): Promise<FakeDaemon> {
  const configDir = existingConfigDir ?? (await fs.mkdtemp(path.join(os.tmpdir(), 'machine-sdk-')));
  await fs.writeFile(path.join(configDir, 'health_token'), 'test-token', 'utf8');
  const requests: FakeDaemon['requests'] = [];
  let current = handlers;
  let server: http.Server | undefined;
  let port = 0;

  const listen = async (): Promise<void> => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => {
        body += c.toString('utf8');
      });
      req.on('end', () => {
        const send = (status: number, json: unknown): void => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(json));
        };
        if (req.headers.authorization !== 'Bearer test-token') {
          send(401, { error: 'Unauthorized' });
          return;
        }
        const command = (req.url ?? '').slice(1);
        const payload: unknown = body === '' ? undefined : JSON.parse(body);
        requests.push({ command, payload });
        const handler = current[command];
        if (handler === undefined) {
          send(404, { error: `Unknown command: ${command}` });
          return;
        }
        Promise.resolve(handler(payload)).then(
          (result) => send(200, { result }),
          (e: unknown) => send(500, { error: getErrorMessage(e) }),
        );
      });
    });
    await new Promise<void>((resolve, reject) => {
      server!.once('error', reject);
      server!.listen(port, '127.0.0.1', resolve);
    });
    port = (server.address() as { port: number }).port;
    await fs.writeFile(path.join(configDir, 'config.port'), JSON.stringify({ sdkVersion: 1, port, pid: process.pid, startedAt: new Date().toISOString() }), 'utf8');
  };

  const close = async (): Promise<void> => {
    const s = server;
    server = undefined;
    if (s === undefined) {
      return;
    }
    s.closeAllConnections();
    await new Promise<void>((resolve) => s.close(() => resolve()));
  };

  await listen();
  return {
    configDir,
    get port() {
      return port;
    },
    requests,
    stop: close,
    async restart(next) {
      await close();
      current = next;
      await listen();
    },
    async dispose() {
      await close();
      await fs.rm(configDir, { recursive: true, force: true });
    },
  };
}
