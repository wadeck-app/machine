import type { MachineRow } from '../commons/machinesState.js';

/**
 * The success answer of `GET /machines` (the Machines page and the machine filter of the Requests page). Declared here so the route and the views
 * (commons/dsl-types.ts) share one type. Each row is decorated with the notice columns and the reachability of the daemon (index.ts).
 */
export interface MachinesPage {
  machines: MachineRow[];
  /** Who receives request notices; absent when the daemon cannot tell (then `noticesNote` says why). */
  noticesText?: string;
  noticesNote?: string;
  reachableNote?: string;
  count: number;
  enrolled: boolean;
  /** The daemon note when this machine is not enrolled. */
  note?: string;
  /** This machine is alone on the network: what to do next (Markdown). */
  nextStep?: string;
  presenceNote: string;
}
