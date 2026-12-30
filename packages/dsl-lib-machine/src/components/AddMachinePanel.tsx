import React from 'react';
import { AddMachinePanel } from './AddMachineFlow.js';

// The registered component of "Add a machine"; the panel itself is AddMachineFlow.tsx.

// No props: the interface exists so that the registry generator does not take the component for a container of children.
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface AddMachineProps {}

/**
 * "Add a machine" of the Candidacies page: opens the acceptance window of this machine, shows its 4-digit PIN once with the command to type on the new machine, follows the
 * machine that joins and closes the window. The window grants no right and asks no passphrase; the admin signature comes after, on the machine that joined. Put it once on the
 * Candidacies page, above the table of candidacies.
 *
 * @registryCategory composite
 * @registryTags add machine introduction pin acceptance window enroll candidacies
 */
export function AddMachine(_props: AddMachineProps) {
  return <AddMachinePanel />;
}
