// The time text of the key chip (countdown, warning threshold, when to re-render): ONE copy, shared with the signer extension, in
// machine-webcrypto/src/signer/keyChipTime.ts. The tests of this file (keyChipTime.test.ts) still run against it through this re-export.
export { KEY_TIME_CHARS, WARN_BELOW_MS, formatKeyTime, isWarning, msUntilNextChange, spokenCountdown } from '@wadeck-app/machine-webcrypto';
