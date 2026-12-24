import { describe, expect, it } from 'vitest';
import { EXTENSION_ID } from '@wadeck-app/machine-webcrypto';
import { SIGNER_EXTENSION_ID, chromeLaunchCommands, extensionsPageUrl, openChromeAt, OpenChromeError, type LaunchCommand } from './openChrome.js';

// Opens the extensions page of the person's Chrome on the machine where the module runs, through the OS. Argument arrays only: no shell string.

const ID = 'dcodjiccoebengafnfgccpcaliaclaok';
const URL_OF_ID = `chrome://extensions/?id=${ID}`;

describe('extensionsPageUrl', () => {
  it('builds the address from a valid extension id', () => {
    expect(extensionsPageUrl(ID)).toBe(URL_OF_ID);
  });
  it.each(['', 'short', ID.toUpperCase(), `${ID}&x=1`, 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz'])('refuses %j with a bad_extension_id error', (bad) => {
    expect(() => extensionsPageUrl(bad)).toThrow(OpenChromeError);
    try {
      extensionsPageUrl(bad);
    } catch (e) {
      expect(e).toMatchObject({ kind: 'bad_extension_id', status: 400 });
    }
  });
});

describe('chromeLaunchCommands', () => {
  it('windows: the chrome.exe found in the install folders, the address as ONE argument, no shell', () => {
    const env = { PROGRAMFILES: 'C:\\Program Files', 'PROGRAMFILES(X86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' };
    const present = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
    const cmds = chromeLaunchCommands('win32', env, (p) => p === present, URL_OF_ID);
    expect(cmds).toEqual([{ command: present, args: [URL_OF_ID] }]);
  });
  it('windows: no chrome.exe found is an error naming every path tried and the fix', () => {
    const env = { PROGRAMFILES: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' };
    expect(() => chromeLaunchCommands('win32', env, () => false, URL_OF_ID)).toThrow(/C:\\Program Files\\Google\\Chrome\\Application\\chrome\.exe.*C:\\Users\\me\\AppData\\Local\\Google\\Chrome\\Application\\chrome\.exe.*copy/s);
  });
  it('macOS (command construction only, untested on a Mac): open -a "Google Chrome" <url>', () => {
    expect(chromeLaunchCommands('darwin', {}, () => false, URL_OF_ID)).toEqual([{ command: 'open', args: ['-a', 'Google Chrome', URL_OF_ID] }]);
  });
  it('linux (command construction only, untested on Linux): chrome, chromium, then xdg-open', () => {
    expect(chromeLaunchCommands('linux', {}, () => false, URL_OF_ID).map((c) => c.command)).toEqual(['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'xdg-open']);
    expect(chromeLaunchCommands('linux', {}, () => false, URL_OF_ID).every((c) => c.args.length === 1 && c.args[0] === URL_OF_ID)).toBe(true);
  });
  it('another OS is unsupported_os with the address to copy', () => {
    expect(() => chromeLaunchCommands('freebsd', {}, () => false, URL_OF_ID)).toThrow(/freebsd.*chrome:\/\/extensions\/\?id=/s);
  });
});

describe('openChromeAt', () => {
  it('runs the first command that starts and says which', async () => {
    const ran: LaunchCommand[] = [];
    const out = await openChromeAt(ID, { platform: 'linux', env: {}, exists: () => false, run: async (c) => { ran.push(c); if (c.command !== 'chromium') throw new Error('ENOENT'); } });
    expect(out).toEqual({ launcher: 'chromium', url: URL_OF_ID });
    expect(ran.map((c) => c.command)).toEqual(['google-chrome', 'google-chrome-stable', 'chromium']);
  });
  it('every launcher failing is launch_failed with each cause and the address to copy', async () => {
    await expect(openChromeAt(ID, { platform: 'darwin', env: {}, exists: () => false, run: async () => { throw new Error('exit code 1'); } })).rejects.toMatchObject({ kind: 'launch_failed', message: expect.stringMatching(/open.*exit code 1.*chrome:\/\/extensions\/\?id=/s) });
  });
});

describe('SIGNER_EXTENSION_ID', () => {
  it('is the id of the extension the page pairs with (EXTENSION_ID of machine-webcrypto)', () => {
    expect(SIGNER_EXTENSION_ID).toBe(EXTENSION_ID);
  });
});
