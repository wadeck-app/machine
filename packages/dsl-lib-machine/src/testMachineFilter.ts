import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// The machine filter of the Requests page is the CompactMultiSelect of dsl-ui: a button named "Machine" (its text says what is chosen) that opens a list of checkboxes, one per machine.

/** The trigger of the filter: its accessible name is always "Machine", whatever it shows. */
export const machineFilterButton = (): HTMLElement => screen.getByRole('button', { name: 'Machine' });

/** Opens the list of the filter. Close it with {@link closeMachineFilter}. */
export async function openMachineFilter(): Promise<void> {
  await userEvent.click(machineFilterButton());
}

export async function closeMachineFilter(): Promise<void> {
  await userEvent.keyboard('{Escape}');
}

/** Opens the list, toggles each machine by its label, closes the list. */
export async function toggleMachines(...labels: string[]): Promise<void> {
  await openMachineFilter();
  for (const label of labels) {
    await userEvent.click(screen.getByRole('checkbox', { name: label }));
  }
  await closeMachineFilter();
}
