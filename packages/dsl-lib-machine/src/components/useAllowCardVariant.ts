import { useAbExperiments, useAbTest, useRegisterAbTests } from '@wadeck-app/dsl-ui';
import { ALLOW_CARD_OPTIONS, type AllowCardVariant } from './AllowCardVariants.js';

/**
 * The layout of the card of a request after Allow: an A/B test of the dock of the host (dev only, `dev --ab-tests`). The host does not run experiments in
 * production, and the card is then the reference layout A whatever a browser stored. Called ONCE by the list of held requests (the cards get it as a prop),
 * so the test is registered once and the dock shows it before the first Allow.
 */
export function useAllowCardVariant(): AllowCardVariant {
  const host = useAbExperiments();
  const test = useAbTest<AllowCardVariant>({ id: 'allowcard', label: 'Allow card', initial: 'A', options: ALLOW_CARD_OPTIONS });
  useRegisterAbTests([test]);
  return host?.enabled ? test.value : 'A';
}
