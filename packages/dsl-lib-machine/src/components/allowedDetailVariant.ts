import { useAbExperiments, useAbTest, useRegisterAbTests } from '@wadeck-app/dsl-ui';

// A/B test `allowed-detail` (2026-12-22, MACH-132): how the Allowed page shows the secondary facts of an entry (who may run it, its limit, its last use, how to withdraw it). One option
// keeps the page as it was (`current`); the others are drawn by AllowedMachineBlock and AllowedDetailVariants. The choice is kept in the localStorage of the browser (`ab.allowed-detail`,
// the dsl-ui store) and shown in the dock of the host (the dev server started with --ab-tests). Without that dock (the app as installed) the page keeps `current`: nobody sees a
// variant they cannot switch. No variant is deleted before the user picks.

export type AllowedDetailVariant = 'current' | 'lean' | 'decide' | 'line' | 'chips' | 'panel';

const OPTIONS = {
  current: { label: '0 Current', hint: 'As before: a chevron opens List / Last used / delivery / Withdraw lines.' },
  lean: { label: '1 Lean', hint: 'Same chevron, but only the facts no column says (who, limit, last use when known, withdraw command on a read-only machine), one short line each.' },
  decide: { label: '2 Decide', hint: 'The chevron opens the facts AND the Change lifetime / Delete buttons, so the decision is taken where the facts are.' },
  line: { label: '3 Line', hint: 'No chevron: one muted line under the command (who, limit, last use). Withdraw command in its tooltip.' },
  chips: { label: '4 Chips', hint: 'No chevron: a badge after the command (every peer / only X) whose tooltip holds the details.' },
  panel: { label: '5 Panel', hint: 'No chevron: click a row, its facts and actions open in a panel beside the table.' },
} as const;

const SPEC = { id: 'allowed-detail', label: 'Allowed row detail', initial: 'current', options: OPTIONS } as const;

/** The variant to draw, and the registration of the test in the dock of the host. `current` where the host has no dock. */
export function useAllowedDetailVariant(): AllowedDetailVariant {
  const test = useAbTest<AllowedDetailVariant>(SPEC);
  const host = useAbExperiments();
  useRegisterAbTests([test]);
  return host?.enabled === true ? test.value : 'current';
}
