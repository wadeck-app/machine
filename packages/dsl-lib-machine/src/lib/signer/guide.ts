import { EXTENSION_ID } from '@wadeck-app/machine-webcrypto';

// The words of the install and pairing steps shown on the page (spec browser-signer-extension.md sections 11, 17.3). Pure text, so the steps are tested and the
// notice only lays them out. What depends on real Chrome behaviour is SAID in the text: nothing here claims a browser fact nobody observed.

/** The command that builds the unpacked extension; the page address is its `--origin`. */
export const BUILD_COMMAND = 'node packages/machine-signer-extension/scripts/build.mjs';

/** Where the build writes, relative to the repository root, when no folder is given. */
export const DEFAULT_FOLDER = 'packages/machine-signer-extension/dist';

/** The steps to put the extension in the browser. `origin` is the address of THIS page: the only page the build lets talk to the extension. */
export function installSteps(origin: string, folder: string | undefined): string[] {
  const where = folder !== undefined && folder !== '' ? folder : DEFAULT_FOLDER;
  return [
    `1. Build it for this page: ${BUILD_COMMAND} --origin ${origin}. The extension talks only to the addresses given with --origin; if you open this page from another address, build again with --origin <that address> (more than one --origin is allowed).`,
    '2. Open chrome://extensions in Chrome, turn on Developer mode (top right).',
    `3. Press Load unpacked and choose the folder ${where}.`,
    `4. The id Chrome shows under "Machine signer" must be ${EXTENSION_ID}. A different id means this build does not carry the expected key (rebuild with the build command above, from the repository): the page cannot reach an extension with another id. Not verified in Chrome yet.`,
    '5. Press Check again.',
  ];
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
