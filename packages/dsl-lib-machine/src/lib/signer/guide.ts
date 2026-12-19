import { EXTENSION_ID } from '@wadeck-app/machine-webcrypto';

// The words of the install and pairing steps shown on the page (spec browser-signer-extension.md sections 11, 17.3). Pure text, so the steps are tested and the
// notice only lays them out. What depends on real Chrome behaviour is SAID in the text: nothing here claims a browser fact nobody observed.

/** The build script, relative to the repository root. */
export const BUILD_SCRIPT = 'packages/machine-signer-extension/scripts/build.mjs';

/** What the machine module knows about where to build and load the extension (`GET /extension-install`). */
export interface InstallInfo {
  /** Absolute folder to build into and to load unpacked. */
  outFolder?: string | undefined;
  /** Absolute repository root, when the module found it. */
  repoRoot?: string | undefined;
  /** Why the module did not answer (cause and fix); set when `outFolder` is unknown. */
  problem?: string | undefined;
}

/** One line of the steps: `code` is a command or a path shown apart and copyable; `warning` is a line the human must not miss. */
export interface InstallStep {
  text: string;
  code?: string;
  warning?: boolean;
}

/** A reason as one sentence: first letter up, ending with one period (the extension's own words may already end with one). */
export function reasonLine(reason: string): string {
  const text = reason.trim();
  const up = `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
  return /[.!?]$/.test(up) ? up : `${up}.`;
}

/**
 * The steps to put the extension in the browser, minimal: build, load, id, check. `origin` is the address of THIS page: the only page the build lets talk to the
 * extension (another page address needs its own --origin). The caveat "the id Chrome shows was never verified" lives in the spec, not on the page.
 */
export function installSteps(origin: string, info: InstallInfo): InstallStep[] {
  const steps: InstallStep[] = [];
  const out = info.outFolder !== undefined && info.outFolder !== '' ? info.outFolder : undefined;
  if (out === undefined) {
    const cause = info.problem ?? 'the install folder has not been loaded yet';
    steps.push({ text: `Install folder unknown: ${cause}. Any --out folder works meanwhile.`, warning: true });
  }
  const script = info.repoRoot !== undefined ? `${info.repoRoot}/${BUILD_SCRIPT}` : BUILD_SCRIPT;
  const command = `node "${script}" --origin ${origin} --out "${out ?? '<folder>'}"`;
  steps.push({
    text: info.repoRoot !== undefined ? '1. Build (other page address: edit --origin):' : '1. Build in your machine repo clone (other page address: edit --origin):',
    code: command,
  });
  steps.push(out !== undefined ? { text: '2. chrome://extensions > Developer mode > Load unpacked:', code: out } : { text: '2. chrome://extensions > Developer mode > Load unpacked, then pick the build folder.' });
  steps.push({ text: `3. Extension id must be ${EXTENSION_ID}.` });
  steps.push({ text: '4. Press Check again.' });
  return steps;
}

/** The steps to pair this page with the extension. The key id is NOT shown here: the human compares what the extension window shows with `machine status`. */
export function pairSteps(origin: string): string[] {
  return [
    '1. Press Pair. The extension window should open (not verified in Chrome: if not, click the Machine signer icon in the toolbar; the request waits about two minutes).',
    `2. Check that the page address in that window is ${origin}. Refuse if not.`,
    '3. Type the key id printed by `machine status`, import the admin key file, type the passphrase. The passphrase is typed only in the extension window, never in this page.',
    '4. Click Pair in the extension window. Then press Check again here.',
  ];
}

/**
 * The steps to bring an outdated extension up to date: rebuild into the same folder, reload it in the browser. One copyable command (the same as the install
 * build), no "Load unpacked" again: the folder is already loaded.
 */
export function updateSteps(origin: string, info: InstallInfo): InstallStep[] {
  const build = installSteps(origin, info).filter((s) => s.warning === true || (s.code !== undefined && s.text.startsWith('1.')));
  const steps = build.map((s) => (s.code !== undefined ? { ...s, text: '1. Rebuild:' } : s));
  steps.push({ text: '2. chrome://extensions > reload (circular arrow) on Machine signer, then press Check again.' });
  return steps;
}
