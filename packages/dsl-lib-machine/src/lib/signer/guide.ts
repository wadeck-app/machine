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

/** The steps to put the extension in the browser. `origin` is the address of THIS page: the only page the build lets talk to the extension. */
export function installSteps(origin: string, info: InstallInfo): InstallStep[] {
  const steps: InstallStep[] = [];
  const out = info.outFolder !== undefined && info.outFolder !== '' ? info.outFolder : undefined;
  if (out === undefined) {
    const cause = info.problem ?? 'the install folder has not been loaded yet';
    steps.push({ text: `Install folder unknown: ${cause}. Fix that and reopen this page; until then choose any folder for --out and for Load unpacked.`, warning: true });
  }
  const script = info.repoRoot !== undefined ? `${info.repoRoot}/${BUILD_SCRIPT}` : BUILD_SCRIPT;
  const command = `node "${script}" --origin ${origin} --out "${out ?? '<folder>'}"`;
  steps.push({
    text: info.repoRoot !== undefined ? '1. Build it for this page:' : '1. Open a terminal in the folder where you cloned the machine repository (the one that contains packages/machine-signer-extension), then build it for this page:',
    code: command,
  });
  steps.push({ text: 'Opening this page from another address? Build again with --origin <that address>.' });
  steps.push({ text: '2. Open chrome://extensions in Chrome, turn on Developer mode (top right).' });
  steps.push(out !== undefined ? { text: '3. Press Load unpacked and choose this folder:', code: out } : { text: '3. Press Load unpacked and choose the folder you built into.' });
  steps.push({ text: `4. The id Chrome shows under "Machine signer" must be ${EXTENSION_ID}. A different id means this build does not carry the expected key (rebuild with the command above): the page cannot reach an extension with another id. Not verified in Chrome yet.` });
  steps.push({ text: '5. Press Check again.' });
  return steps;
}

/** The steps to pair this page with the extension. The key id is NOT shown here: the human compares what the extension window shows with `machine status`. */
export function pairSteps(origin: string): string[] {
  return [
    `1. Press Pair the extension. The extension should open its own window (not verified in Chrome: a browser may refuse to open it from a page message; then click the Machine signer icon in the Chrome toolbar, the pairing request waits there for about two minutes).`,
    `2. In that window, check that the page address it shows is ${origin}. Refuse if it is not.`,
    '3. Type the key id printed by `machine status` on this machine (the extension compares it with the key the page proposes), import the admin key file, and type the passphrase. The passphrase is typed only in the extension window, never in this page.',
    '4. Click Pair in the extension window. Then press Check again here.',
  ];
}
