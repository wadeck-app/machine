import { EXTENSION_ID } from '@wadeck-app/machine-webcrypto';
import { describe, expect, it } from 'vitest';
import { BUILD_COMMAND, installSteps, pairSteps } from './guide.js';

describe('installSteps', () => {
  it('names the build command with THIS page address as the only allowed origin, then the three Chrome steps and the id to expect', () => {
    const steps = installSteps('http://localhost:5173', undefined);
    expect(steps[0]).toContain(`${BUILD_COMMAND} --origin http://localhost:5173`);
    expect(steps.join('\n')).toContain('chrome://extensions');
    expect(steps.join('\n')).toContain('Developer mode');
    expect(steps.join('\n')).toContain('Load unpacked');
    expect(steps.join('\n')).toContain(EXTENSION_ID);
  });

  it('says another address needs another build (the origin list is fixed at build time)', () => {
    expect(installSteps('https://admin.example.net', undefined).join('\n')).toMatch(/another address.*build again with --origin/is);
  });

  it('a folder given by the owner replaces the default folder of the build', () => {
    const text = installSteps('http://localhost:5173', 'C:/tools/ext').join('\n');
    expect(text).toContain('C:/tools/ext');
  });

  it('does not claim what depends on real Chrome: the id check says what to do when it differs', () => {
    expect(installSteps('http://localhost:5173', undefined).join('\n')).toMatch(/not the same id.*rebuild|different id/i);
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
