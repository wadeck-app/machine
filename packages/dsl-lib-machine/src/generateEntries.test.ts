// @vitest-environment node
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { generateEntries, generateKnownKeys } from '../scripts/generate-entries.js';
import { LIB_ENTRIES, LIB_KNOWN_KEYS } from './paths.js';
import { parseJsonObject } from '@wadeck-app/machine-core/src/isRecord.js';

describe('generated entries', () => {
  const generated = generateEntries();

  it('registers the machine components (and not the internal modal, which must never be wired from a view)', () => {
    for (const name of ['CandidaciesTable', 'PassphraseSigner', 'FinalCodeDisplay', 'MachinesTable']) {
      expect(generated, `${name} is missing: run "npm run entries --workspace=packages/dsl-lib-machine"`).toContain(`${name}Entry`);
    }
    expect(generated).not.toContain('ConfirmSignModalEntry');
  });

  it('src/generated/entries.tsx is not stale', () => {
    expect(fs.existsSync(LIB_ENTRIES), `${LIB_ENTRIES} is missing: run "npm run entries --workspace=packages/dsl-lib-machine"`).toBe(true);
    expect(fs.readFileSync(LIB_ENTRIES, 'utf8').replace(/\r\n/g, '\n'), 'stale: run "npm run entries --workspace=packages/dsl-lib-machine"').toBe(generated.replace(/\r\n/g, '\n'));
  });

  it('src/generated/known-keys.json exists, is not stale, and names the machine components', () => {
    expect(fs.existsSync(LIB_KNOWN_KEYS), `${LIB_KNOWN_KEYS} is missing: run "npm run entries --workspace=packages/dsl-lib-machine"`).toBe(true);
    const fresh = generateKnownKeys();
    expect(fs.readFileSync(LIB_KNOWN_KEYS, 'utf8').replace(/\r\n/g, '\n'), 'stale: run "npm run entries --workspace=packages/dsl-lib-machine"').toBe(fresh);
    const manifest = parseJsonObject(fresh, 'the parsed JSON');
    expect(Object.keys(manifest)).toEqual(expect.arrayContaining(['CandidaciesTable', 'PassphraseSigner', 'FinalCodeDisplay']));
  });
});
