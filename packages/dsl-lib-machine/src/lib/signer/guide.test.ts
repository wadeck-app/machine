import { EXTENSION_ID } from '@wadeck-app/machine-webcrypto';
import { describe, expect, it } from 'vitest';
import { BUILD_SCRIPT, installSteps, pairSteps, reasonLine, updateSteps, type InstallStep } from './guide.js';

const ORIGIN = 'http://localhost:5173';
const OUT = 'C:/cfg/signer-extension';
const all = (steps: InstallStep[]): string => steps.map((s) => `${s.text}\n${s.code ?? ''}`).join('\n');

describe('installSteps', () => {
  const info = { outFolder: OUT, repoRoot: 'C:/src/machine' };

  it('repoRoot known: six numbered steps, each with the thing to do, the build command is ABSOLUTE (script, --origin of this page, --out)', () => {
    const steps = installSteps(ORIGIN, info);
    expect(steps.map((s) => s.text.charAt(0))).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(steps[1]?.code).toBe(`node "C:/src/machine/${BUILD_SCRIPT}" --origin ${ORIGIN} --out "${OUT}"`);
    expect(all(steps)).not.toMatch(/Open a terminal/);
  });

  it('step 1 is npm install of the repository (absolute --prefix), Node 24 named', () => {
    const first = installSteps(ORIGIN, info)[0];
    expect(first?.text).toMatch(/npm install/);
    expect(first?.text).toMatch(/Node 24/);
    expect(first?.code).toBe('npm install --prefix "C:/src/machine"');
  });

  it('chrome:// cannot be a link: the address is a copyable block and the step says why (browser restriction)', () => {
    const step = installSteps(ORIGIN, info)[2];
    expect(step?.code).toBe('chrome://extensions');
    expect(step?.text).toMatch(/browsers do not let a web page open it/i);
    expect(step?.text).toMatch(/new tab/i);
  });

  it('names the exact thing to click: Developer mode, Load unpacked, THIS folder as copyable code', () => {
    const steps = installSteps(ORIGIN, info);
    expect(steps[3]?.text).toMatch(/Developer mode/);
    expect(steps[4]?.text).toMatch(/Load unpacked/);
    expect(steps[4]?.code).toBe(OUT);
  });

  it('says what the human should see when each step worked, and the last step says what Paired looks like', () => {
    const steps = installSteps(ORIGIN, info);
    expect(steps[1]?.seen).toMatch(/built/);
    expect(steps[3]?.seen).toMatch(/Load unpacked/);
    expect(steps[4]?.seen).toContain(EXTENSION_ID);
    expect(steps[5]?.text).toMatch(/Check again/);
    expect(steps[5]?.seen).toMatch(/Installed, not paired/);
    expect(steps[5]?.seen).toMatch(/Signer extension: Paired/);
  });

  it('repoRoot unknown: NO relative script path is shown, a warning gives the cause and the fix', () => {
    const steps = installSteps(ORIGIN, { outFolder: OUT });
    expect(steps.some((s) => s.code !== undefined && s.code.includes('build.mjs'))).toBe(false);
    expect(all(steps)).not.toMatch(/(^|[^/\\])packages\/machine-signer-extension/);
    const warning = steps.find((s) => s.warning === true);
    expect(warning?.text).toMatch(/machine repository was not found/);
    expect(warning?.text).toMatch(/start the machine module from a folder inside your clone/);
  });

  it('a relative folder from the module is refused with a warning, never shown as a path', () => {
    const steps = installSteps(ORIGIN, { outFolder: 'cfg/signer-extension', repoRoot: 'C:/src/machine' });
    expect(steps.some((x) => x.code?.includes('cfg/signer-extension') === true)).toBe(false);
    expect(steps.find((s) => s.warning === true)?.text).toMatch(/not absolute.*cfg\/signer-extension/);
    const rel = installSteps(ORIGIN, { outFolder: OUT, repoRoot: 'src/machine' });
    expect(rel.find((s) => s.warning === true)?.text).toMatch(/not absolute.*src\/machine/);
    expect(rel.some((s) => s.code?.includes('build.mjs') === true)).toBe(false);
  });

  it('accepts Windows, UNC and POSIX absolute paths', () => {
    for (const root of ['C:\\src\\machine', '\\\\host\\share\\machine', '/home/me/machine']) {
      expect(installSteps(ORIGIN, { outFolder: OUT, repoRoot: root }).some((s) => s.warning === true)).toBe(false);
    }
  });

  it('the module did not answer: a warning step names the cause, and no path is invented', () => {
    const steps = installSteps(ORIGIN, { problem: 'the machine module did not say where to install (boom)' });
    expect(steps[0]).toMatchObject({ warning: true });
    expect(steps[0]?.text).toBe('Install folder unknown: the machine module did not say where to install (boom). Any --out folder works meanwhile.');
    expect(all(steps)).not.toContain('signer-extension"');
  });

  it('not loaded yet and no problem: still a warning, never a silent default', () => {
    expect(installSteps(ORIGIN, {})[0]).toMatchObject({ warning: true });
  });
});

describe('reasonLine', () => {
  it('capitalizes and ends with exactly one period', () => {
    expect(reasonLine('no extension answered')).toBe('No extension answered.');
    expect(reasonLine('Key holder not running (x). Reload it.')).toBe('Key holder not running (x). Reload it.');
  });
});

describe('pairSteps', () => {
  it('tells the human where the passphrase is typed and what to compare, without showing the key id on the page', () => {
    const text = pairSteps('http://localhost:5173').join('\n');
    expect(text).toContain('http://localhost:5173');
    expect(text).toMatch(/machine status/);
    expect(text).toMatch(/passphrase.*only.*extension window/is);
  });

  it('says what depends on real Chrome behaviour (the window may not open by itself)', () => {
    expect(pairSteps('http://localhost:5173').join('\n')).toMatch(/not verified in Chrome/i);
    expect(pairSteps('http://localhost:5173').join('\n')).toMatch(/toolbar/i);
  });
});

describe('updateSteps', () => {
  const V = '2026.12.19-415-06297457';
  it('rebuild with the same absolute command, open chrome://extensions (copyable), click the reload arrow, check again', () => {
    const steps = updateSteps(ORIGIN, { outFolder: OUT, repoRoot: 'C:/src/machine' });
    expect(steps.map((s) => s.text.charAt(0))).toEqual(['1', '2', '3', '4']);
    expect(steps[0]?.text).toBe('1. Rebuild:');
    expect(steps[0]?.code).toBe(installSteps(ORIGIN, { outFolder: OUT, repoRoot: 'C:/src/machine' })[1]?.code);
    expect(steps[1]?.code).toBe('chrome://extensions');
    expect(steps[2]?.text).toMatch(/circular arrow.*Machine signer/);
    expect(steps[3]?.text).toMatch(/Check again/);
    expect(all(steps)).not.toContain(V);
  });

  it('the install folder unknown: says so with the cause, no invented folder', () => {
    const steps = updateSteps(ORIGIN, { problem: 'the module did not answer' });
    expect(steps[0]?.warning).toBe(true);
    expect(steps[0]?.text).toContain('the module did not answer');
  });

  it('repoRoot unknown: no relative build command either', () => {
    const steps = updateSteps(ORIGIN, { outFolder: OUT });
    expect(steps.some((s) => s.code?.includes('build.mjs') === true)).toBe(false);
    expect(steps.find((s) => s.warning === true)?.text).toMatch(/machine repository was not found/);
  });
});
