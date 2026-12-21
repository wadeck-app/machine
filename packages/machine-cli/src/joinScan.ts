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

/** Nobody answered: what was searched and what to do on the other machine, in three short lines (the causes are in the join log and in relay-free.md). */
export const nobodyAnswered = (): string =>
  'no machine answered on this LAN (3 s).\n  On the other machine run `machine admin invite`, then run `machine join` here again.\n  Or give its address: `machine join --via <host:port>` (printed by `machine admin invite`).';

/** The long form for `machine discovery scan` (a diagnostic command: the causes belong there, not in `machine join`). */
export const nobodyAnsweredDetailed = (): string =>
  `no machine answered the scan of the LAN (3 s). Possible causes: no machine of the network is showing a PIN (discovery answers while \`machine admin invite\` has a window open, or all the time after \`machine discovery enable\` there; its daemon must run), UDP ${DISCOVERY_PORT} is blocked by a firewall, the Wi-Fi isolates clients, or the other machine is on another network. Fixes: run \`machine admin invite\` there and \`machine join\` again; ${VIA}; or join through a relay: \`machine join <relay>\``;

/** The most times the question is asked again after a wrong answer: a prompt fed by something else than a person must end. */
const MAX_ASKS = 5;

const rangeText = (n: number): string => (n === 1 ? '1' : `1-${n}`);

/** Scans, prints the list and asks which machine shows the PIN. Never picks by itself; an answer outside the list is asked again (Ctrl-C cancels). */
export async function pickFromScan(o: { scan: ScanFn; ask: (label: string) => Promise<string>; say: (text: string) => void; /** One line of the join diagnostic log. */ log?: (line: string) => void }): Promise<ScanPick> {
  const log = o.log ?? (() => undefined);
  o.say('\n  Looking for machines on this LAN, about 3 s...\n');
  let found: Awaited<ReturnType<ScanFn>>;
  try {
    found = await o.scan();
  } catch (e) {
    log(`scan: failed: ${(e as Error).message}`);
    return { ok: false, message: `${(e as Error).message}. To go on without the scan, ${VIA}` };
  }
  if (found.candidates.length === 0) {
    log(`scan: nothing answered (UDP ${DISCOVERY_PORT}; a firewall, a Wi-Fi that isolates clients, another network, or no open window on the other machine)`);
    return { ok: false, message: nobodyAnswered() };
  }
  log(`scan: ${found.candidates.length} answered (${found.omitted} more not listed): ${found.candidates.map((c) => `${c.name} ${c.host}:${c.port} announced ${c.fingerprint}`).join(', ')}`);
  const width = Math.max(...found.candidates.map((c) => c.name.length));
  const addressWidth = Math.max(...found.candidates.map((c) => `${c.host}:${c.port}`.length));
  // One machine per line, the number to type first, the columns aligned.
  o.say(`\n  ${found.candidates.length === 1 ? '1 machine answered' : `${found.candidates.length} machines answered`}:\n\n`);
  // The fingerprint of the list is announced by the machine, not verified (the next screen shows the real one): the column says so and the value ends with `-...` (it is cut).
  o.say(`      #   ${'Machine'.padEnd(width)}   ${'Address'.padEnd(addressWidth)}   Announced\n`);
  found.candidates.forEach((c, i) => o.say(`      ${i + 1}   ${c.name.padEnd(width)}   ${`${c.host}:${c.port}`.padEnd(addressWidth)}   ${c.fingerprint}-...\n`));
  if (found.omitted > 0) o.say(`\n  [info] ${found.omitted} more answered and are not shown (at most 2 per address, 16 in all). To reach one, run:   machine join --via <host:port>\n`);
  o.say('\n');
  const n = found.candidates.length;
  for (let attempt = 1; attempt <= MAX_ASKS; attempt++) {
    let typed: string;
    try {
      typed = (await o.ask(`  Machine to join (${rangeText(n)}): `)).trim();
    } catch (e) {
      log(`scan: the question could not be asked: ${(e as Error).message}`);
      return { ok: false, message: `cannot ask which machine to join (${(e as Error).message}): run \`machine join\` in a terminal, or ${VIA}` };
    }
    const index = /^\d+$/.test(typed) ? Number(typed) : Number.NaN;
    const chosen = found.candidates[index - 1];
    if (chosen !== undefined) {
      log(`scan: picked ${index}: ${chosen.name} ${chosen.host}:${chosen.port}`);
      return { ok: true, address: { host: chosen.host, port: chosen.port }, name: chosen.name, fingerprint: chosen.fingerprint };
    }
    log(`scan: not a choice (${typed.length} characters), asked again (${attempt} of ${MAX_ASKS})`);
    o.say(`  Type a number from 1 to ${n}.\n`);
  }
  return { ok: false, message: `no valid choice after ${MAX_ASKS} answers: nothing was sent to any machine. Run \`machine join\` again, or ${VIA}` };
}
