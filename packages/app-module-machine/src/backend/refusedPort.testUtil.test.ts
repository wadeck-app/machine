import { connect } from 'node:net';
import { describe, expect, it } from 'vitest';
import { refusedPort, type PortProbe } from './refusedPort.testUtil.js';

describe('refusedPort', () => {
  it('returns a port on which a real connect attempt is refused', async () => {
    const port = await refusedPort();
    const outcome = await new Promise<string>((resolve) => {
      const socket = connect({ host: '127.0.0.1', port });
      socket.once('connect', () => { socket.destroy(); resolve('connected'); });
      socket.once('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? 'error'));
    });
    expect(outcome).toBe('ECONNREFUSED');
  });

  it('skips a port that something answers on and takes the next candidate', async () => {
    const probed: number[] = [];
    const ports = [4001, 4002, 4003];
    const probe: PortProbe = async (port) => { probed.push(port); return port === 4003 ? 'refused' : 'answered'; };
    const port = await refusedPort({ reserve: async () => ports.shift() as number, probe });
    expect(port).toBe(4003);
    expect(probed).toEqual([4001, 4002, 4003]);
  });

  it('fails loudly after the bounded number of attempts, naming the ports tried', async () => {
    let next = 5000;
    const probe: PortProbe = async () => 'answered';
    await expect(refusedPort({ attempts: 3, reserve: async () => next++, probe })).rejects.toThrow(/no refused port after 3 attempts.*5000.*5001.*5002/s);
  });

  it('does not swallow an unexpected probe failure', async () => {
    const probe: PortProbe = async () => { throw new Error('probe broke'); };
    await expect(refusedPort({ reserve: async () => 5000, probe })).rejects.toThrow('probe broke');
  });
});
