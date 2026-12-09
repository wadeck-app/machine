import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { KEEP_CHOICES as holderChoices, DEFAULT_KEEP as holderDefault, formatCountdown as holderCountdown } from '../../../dsl-lib-machine/src/lib/adminKeyHolder.js';
import { DEFAULT_KEEP, KEEP_PRESETS, formatCountdown } from './keepTiming.js';
import { KEEP_CHOICES } from './messages.js';

// The extension cannot import dsl-lib-machine (React, the shell), so the pure timing is shared from here and the page keeps its own copy. Neither may drift:
// the key chip text is a BYTE copy (same pattern as typedCopies.test.ts), the choices and the countdown are compared by behaviour. If this test fails after a
// change of the page holder, change keepTiming.ts / keyChipTime.ts the same way (or make the page import them).

const here = dirname(fileURLToPath(import.meta.url));
const page = join(here, '..', '..', '..', 'dsl-lib-machine', 'src', 'lib');
const normalize = (text: string): string => text.replace(/\r\n/g, '\n');

describe('signer timing is the page timing', () => {
  it('keyChipTime.ts is byte for byte the page file', () => {
    const original = normalize(readFileSync(join(page, 'keyChipTime.ts'), 'utf8'));
    expect(original.length).toBeGreaterThan(500);
    expect(normalize(readFileSync(join(here, 'keyChipTime.ts'), 'utf8'))).toBe(original);
  });

  it('the choices of adminKeyHolder (value, label, ms) are the presets, in the same order', () => {
    expect(holderChoices.map(c => ({ value: c.value, label: c.label, ms: c.ms }))).toEqual(KEEP_PRESETS.map(p => ({ value: p.value, label: p.label, ms: p.ms })));
    expect(DEFAULT_KEEP).toBe(holderDefault);
  });

  it('the protocol list of messages.ts is the values of adminKeyHolder', () => {
    expect([...KEEP_CHOICES]).toEqual(holderChoices.map(c => c.value));
  });

  it('formatCountdown answers the same on a sample', () => {
    for (const ms of [0, 1, 999, 1000, 1001, 59_999, 60_000, 272_100, 3_600_000, -5]) expect(formatCountdown(ms)).toBe(holderCountdown(ms));
  });
});
