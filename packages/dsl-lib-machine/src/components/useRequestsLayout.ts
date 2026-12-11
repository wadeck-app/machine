import { useAbExperiments, useAbTest, useRegisterAbTests } from '@wadeck-app/dsl-ui';

export type RequestsLayout = 'A' | 'B';
const LAYOUT_OPTIONS = {
  A: { label: 'A: two zones', hint: 'The held requests as cards, the sets as cards, then one table of the refused requests per machine.' },
  B: { label: 'B: one table', hint: 'ONE table (the standard DataTable) for the held, the answered and the refused requests, and the sets of commands: Type, State, From -> To, Command, Times, Asked, Action; selection with Allow and Deny for several.' },
} as const;

/**
 * How the page is laid out is an A/B test of the dock of the host (dev only, `dev --ab-tests`). In production the host runs no experiment and the page is B. Without any host (a
 * component rendered alone) it is the reference A, which every test of the cards and of the tables per machine keeps checking until A is deleted.
 */
export function useRequestsLayout(): RequestsLayout {
  const host = useAbExperiments();
  const test = useAbTest<RequestsLayout>({ id: 'requests-layout', label: 'Requests layout', initial: 'B', options: LAYOUT_OPTIONS });
  useRegisterAbTests([test]);
  if (host === null) {
    return 'A';
  }
  return host.enabled ? test.value : 'B';
}
