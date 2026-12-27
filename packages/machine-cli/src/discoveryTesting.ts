import { DISCOVERY_GROUP } from '@wadeck-app/machine-core';
import type { DiscoverySocket } from './discoveryService.js';

// Test double of the LAN: nothing here touches a network.

/** One /24 LAN in memory: a send to the group or the broadcast address reaches every OTHER bound socket; a unicast reaches the host that owns the address. */
export class FakeLan {
  sockets: FakeSocket[] = [];
  sent: { from: string; to: string; port: number; packet: Buffer }[] = [];
  factory(host: string): () => DiscoverySocket {
    return () => new FakeSocket(this, host);
  }
  async settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  }
}
export class FakeSocket implements DiscoverySocket {
  bound = false;
  closed = false;
  memberships: string[] = [];
  private cb: ((msg: Buffer, address: string, port: number) => void) | undefined;
  failBind: string | undefined;
  constructor(
    readonly lan: FakeLan,
    readonly host: string,
  ) {
    lan.sockets.push(this);
  }
  async bind(): Promise<void> {
    if (this.failBind !== undefined) {
      throw new Error(this.failBind);
    }
    this.bound = true;
  }
  addMembership(group: string): void {
    this.memberships.push(group);
  }
  setMulticastInterface(): void {}
  setMulticastLoopback(): void {}
  setBroadcast(): void {}
  async send(packet: Buffer, port: number, address: string): Promise<void> {
    this.lan.sent.push({ from: this.host, to: address, port, packet });
    const wide = address === DISCOVERY_GROUP || address.endsWith('.255');
    for (const s of this.lan.sockets) {
      if (s === this || s.closed || !s.bound || s.cb === undefined) {
        continue;
      }
      if (wide || s.host === address) {
        const cb = s.cb;
        const from = this.host;
        setImmediate(() => cb(Buffer.from(packet), from, 50000));
      }
    }
  }
  onMessage(cb: (msg: Buffer, address: string, port: number) => void): void {
    this.cb = cb;
  }
  close(): void {
    this.closed = true;
    this.bound = false;
  }
}

