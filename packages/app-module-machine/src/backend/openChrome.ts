import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { win32 } from 'node:path';

// Opens `chrome://extensions/?id=<id>` in the person's Chrome, through the OS, on the machine where the module runs. A web page cannot open chrome:// itself.
// Argument arrays only (never a shell string). The id is checked against Chrome's id alphabet before it goes anywhere near a command.

/** The id of the signer extension (derived from the fixed key of its manifest; `openChrome.test.ts` pins it to EXTENSION_ID of machine-webcrypto). The route never takes it from a request. */
export const SIGNER_EXTENSION_ID = 'dcodjiccoebengafnfgccpcaliaclaok';

export class OpenChromeError extends Error {
  constructor(
    readonly status: number,
    readonly kind: 'bad_extension_id' | 'unsupported_os' | 'chrome_not_found' | 'launch_failed',
    message: string,
  ) {
    super(message);
  }
}

export interface LaunchCommand {
  command: string;
  args: string[];
}

export interface OpenChromeDeps {
  platform?: string;
  env?: Record<string, string | undefined>;
  exists?: (path: string) => boolean;
  run?: (command: LaunchCommand) => Promise<void>;
}

export function extensionsPageUrl(id: string): string {
  if (!/^[a-p]{32}$/.test(id)) throw new OpenChromeError(400, 'bad_extension_id', `the extension id must be 32 letters a-p (got ${JSON.stringify(id.slice(0, 40))}): reload the page; if it persists, update machine`);
  return `chrome://extensions/?id=${id}`;
}

const copyHint = (url: string): string => `open it yourself: copy ${url} and paste it in the address bar of Chrome`;

export function chromeLaunchCommands(platform: string, env: Record<string, string | undefined>, exists: (path: string) => boolean, url: string): LaunchCommand[] {
  if (platform === 'win32') {
    const roots = [env['PROGRAMFILES'], env['PROGRAMFILES(X86)'], env['LOCALAPPDATA']].filter((r): r is string => r !== undefined && r !== '');
    const candidates = roots.map((r) => win32.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    const found = candidates.filter(exists);
    if (found.length === 0) throw new OpenChromeError(404, 'chrome_not_found', `no chrome.exe at ${candidates.join(' or ') || '(PROGRAMFILES and LOCALAPPDATA are not set)'}: Chrome is not installed in a standard place; ${copyHint(url)}`);
    return found.map((command) => ({ command, args: [url] }));
  }
  if (platform === 'darwin') return [{ command: 'open', args: ['-a', 'Google Chrome', url] }];
  if (platform === 'linux') return ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'xdg-open'].map((command) => ({ command, args: [url] }));
  throw new OpenChromeError(501, 'unsupported_os', `opening Chrome is not supported on ${platform} (supported: win32, darwin, linux); ${copyHint(url)}`);
}

// Resolves once the process started (Chrome hands the address to the running window and may stay alive); `open` is waited for, its exit code says whether the app exists.
function runDetached(c: LaunchCommand): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(c.command, c.args, { detached: true, stdio: 'ignore', windowsHide: false });
    child.once('error', reject);
    if (c.command === 'open') {
      child.once('close', (code) => (code === 0 ? resolve() : reject(new Error(`exit code ${String(code)}`))));
    } else {
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    }
  });
}

export async function openChromeAt(id: string, deps: OpenChromeDeps = {}): Promise<{ launcher: string; url: string }> {
  const url = extensionsPageUrl(id);
  const commands = chromeLaunchCommands(deps.platform ?? process.platform, deps.env ?? process.env, deps.exists ?? existsSync, url);
  const run = deps.run ?? runDetached;
  const failures: string[] = [];
  for (const c of commands) {
    try {
      await run(c);
      return { launcher: c.command, url };
    } catch (e) {
      failures.push(`${c.command}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  throw new OpenChromeError(502, 'launch_failed', `could not start Chrome (${failures.join('; ')}); ${copyHint(url)}`);
}
