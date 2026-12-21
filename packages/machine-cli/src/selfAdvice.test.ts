import { describe, expect, it } from 'vitest';
import { selfMachineMessage, SELF_ADVICE } from './selfAdvice.js';

describe('"that is this machine": the fix fits the command', () => {
  it('run and batch-allow: how to allow a command on this machine', () => {
    expect(selfMachineMessage('desktop', SELF_ADVICE.allow)).toBe('that is this machine. To allow a command on it, run:\n  machine admin allow desktop -- <command>\nor use the Allowed page of the app');
  });
  it('peer connect', () => {
    expect(selfMachineMessage('desktop', SELF_ADVICE.connect)).toBe('that is this machine. Its connection settings describe how to reach a peer: name a peer (see `machine list`)');
  });
  it('wake and wake-info', () => {
    expect(selfMachineMessage('desktop', SELF_ADVICE.wake)).toBe('that is this machine. There is nothing to wake here: name a peer (see `machine list`)');
  });
  it('requests', () => {
    expect(selfMachineMessage('desktop', SELF_ADVICE.requests)).toBe('that is this machine. To see its requests, run `machine requests` without a machine name');
  });
  it('run --explain-pattern', () => {
    expect(selfMachineMessage('desktop', SELF_ADVICE.explainPattern)).toBe('that is this machine. --explain-pattern takes a peer (it gives the default shell of that peer): leave the name out to use the shell of this machine');
  });
  it('an admin edit aimed at a peer', () => {
    expect(selfMachineMessage('desktop', SELF_ADVICE.peerOnly)).toBe('that is this machine. Name a peer (see `machine list`)');
  });
});
