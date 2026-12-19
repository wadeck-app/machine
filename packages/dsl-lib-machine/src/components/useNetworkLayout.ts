import { useAbExperiments, useAbTest, useRegisterAbTests } from '@wadeck-app/dsl-ui';

export type NetworkLayout = 'current' | 'strip' | 'table' | 'exceptions';
const OPTIONS = {
  current: { label: 'Current', hint: 'Today: the muted line "Reading ... / is slow to answer" while a read runs, and one warning line per cause of a machine that did not answer.' },
  strip: { label: 'Strip', hint: 'One chip per machine (icon and name, the offline ones grey) and ONE Details popover with the state, the last seen time and the detail of each.' },
  table: { label: 'Table', hint: 'A small table above the requests: Machine, State, Last seen, Requests; sortable; the detail of a machine in its open row.' },
  exceptions: { label: 'Exceptions', hint: 'Only what is wrong: "All N machines answered" when all is well, else the machines with a problem grouped by cause; the offline ones folded under "N offline".' },
} as const;

/**
 * How the Requests page lists the state of the other machines is an A/B test of the dock of the host (dev only, `dev --ab-tests`). `current` keeps today's behaviour and is the
 * choice without a host (a component rendered alone) and in production: the user has not picked a variant yet.
 */
export function useNetworkLayout(): NetworkLayout {
  const host = useAbExperiments();
  const test = useAbTest<NetworkLayout>({ id: 'network-machines', label: 'Network machines', initial: 'current', options: OPTIONS });
  useRegisterAbTests([test]);
  if (host === null) {
    return 'current';
  }
  return host.enabled ? test.value : 'current';
}
