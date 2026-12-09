// The machine filter of the lists of the Requests page: the machines the person chose. An empty choice is "all machines" (no filter).

/** True when the machine passes the filter. A machine that is not known (`undefined`) passes only the empty choice. */
export function inMachines(chosen: readonly string[], uuid: string | undefined): boolean {
  return chosen.length === 0 || (uuid !== undefined && chosen.includes(uuid));
}
