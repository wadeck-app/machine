// The manifest, built (never hand-edited) from the origins the page may run on. Smallest surface on purpose (spec browser-signer-extension.md sections 2, 4):
// no content script (the page reaches the extension only through `externally_connectable` messages), no host permission, no web-accessible resource (a page
// cannot probe for the extension by fetching it), the default extension-page CSP (no dynamic code, no remote code).

export interface ManifestInput {
  /** Exact web origins of the pages allowed to message the extension, e.g. `http://localhost:5173`. */
  origins: readonly string[];
  /** `1.2.3` style, as Chrome requires (derived from the CalVer with manifestVersionOf). */
  version: string;
  /** The readable CalVer shown by chrome://extensions and reported by the extension (`2026.12.19-415-06297457`). */
  versionName?: string;
  /** Base64 public key (manifest `key`) that fixes the extension id. Optional: the id is then derived from the folder path. */
  key?: string;
}

const ORIGIN = /^(https?):\/\/([A-Za-z0-9.-]+)(:[0-9]{1,5})?$/;

export function originToMatchPattern(origin: string): string {
  if (typeof origin !== 'string' || !ORIGIN.test(origin)) {
    throw new Error(`"${String(origin).slice(0, 60)}" is not an exact web origin: write scheme, host and port like http://localhost:5173 (no wildcard, no path)`);
  }
  return `${origin}/*`;
}

/** PNG only (Chrome refuses SVG here), committed in icons/, copied into the build folder by scripts/build.mjs. */
export const ICONS: Record<string, string> = { '16': 'icons/icon-16.png', '32': 'icons/icon-32.png', '48': 'icons/icon-48.png', '128': 'icons/icon-128.png' };

/** Grey copies of ICONS, generated at build time by scripts/build.mjs from the committed icons (scripts/greyPng.mjs), shown while the key is locked. */
export const LOCKED_ICONS: Record<string, string> = { '16': 'icons/locked-16.png', '32': 'icons/locked-32.png', '48': 'icons/locked-48.png', '128': 'icons/locked-128.png' };

export function buildManifest(input: ManifestInput) {
  if (input.origins.length === 0) {
    throw new Error('the extension needs at least one origin it may talk to: pass --origin http://localhost:<port> (the address of the machine admin page), once per page');
  }
  if (!/^[0-9]+(\.[0-9]+){0,3}$/.test(input.version)) {
    throw new Error(`version "${input.version}" is not one Chrome accepts: use 1 to 4 numbers separated by dots, like 0.1.0`);
  }
  if (input.key !== undefined && !/^[A-Za-z0-9+/]+={0,2}$/.test(input.key)) {
    throw new Error('the manifest key is not base64 text: pass the public key as one line of base64 (no PEM header)');
  }
  const matches = [...new Set(input.origins.map(originToMatchPattern))];
  return {
    manifest_version: 3,
    name: 'Machine signer',
    description: 'Holds the machine admin signing key. The passphrase is typed only here; every signature needs a click on a summary in this window.',
    version: input.version,
    ...(input.versionName !== undefined ? { version_name: input.versionName } : {}),
    ...(input.key !== undefined ? { key: input.key } : {}),
    minimum_chrome_version: '116',
    background: { service_worker: 'sw.js', type: 'module' },
    icons: ICONS,
    action: { default_popup: 'popup.html', default_title: 'Machine signer', default_icon: ICONS },
    permissions: ['offscreen', 'storage'],
    externally_connectable: { matches },
  };
}
