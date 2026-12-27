import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ACCEPTED_DAEMON_ERROR_CODES, KNOWN_MACHINE_STATES, PROTOCOL, PROTOCOL_COMMANDS, PROTOCOL_PHASES } from './protocol.js';
import { satisfies } from './semver.js';

// The SDK constants are pinned to the contract file the daemon is pinned to (distributeProtocol.test.ts): a change of the protocol breaks both sides, never one silently.

const contract = JSON.parse(readFileSync(new URL('../contract/distribute-protocol-1.json', import.meta.url), 'utf8')) as {
  protocol: string;
  accepts: string;
  commands: string[];
  errorCodes: string[];
  phases: string[];
  machineStates: string[];
};

describe('contract distribute-protocol-1.json', () => {
  it('the SDK speaks the protocol of the file and the daemon range of the file accepts it', () => {
    expect(PROTOCOL).toBe(contract.protocol);
    expect(satisfies(PROTOCOL, contract.accepts)).toBe(true);
  });

  it('the SDK knows the two commands, every error code, every phase and every machine state of the file', () => {
    expect([...PROTOCOL_COMMANDS]).toEqual(contract.commands);
    expect([...ACCEPTED_DAEMON_ERROR_CODES].sort()).toEqual([...contract.errorCodes].sort());
    expect([...PROTOCOL_PHASES]).toEqual(contract.phases);
    expect([...KNOWN_MACHINE_STATES]).toEqual(contract.machineStates);
  });
});

describe('satisfies', () => {
  it.each([
    ['1.0.0', '>=1.0.0 <2.0.0', true],
    ['1.4.2', '>=1.0.0 <2.0.0', true],
    ['2.0.0', '>=1.0.0 <2.0.0', false],
    ['0.9.9', '>=1.0.0 <2.0.0', false],
    ['1.0.0', '1.0.0', true],
    ['1.0.1', '1.0.0', false],
    ['1.10.0', '>1.9.0', true],
    ['1.0.0', '<=1.0.0', true],
  ])('%s in %s is %s', (v, range, expected) => {
    expect(satisfies(v, range)).toBe(expected);
  });

  it('throws on a range or version it cannot read, naming it', () => {
    expect(() => satisfies('1.0.0', '^1.0.0')).toThrow(/\^1\.0\.0/);
    expect(() => satisfies('one', '>=1.0.0')).toThrow(/one/);
  });
});
