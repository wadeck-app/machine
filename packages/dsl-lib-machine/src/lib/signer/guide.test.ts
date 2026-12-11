import { EXTENSION_ID } from '@wadeck-app/machine-webcrypto';
import { describe, expect, it } from 'vitest';
import { BUILD_SCRIPT, installSteps, pairSteps, type InstallStep } from './guide.js';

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

  it('repoRoot unknown: asks to open a terminal in the clone, relative script, still the absolute --out', () => {
    const steps = installSteps(ORIGIN, { outFolder: OUT });
    expect(steps[0]?.text).toMatch(/Open a terminal in the folder where you cloned the machine repository \(the one that contains packages\/machine-signer-extension\)/);
    expect(steps[0]?.code).toBe(`node "${BUILD_SCRIPT}" --origin ${ORIGIN} --out "${OUT}"`);
  });

  it('step 3 names the absolute folder as copyable code, then the Chrome steps and the id to expect', () => {
    const steps = installSteps(ORIGIN, { outFolder: OUT });
    expect(steps.find((s) => s.text.includes('Load unpacked'))?.code).toBe(OUT);
    const text = all(steps);
    expect(text).toContain('chrome://extensions');
    expect(text).toContain('Developer mode');
    expect(text).toContain(EXTENSION_ID);
    expect(text).toMatch(/different id/i);
  });

  it('says another address needs another build (the origin list is fixed at build time)', () => {
    expect(all(installSteps('https://admin.example.net', { outFolder: OUT }))).toMatch(/another address.*build again with --origin/is);
  });

  it('the module did not answer: a warning step names the cause, and no path is invented', () => {
    const steps = installSteps(ORIGIN, { problem: 'the machine module did not say where to install (boom)' });
    expect(steps[0]).toMatchObject({ warning: true });
    expect(steps[0]?.text).toContain('boom');
    expect(all(steps)).not.toContain('signer-extension"');
    expect(steps.some((s) => s.code === undefined && s.text.includes('Load unpacked'))).toBe(true);
  });

  it('not loaded yet and no problem: still a warning, never a silent default', () => {
    expect(installSteps(ORIGIN, {})[0]).toMatchObject({ warning: true });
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
