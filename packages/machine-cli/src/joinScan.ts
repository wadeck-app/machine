import { networkInterfaces } from 'node:os';
import type { AddressEntry, Candidate } from '@wadeck-app/machine-core';
import { DISCOVERY_PORT } from '@wadeck-app/machine-core';
import { realDiscoverySocket, scanLan } from './discoveryService.js';

// `machine join` with no --via and no relay (lan-discovery.md 6): scan, list, the user picks (never auto-picked), then the unchanged PIN flow.

export type ScanFn = () => Promise<{ candidates: Candidate[]; omitted: number }>;

/** The real scan: nothing but the fixed 64-byte datagram, on every eligible interface. */
export const realScan: ScanFn = () => scanLan({ socket: realDiscoverySocket, interfaces: () => networkInterfaces() as never });

export type ScanPick = { ok: true; address: AddressEntry; name: string; /** The short fingerprint the list showed: announced, NOT verified. */ fingerprint: string } | { ok: false; message: string };

const VIA = 'give the address yourself: `machine join --via <host:port>` (printed by `machine admin invite` on the machine of the network)';

export const nobodyAnswered = (): string =>
  `no machine answered the scan of the LAN (3 s). Possible causes: no machine of the network is showing a PIN (discovery answers while \`machine admin invite\` has a window open, or all the time after \`machine discovery enable\` there; its daemon must run), UDP ${DISCOVERY_PORT} is blocked by a firewall, the Wi-Fi isolates clients, or the other machine is on another network. Fixes: run \`machine admin invite\` there and \`machine join\` again; ${VIA}; or join through a relay: \`machine join <relay>\``;

/** Scans, prints the list and asks which machine shows the PIN. Never picks by itself. */
export async function pickFromScan(o: { scan: ScanFn; ask: (label: string) => Promise<string>; say: (text: string) => void }): Promise<ScanPick> {
  o.say('\n  Looking for machines on this LAN, about 3 s...\n');
  let found: Awaited<ReturnType<ScanFn>>;
  try {
    found = await o.scan();
  } catch (e) {
    return { ok: false, message: `${(e as Error).message}. To go on without the scan, ${VIA}` };
  }
  if (found.candidates.length === 0) return { ok: false, message: nobodyAnswered() };
  const width = Math.max(...found.candidates.map((c) => c.name.length));
  const addressWidth = Math.max(...found.candidates.map((c) => `${c.host}:${c.port}`.length));
  // One machine per line, the number to type first, the columns aligned.
  o.say(`\n  ${found.candidates.length === 1 ? '1 machine answered' : `${found.candidates.length} machines answered`}:\n\n`);
  // The fingerprint of the list is announced by the machine, not verified (the next screen shows the real one): the column says so and the value ends with `-...` (it is cut).
  o.say(`      #   ${'Machine'.padEnd(width)}   ${'Address'.padEnd(addressWidth)}   Announced\n`);
  found.candidates.forEach((c, i) => o.say(`      ${i + 1}   ${c.name.padEnd(width)}   ${`${c.host}:${c.port}`.padEnd(addressWidth)}   ${c.fingerprint}-...\n`));
  if (found.omitted > 0) o.say(`\n  [info] ${found.omitted} more answered and are not shown (at most 2 per address, 16 in all). To reach one, run:   machine join --via <host:port>\n`);
  o.say('\n');
  let typed: string;
  try {
    typed = (await o.ask(`  Machine to join${found.candidates.length > 1 ? `, 1-${found.candidates.length}` : ''} (Enter cancels): `)).trim();
  } catch (e) {
    return { ok: false, message: `cannot ask which machine to join (${(e as Error).message}): run \`machine join\` in a terminal, or ${VIA}` };
  }
  if (typed === '') return { ok: false, message: `cancelled: nothing was sent to any machine. Run \`machine join\` again, or ${VIA}` };
  const index = /^\d+$/.test(typed) ? Number(typed) : Number.NaN;
  const chosen = found.candidates[index - 1];
  if (chosen === undefined) return { ok: false, message: `"${typed}" is not in the list (1 to ${found.candidates.length}): nothing was sent. Run \`machine join\` again` };
  return { ok: true, address: { host: chosen.host, port: chosen.port }, name: chosen.name, fingerprint: chosen.fingerprint };
}
