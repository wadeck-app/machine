import type { EmbeddedExtension } from './extensionRefresh.js';

// The prebuilt signer extension that ships INSIDE the module. This committed file is the "nothing embedded" stub: `npm run bundle` (scripts/bundleAppModule.mjs) overwrites it with the
// real build for the packaging and puts this stub back afterwards, so a source checkout never holds a stale build. Do not edit by hand.
export const EMBEDDED_EXTENSION: EmbeddedExtension | undefined = undefined;
