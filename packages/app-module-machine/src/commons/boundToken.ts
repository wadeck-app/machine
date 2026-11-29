// How a page words the relay token a uuid is bound to (UX review 6, 9). BROWSER-SAFE: the real route and the scenario mock share it.
//
// The relay answers the label of that token, or the placeholder "(revoked token)" when the token was revoked: shown as a label it read as `labelled "(revoked token)"`.

/** The label the relay gives to a token that was revoked (it has no other name any more). */
export const REVOKED_TOKEN_LABEL = '(revoked token)';

/** "a revoked token", "the token labelled "desk"" or, when the relay did not say, "another token (the relay did not say which)". */
export function boundTokenText(label: string | undefined): string {
  if (label === undefined) {
    return 'another token (the relay did not say which)';
  }
  return label === REVOKED_TOKEN_LABEL ? 'a revoked token' : `the token labelled "${label}"`;
}
