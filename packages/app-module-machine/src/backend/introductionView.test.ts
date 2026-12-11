import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createMachineLibEntries } from '../../../dsl-lib-machine/src/index.js';

// "Add a machine" is on the Candidacies page, once, above the table of candidacies, and the library registers it under the name the view uses. The PIN never goes through a source
// of the page: the component holds it, so the view names no introduction URL.

const view = readFileSync(fileURLToPath(new URL('../dsl-views/candidacies.yaml', import.meta.url)), 'utf8');

describe('the Candidacies view and the acceptance window', () => {
  it('has one machine:AddMachine, after the key chip and before the table', () => {
    expect(view.match(/\$type: machine:AddMachine\b/g)).toHaveLength(1);
    const at = view.indexOf('$type: machine:AddMachine');
    expect(at).toBeGreaterThan(view.indexOf('$type: machine:AdminKeyChip'));
    expect(at).toBeLessThan(view.indexOf('$type: machine:CandidaciesTable'));
  });

  it('declares no source and no action on the introduction routes (the PIN would sit in the state of the page)', () => {
    expect(view).not.toMatch(/\/introduction/);
  });

  it('the library registers AddMachine', () => {
    expect(createMachineLibEntries().map((e) => e.name)).toContain('AddMachine');
  });
});
