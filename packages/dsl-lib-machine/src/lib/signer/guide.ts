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

/** One line of the steps: `code` is a command or a path shown apart and copyable; `warning` is a line the human must not miss; `seen` is what the human should see when the step worked. */
export interface InstallStep {
  text: string;
  code?: string;
  warning?: boolean;
  seen?: string;
}

/** The address of the extensions page. A web page cannot open it (observed in headless Chrome: a link, target=_blank, window.open and location.href all do nothing, silently): it is shown copyable. */
export const EXTENSIONS_ADDRESS = 'chrome://extensions';

// Windows drive (C:\ or C:/), UNC (\\host\share) or POSIX (/).
function isAbsolutePath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\') || path.startsWith('/');
}

interface Resolved {
  out?: string;
  repoRoot?: string;
  /** The warnings that explain what is missing (cause and fix), shown first. */
  warnings: InstallStep[];
}

// ONE place that decides what the steps may show as a path: an absolute folder, or a warning saying why not. A relative path is never shown.
function resolveInfo(info: InstallInfo): Resolved {
  const warnings: InstallStep[] = [];
  let out: string | undefined;
  if (info.outFolder === undefined || info.outFolder === '') {
    warnings.push({ text: `Install folder unknown: ${info.problem ?? 'the install folder has not been loaded yet'}. Any --out folder works meanwhile.`, warning: true });
  } else if (!isAbsolutePath(info.outFolder)) {
    warnings.push({ text: `Install folder not absolute: the machine module gave "${info.outFolder}". Fix: update the machine module, then press Check again.`, warning: true });
  } else {
    out = info.outFolder;
  }
  let repoRoot: string | undefined;
  if (info.repoRoot === undefined || info.repoRoot === '') {
    if (out !== undefined || info.outFolder === undefined || info.outFolder === '') {
      warnings.push({
        text: 'Build command unavailable: the machine repository was not found next to the module, so no absolute path can be given. Fix: start the machine module from a folder inside your clone, then press Check again.',
        warning: true,
      });
    }
  } else if (!isAbsolutePath(info.repoRoot)) {
    warnings.push({ text: `Repository folder not absolute: the machine module gave "${info.repoRoot}". Fix: update the machine module, then press Check again.`, warning: true });
  } else {
    repoRoot = info.repoRoot;
  }
  return { ...(out !== undefined ? { out } : {}), ...(repoRoot !== undefined ? { repoRoot } : {}), warnings };
}

const buildCommand = (origin: string, repoRoot: string, out: string | undefined): string => `node "${repoRoot}/${BUILD_SCRIPT}" --origin ${origin} --out "${out ?? '<folder>'}"`;

/** A reason as one sentence: first letter up, ending with one period (the extension's own words may already end with one). */
export function reasonLine(reason: string): string {
  const text = reason.trim();
  const up = `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
  return /[.!?]$/.test(up) ? up : `${up}.`;
}

/**
 * The numbered steps to put the extension in the browser. `origin` is the address of THIS page: the only page the build lets talk to the extension (another page
 * address needs its own --origin). No path is ever relative: when the module could not give an absolute folder, a warning says why and what to do.
 */
export function installSteps(origin: string, info: InstallInfo): InstallStep[] {
  const { out, repoRoot, warnings } = resolveInfo(info);
  const steps: InstallStep[] = [...warnings];
  steps.push(
    repoRoot !== undefined
      ? { text: '1. Once: run npm install, Node 24 or later is needed (skip it if already done):', code: `npm install --prefix "${repoRoot}"` }
      : { text: '1. Once: run npm install in your machine repository clone (Node 24 or later is needed).' },
  );
  if (repoRoot !== undefined) {
    steps.push({ text: '2. Build the extension for this page address (other page address: edit --origin):', code: buildCommand(origin, repoRoot, out), seen: 'A line starting with "built" ends the output.' });
  }
  steps.push({ text: `3. Open ${EXTENSIONS_ADDRESS} in a new tab: browsers do not let a web page open it, so copy it and paste it in the address bar.`, code: EXTENSIONS_ADDRESS });
  steps.push({ text: '4. Turn on Developer mode (switch at the top right of that page).', seen: 'Load unpacked, Pack extension and Update buttons appear.' });
  steps.push({ text: '5. Click Load unpacked and select this folder:', ...(out !== undefined ? { code: out } : {}), seen: `A Machine signer card appears with the id ${EXTENSION_ID}.` });
  steps.push({ text: '6. Come back to this tab and press Check again.', seen: 'The badge reads Installed, not paired: press Pair. Once done the line reads Signer extension: Paired.' });
  return renumber(steps);
}

// The steps keep their meaning when a build step is missing: the numbers are rewritten in order.
function renumber(steps: InstallStep[]): InstallStep[] {
  let n = 0;
  return steps.map((s) => (s.warning === true ? s : { ...s, text: s.text.replace(/^\d+\./, `${++n}.`) }));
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
 * The steps to bring an outdated extension up to date: rebuild into the same folder, reload it in the browser. The same absolute build command as the install,
 * no "Load unpacked" again: the folder is already loaded.
 */
export function updateSteps(origin: string, info: InstallInfo): InstallStep[] {
  const { out, repoRoot, warnings } = resolveInfo(info);
  const steps: InstallStep[] = [...warnings];
  if (repoRoot !== undefined) {
    steps.push({ text: '1. Rebuild:', code: buildCommand(origin, repoRoot, out), seen: 'A line starting with "built" ends the output.' });
  }
  steps.push({ text: `2. Open ${EXTENSIONS_ADDRESS} in a new tab (browsers do not let a web page open it: copy it):`, code: EXTENSIONS_ADDRESS });
  steps.push({ text: '3. Click the circular arrow on the Machine signer card.' });
  steps.push({ text: '4. Come back to this tab and press Check again.', seen: 'The badge no longer reads Outdated.' });
  return renumber(steps);
}
