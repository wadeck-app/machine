import { INPUT_DEFAULT_MAX_BYTES, type InputDeclaration } from '@wadeck-app/machine-webcrypto';

// Browser twin of machine-core `declarationFlags` (stdinInput.ts imports node modules, so the page cannot use it): `inputFlags.test.ts` proves both give the same text.

/** The flags of `machine admin allow` that say a declaration, built from the declaration VERBATIM (never derived from a payload). */
export function declarationFlags(d: InputDeclaration): string {
  if (d.fields !== undefined) {
    throw new Error('a stdin declaration with a field list has no command line flags: sign it from the Requests page, or from a manifest (machine batch-allow) that declares the fields');
  }
  const max = d.maxBytes === INPUT_DEFAULT_MAX_BYTES ? '' : ` --stdin-max ${d.maxBytes % 1024 === 0 ? `${d.maxBytes / 1024}k` : String(d.maxBytes)}`;
  return `--stdin ${d.format}${max} --stdin-chars ${d.chars.join('+')}`;
}
