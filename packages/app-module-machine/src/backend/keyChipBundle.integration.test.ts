import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The A/B variants of the admin key chip are tested with the dock of the host (app-core, dev only: `dev --ab-tests`). The dock itself, the switcher at the
// bottom center, belongs to the host: the shipped bundle of this module must not carry a switcher of its own. Run `npm run bundle --workspace=packages/app-module-machine`
// first (the integration suite packages the module the same way); a missing bundle fails here, it is never skipped.

const ENTRIES = fileURLToPath(new URL('../../dist-module/dsl-lib/entries.mjs', import.meta.url));

describe('the packaged module and the key chip A/B test', () => {
  const bundle = (): string => {
    if (!existsSync(ENTRIES)) {
      throw new Error(`The bundle ${ENTRIES} does not exist: run "BUNDLE_VERSION=0.0.0-local npm run bundle --workspace=packages/app-module-machine" before this suite.`);
    }
    return readFileSync(ENTRIES, 'utf8');
  };

  it('has no switcher of its own: no dock markup, no fixed bottom-center strip', () => {
    const text = bundle();
    expect(text).not.toContain('ab-dock');
    expect(text).not.toContain('z-[9999]');
  });

  it('declares only the time test, once (id keychip-time; the menu, the trigger and the Allow card layout are chosen and their tests gone), and registers the chip in the page', () => {
    const text = bundle();
    expect(text.match(/id:\s*"keychip-time"/g)).toHaveLength(1);
    expect(text.match(/id:\s*"keychip-trigger"/g)).toBeNull();
    expect(text.match(/id:\s*"allowcard"/g)).toBeNull();
    expect(text.match(/id:\s*"keychip"/g)).toBeNull();
    expect(text).toContain('AdminKeyChip');
  });
});
