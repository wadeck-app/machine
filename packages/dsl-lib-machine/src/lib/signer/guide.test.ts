import { EXTENSION_ID } from '@wadeck-app/machine-webcrypto';
import { describe, expect, it } from 'vitest';
import { BUILD_SCRIPT, installSteps, pairSteps, reasonLine, updateSteps, type InstallStep } from './guide.js';

const ORIGIN = 'http://localhost:5173';
const OUT = 'C:/cfg/signer-extension';
const all = (steps: InstallStep[]): string => steps.map((s) => `${s.text}\n${s.code ?? ''}`).join('\n');

describe('installSteps', () => {
  it('repoRoot known: the build command has the ABSOLUTE script, this page origin and the absolute --out, no "open a terminal" line', () => {
    const steps = installSteps(ORIGIN, { outFolder: OUT, repoRoot: 'C:/src/machine' });
    expect(steps[0]?.code).toBe(`node "C:/src/machine/${BUILD_SCRIPT}" --origin ${ORIGIN} --out "${OUT}"`);
    expect(all(steps)).not.toMatch(/Open a terminal/);
    expect(all(steps)).not.toMatch(/warning|unknown/i);
  });

  it('repoRoot unknown: step 1 names the clone, relative script, still the absolute --out', () => {
    const steps = installSteps(ORIGIN, { outFolder: OUT });
    expect(steps[0]?.text).toBe('1. Build in your machine repo clone (other page address: edit --origin):');
    expect(steps[0]?.code).toBe(`node "${BUILD_SCRIPT}" --origin ${ORIGIN} --out "${OUT}"`);
  });

  it('four short steps: build, load unpacked (absolute folder as code), the id, check again', () => {
    const steps = installSteps(ORIGIN, { outFolder: OUT, repoRoot: 'C:/src/machine' });
    expect(steps.map((s) => s.text)).toEqual([
      '1. Build (other page address: edit --origin):',
      '2. chrome://extensions > Developer mode > Load unpacked:',
      `3. Extension id must be ${EXTENSION_ID}.`,
      '4. Press Check again.',
    ]);
    expect(steps[1]?.code).toBe(OUT);
  });

  it('the old verbose lines are gone and every sentence stays short', () => {
    const steps = installSteps(ORIGIN, { outFolder: OUT });
    expect(all(steps)).not.toMatch(/different id|Not verified|Opening this page|top right/);
    for (const step of steps) expect(step.text.split(/\s+/).length).toBeLessThanOrEqual(14);
  });

  it('the module did not answer: a warning step names the cause, and no path is invented', () => {
    const steps = installSteps(ORIGIN, { problem: 'the machine module did not say where to install (boom)' });
    expect(steps[0]).toMatchObject({ warning: true });
    expect(steps[0]?.text).toContain('boom');
    expect(steps[0]?.text).toBe('Install folder unknown: the machine module did not say where to install (boom). Any --out folder works meanwhile.');
    expect(all(steps)).not.toContain('signer-extension"');
    expect(steps.some((s) => s.code === undefined && s.text.includes('Load unpacked'))).toBe(true);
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
  it('two short steps: the same absolute build command as the install (one copyable block), then the reload in chrome://extensions', () => {
    const steps = updateSteps(ORIGIN, { outFolder: OUT, repoRoot: 'C:/src/machine' });
    expect(steps.map((s) => s.text)).toEqual(['1. Rebuild:', '2. chrome://extensions > reload (circular arrow) on Machine signer, then press Check again.']);
    expect(steps[0]?.code).toBe(installSteps(ORIGIN, { outFolder: OUT, repoRoot: 'C:/src/machine' })[0]?.code);
    expect(steps.filter((s) => s.code !== undefined)).toHaveLength(1);
    expect(all(steps)).not.toContain(V);
  });

  it('the install folder unknown: says so with the cause, no invented folder', () => {
    const steps = updateSteps(ORIGIN, { problem: 'the module did not answer' });
    expect(steps[0]?.warning).toBe(true);
    expect(steps[0]?.text).toContain('the module did not answer');
  });
});
