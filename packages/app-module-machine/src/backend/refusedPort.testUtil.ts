import { connect, createServer } from 'node:net';
import { getErrorMessage } from '@wadeck-app/machine-core';

// Test helper (named *.testUtil.ts: not a test file, never part of the module).
//
// A port that a test server just released is NOT guaranteed to stay free: Windows hands ephemeral ports out again quickly, and another test of the same run may bind it
// and answer (a 401 instead of "connection refused"). So a port is taken as "dead" only after a real connect attempt on it was refused, checked right before use, and
// a port that answers is replaced by a new one (bounded, then a loud error). The window between the check and the use is a few milliseconds instead of a whole test.

export type PortProbe = (port: number) => Promise<'refused' | 'answered'>;

export interface RefusedPortOptions {
  /** Maximum number of candidate ports tried. Default 20. */
  attempts?: number;
  /** Gives a candidate port (default: bind port 0 on 127.0.0.1, read the port, close). */
  reserve?: () => Promise<number>;
  /** Says if a connect attempt on the port is refused (default: a real TCP connect on 127.0.0.1). Throws on anything else (timeout, other error). */
  probe?: PortProbe;
}

async function reserveEphemeralPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('refusedPort: the OS gave no port number for 127.0.0.1');
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
}

function connectProbe(port: number): Promise<'refused' | 'answered'> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port });
    // The socket's own idle timeout: no connect and no error within 5 s.
    socket.setTimeout(5000, () => { socket.destroy(); reject(new Error(`refusedPort: the connect attempt on 127.0.0.1:${port} neither connected nor failed within 5000 ms`)); });
    socket.once('connect', () => { socket.destroy(); resolve('answered'); });
    socket.once('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'ECONNREFUSED') {
        resolve('refused');
      } else {
        reject(new Error(`refusedPort: the connect attempt on 127.0.0.1:${port} failed with ${e.code ?? 'an error'} (${getErrorMessage(e)}), not ECONNREFUSED`));
      }
    });
  });
}

/** A loopback port on which a connect attempt was just refused: nothing listens there. Use it as a "stale" or "down" address. */
export async function refusedPort(options: RefusedPortOptions = {}): Promise<number> {
  const attempts = options.attempts ?? 20;
  const reserve = options.reserve ?? reserveEphemeralPort;
  const probe = options.probe ?? connectProbe;
  const tried: number[] = [];
  for (let i = 0; i < attempts; i++) {
    const port = await reserve();
    tried.push(port);
    if ((await probe(port)) === 'refused') {
      return port;
    }
  }
  throw new Error(`refusedPort: no refused port after ${attempts} attempts (tried ${tried.join(', ')}): something answers on every candidate port of 127.0.0.1, check what runs on this machine`);
}
