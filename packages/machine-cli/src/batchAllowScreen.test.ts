import { describe, expect, it } from 'vitest';
import type { AllowSetAck } from '@wadeck-app/machine-core';
import { formatHuman, ADMIN_VIEW, nextStep } from './batchAllow.js';

const ack = (over: Partial<AllowSetAck>): AllowSetAck => ({ type: 'allow-set-ack', id: 'r1', digest: 'd'.repeat(64), setId: 'S1', state: 'waiting' as AllowSetAck['state'], created: true, name: 'deploy', entries: [{ index: 1, state: 'waiting' as never }], ...over });
const row = { index: 1, id: 'e1', shell: 'sh' as const, text: 'flow status', state: 'waiting' as never };
const base = { machine: 'laptop', mode: 'submit' as const, proposedAliases: [], setLine: 'set S1   digest dddd   state waiting', manifestLabel: 'm.json', preview: false };

describe('batch-allow: the human screen', () => {
  it('a waiting set: next, read again and withdraw each on their own aligned line, no repeated sentence', () => {
    expect(formatHuman({ ...base, ack: ack({}), rows: [row], step: 'ask the owner' })).toBe(
      [
        '[ok] set sent to laptop: deploy',
        '  set S1   digest dddd   state waiting',
        '  1. e1 [sh] flow status  waiting',
        '',
        '  Next         ask the owner',
        '  Read again   machine batch-allow laptop --manifest m.json --status',
        '  Withdraw     machine batch-allow laptop --withdraw S1',
        '',
      ].join('\n'),
    );
  });

  it('a granted set: only the Next line', () => {
    expect(formatHuman({ ...base, ack: ack({ state: 'granted' as AllowSetAck['state'] }), rows: [row], step: 'every command is allowed: nothing more to do' })).toBe(
      ['[ok] set sent to laptop: deploy', '  set S1   digest dddd   state waiting', '  1. e1 [sh] flow status  waiting', '', '  Next   every command is allowed: nothing more to do', ''].join('\n'),
    );
  });
});

describe('batch-allow: where the owner decides', () => {
  it('the Requests page shows sets: the text says where, never that it does not', () => {
    expect(ADMIN_VIEW).toBe('the owner decides it on the Requests page of the admin machine, or with `machine requests <machine>` (lists the set) and `machine admin allow-set <machine> <set-id> --entries <numbers> | --all-entries | --deny`; but when <machine> manages its own allow list (policy mode local) the owner decides it on <machine> itself: `machine requests` there lists the set with the commands that work there (`machine policy allow-set`, `machine policy deny-set`)');
    expect(nextStep('laptop', ack({}))).toBe('ask the owner of laptop to decide the 1 waiting command: the owner decides it on the Requests page of the admin machine, or with `machine requests laptop` (lists the set) and `machine admin allow-set laptop <set-id> --entries <numbers> | --all-entries | --deny`; but when laptop manages its own allow list (policy mode local) the owner decides it on laptop itself: `machine requests` there lists the set with the commands that work there (`machine policy allow-set`, `machine policy deny-set`)');
  });
});
