// A document of the admin that is valid but cannot be applied NOW, for a cause that may pass: it stays in the relay inbox and is looked at again at every
// round (policy-deltas-candidate.md 2.6, 12 "Decisions taken during P4"). The closed union replaces the text matching and the hardcoded `not-yet-valid` of the inbox loop.

export const DEFERRED_REASONS = [
  'not-yet-valid',
  'store-full',
  'deny-list-full',
  'fold-invalid',
  'store-damaged',
  'store-missing',
  'store-rolled-back',
  'store-unsupported',
  'base-damaged',
  'store-busy',
  'store-io',
] as const;
export type DeferredReason = (typeof DEFERRED_REASONS)[number];

/** Thrown by the store paths for a state that is cured outside the document (a repaired file, a policy that reads the ops): `message` names the cause and the fix. */
export class DeferredError extends Error {
  constructor(
    readonly reason: DeferredReason,
    message: string,
  ) {
    super(message);
    this.name = 'DeferredError';
  }
}
