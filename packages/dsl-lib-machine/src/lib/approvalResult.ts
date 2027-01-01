// The structure of a delivery of documents as the daemon answers it (`deliveryMachines`, from the same report as the text), never parsed from the text. What the page SAYS
// about it is lib/deliveryOutcome.ts; the raw CLI text is shown behind "Details", without the lines it repeats (`dedupeReport`).

/** The state of one machine after the delivery: it took the documents, the relay holds them for it, it is offline with no relay to keep them (signed and recorded here, not delivered yet), or they were not stored. */
export type DeliveryState = 'delivered' | 'inbox' | 'offline' | 'failed';

export interface DeliveryMachine {
  uuid: string;
  name: string;
  state: DeliveryState;
  /** Why (`direct`, `inbox`, `unreachable`, `not-stored`, `refused`, ...): see machine-cli `deliveryMachines.ts`. */
  code: string;
  /** ONE short reason. */
  reason: string;
  /** ONE next action, commands in backticks; `nothing to do` when there is none. */
  next: string;
  /** The printable cause (why a machine refused the document), when the daemon gives it. Absent: the raw report holds it. */
  cause?: string;
  /** The machines that SAID they hold a document for it: it is stored, the target gets it when it is back. Absent when nobody holds one. */
  heldBy?: string[];
}

/** The raw report for the folded "Details": every line once, in order (the CLI repeats a sentence for each machine). */
export function dedupeReport(text: string): string {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const line of text.split('\n')) {
    const key = line.trim();
    if (key === '' || seen.has(key)) {
      continue;
    }
    seen.add(key);
    kept.push(line);
  }
  return kept.join('\n');
}

/** An entry of the list of machines a delivery answers (the daemon `deliveryMachines`): the page refuses any other shape instead of showing a half-known state. */
export function isDeliveryMachine(value: unknown): value is DeliveryMachine {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as DeliveryMachine).uuid === 'string' &&
    typeof (value as DeliveryMachine).name === 'string' &&
    ((value as DeliveryMachine).state === 'delivered' || (value as DeliveryMachine).state === 'inbox' || (value as DeliveryMachine).state === 'offline' || (value as DeliveryMachine).state === 'failed') &&
    typeof (value as DeliveryMachine).code === 'string' &&
    typeof (value as DeliveryMachine).reason === 'string' &&
    typeof (value as DeliveryMachine).next === 'string' &&
    ((value as DeliveryMachine).cause === undefined || typeof (value as DeliveryMachine).cause === 'string')
  );
}
