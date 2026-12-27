import { parseExtensionVersion, SIGNER_PROTOCOL_VERSION_MANY } from '@wadeck-app/machine-webcrypto';

// What the page says about the version of the signer extension: the one it reports against the one the machine module expects (the version of the extension
// sources next to it, see machine-signer-extension scripts/sourceVersion.mjs). Pure.

export type VersionKind = 'ok' | 'outdated' | 'newer' | 'unknown';

export interface VersionCheck {
  kind: VersionKind;
  actual?: string | undefined;
  expected?: string | undefined;
  /** One sentence, the reason (for the tooltip and the update block). */
  detail: string;
}

/**
 * `actual`: what the extension reported (undefined: nothing). `expected`: what the module said (undefined: it could not).
 * `unknown` means "cannot tell" (no expected version), never "outdated by guess".
 */
export function classifyExtensionVersion(actual: string | undefined, expected: string | undefined, protocols?: readonly number[] | undefined): VersionCheck {
  if (actual === undefined || actual === '') {
    return { kind: 'outdated', expected, detail: 'this build does not report its version, so it is older than the version check' };
  }
  const have = parseExtensionVersion(actual);
  if (have === null) {
    return { kind: 'outdated', actual, expected, detail: `this build reports "${actual.slice(0, 30)}", not a dated version: it is older than the version check` };
  }
  // The capability the page needs, checked whatever the module says: a build that does not report protocol 2 cannot sign-many (no per-document fallback).
  if (protocols === undefined || !protocols.includes(SIGNER_PROTOCOL_VERSION_MANY)) {
    return { kind: 'outdated', actual, expected, detail: `your extension ${actual} does not support sign-many (protocol 2), which this page needs${expected === undefined ? '' : ` (it expects ${expected})`}` };
  }
  const want = expected === undefined ? null : parseExtensionVersion(expected);
  if (expected === undefined || want === null) {
    return { kind: 'unknown', actual, expected, detail: `extension ${actual}; this page could not learn which version it expects` };
  }
  if (actual === expected) {
    return { kind: 'ok', actual, expected, detail: `extension ${actual}` };
  }
  const order = have.date === want.date ? have.count - want.count : have.date < want.date ? -1 : 1;
  if (order < 0) {
    return { kind: 'outdated', actual, expected, detail: `your extension is ${actual}, this page expects ${expected}` };
  }
  if (order > 0) {
    return { kind: 'newer', actual, expected, detail: `your extension ${actual} is newer than the ${expected} this page expects` };
  }
  return { kind: 'outdated', actual, expected, detail: `your extension is ${actual}, this page expects ${expected}: same build number but different sources (an uncommitted edit?)` };
}
