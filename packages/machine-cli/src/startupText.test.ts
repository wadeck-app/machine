import { describe, expect, it } from 'vitest';
import { disableScreen, enableScreen, startupCauseFix, startupStatusScreen } from './startupText.js';
import type { EnableResult, StatusResult } from './startup.js';

// The screens of `machine startup`, text for text: at most 2 lines on stdout, the facts (command, form, port file) in the log.

const enabled = (over: Partial<EnableResult> = {}): EnableResult => ({
  action: 'added',
  id: 'machine',
  command: "'/usr/bin/node' '/opt/machine.cjs' daemon",
  portFile: '/cfg/daemon.port.json',
  form: 'node',
  daemon: { running: true, started: true, peerPort: 47921 },
  ...over,
});

describe('machine startup enable', () => {
  it('daemon started: one line with the outcome, one line for orch; the command, form and port file go to the log', () => {
    const s = enableScreen(enabled(), true, '/cfg/bin');
    expect(s.text).toBe('[ok] startup job "machine" added, daemon started (peer port 47921)\nif orch does not start at login, run: orch install\n');
    expect(s.text.split('\n').length - 1).toBeLessThanOrEqual(2);
    expect(s.details).toEqual([
      "startup job: command '/usr/bin/node' '/opt/machine.cjs' daemon",
      'startup job: form node + bundle (the job runs the absolute node that ran this command, Node >= 24: run `machine startup enable` again after removing or upgrading node)',
      'startup job: port file /cfg/daemon.port.json',
    ]);
  });

  it('daemon already running', () => {
    const s = enableScreen(enabled({ action: 'unchanged', daemon: { running: true, started: false, peerPort: 47921, pid: 42 } }), true, '/cfg/bin');
    expect(s.text).toBe('[ok] startup job "machine" unchanged, daemon already running (peer port 47921, pid 42)\nif orch does not start at login, run: orch install\n');
  });

  it('--no-start: still two lines, the way to start it is in the first', () => {
    const s = enableScreen(enabled({ daemon: { running: false, started: false } }), false, '/cfg/bin');
    expect(s.text).toBe('[ok] startup job "machine" added, daemon not started (--no-start): `orch restart-job machine` starts it\nif orch does not start at login, run: orch install\n');
  });

  it('a daemon that is not up although it was asked: no daemon words in the screen (the caller fails with cause and fix), the job line stays', () => {
    const s = enableScreen(enabled({ daemon: { running: false, started: false, reason: 'orch did not start it' } }), true, '/cfg/bin');
    expect(s.text).toBe('[ok] startup job "machine" added\nif orch does not start at login, run: orch install\n');
  });

  it('the launchers of an older release: removed ones are a fact for the log, a partial removal stays a visible warning', () => {
    const s = enableScreen(enabled({ pruned: { removed: ['a'], skipped: [], partial: ['b'] } as never }), true, '/cfg/bin');
    expect(s.text.split('\n').filter((l) => l.startsWith('[warn]'))).toHaveLength(1);
    expect(s.details.some((d) => d.includes('removed the staged launchers of an older release'))).toBe(true);
  });

  it('--json: the hint goes to the caller as a separate value, never in the text', () => {
    expect(enableScreen(enabled(), true, '/cfg/bin', false).text).toBe('[ok] startup job "machine" added, daemon started (peer port 47921)\n');
  });
});

describe('machine startup disable', () => {
  it('one line', () => {
    expect(disableScreen({ outcome: 'removed', id: 'machine', stopped: true }, '/cfg/bin').text).toBe('[ok] startup job "machine" removed, running daemon stopped\n');
    expect(disableScreen({ outcome: 'removed', id: 'machine', stopped: false }, '/cfg/bin').text).toBe('[ok] startup job "machine" removed\n');
    expect(disableScreen({ outcome: 'absent', id: 'machine', stopped: false }, '/cfg/bin').text).toBe('[ok] startup job "machine" absent\n');
  });
});

const base = { id: 'machine', expectedForm: 'node', conflicts: [] } as const;
const running = { running: true, peerPort: 47921, pid: 42 } as never;
const down = { running: false } as never;

describe('machine startup status', () => {
  it('present, up to date, daemon running: two lines', () => {
    const s: StatusResult = { exists: true, ...base, command: 'c', upToDate: true, registeredForm: 'node', daemon: running } as never;
    const screen = startupStatusScreen(s);
    expect(screen.text).toBe('startup job "machine": present, up to date\ndaemon: running (peer port 47921, pid 42)\n');
    expect(screen.details).toEqual(['startup job: command c', 'startup job: registered form node + bundle, expected form node + bundle']);
  });

  it('outdated and daemon down: the fix is in the line, the daemon line says how to start it', () => {
    const s = { exists: true, ...base, command: 'old', upToDate: false, registeredForm: 'node', daemon: down } as never;
    expect(startupStatusScreen(s).text).toBe('startup job "machine": present, OUTDATED: run `machine startup enable`\ndaemon: NOT running: start it with `orch restart-job machine` or `machine startup enable`\n');
  });

  it('absent: two lines', () => {
    const s = { exists: false, ...base, daemon: down } as never;
    expect(startupStatusScreen(s).text).toBe('startup job "machine": absent: run `machine startup enable`\ndaemon: NOT running: start it with `machine startup enable` (at login) or `machine daemon`\n');
  });
});

describe('startupCauseFix', () => {
  it('a message of several lines: first line the cause, the others the fix', () => {
    expect(startupCauseFix('orch failed (exit 1): boom\nfix what orch reports, then run `machine startup enable` again')).toEqual({ cause: 'orch failed (exit 1): boom', fix: 'fix what orch reports, then run `machine startup enable` again' });
  });
  it('a one-line message that ends with the command to run: split before it', () => {
    expect(startupCauseFix('orch is not installed: npm i -g @wadeck-app/orchestrator-cli')).toEqual({ cause: 'orch is not installed', fix: 'npm i -g @wadeck-app/orchestrator-cli' });
    expect(startupCauseFix('the path "x" contains a single quote, which orch cannot carry in the job command: move machine to a path without it')).toEqual({ cause: 'the path "x" contains a single quote, which orch cannot carry in the job command', fix: 'move machine to a path without it' });
  });
  it('anything else: the message is the cause and the fix points to --help', () => {
    expect(startupCauseFix('weird')).toEqual({ cause: 'weird', fix: 'see `machine startup --help`' });
  });
});
