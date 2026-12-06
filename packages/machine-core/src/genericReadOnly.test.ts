import { describe, expect, it } from 'vitest';
import { proposeGenericEntry } from './genericReadOnly.js';
import { classifyReadOnly } from './readOnly.js';
import { matchTemplate, parseTemplate } from './template.js';

// USER RULE (2026-12-05): a read-only request is proposed as a GENERIC typed template (one signature for every variant of the same read). The proposal
// only pre-selects: the owner still signs, and can switch back to the exact command. Types are the existing ones only, whitelists, no regex.

const template = (shell: string, command: string): string | undefined => proposeGenericEntry(shell, command)?.template;

describe('proposeGenericEntry: the proposals', () => {
  it.each([
    ['sh', 'command -v git', 'command -v <tool:name>'],
    ['sh', 'systemctl status foo', 'systemctl status <unit:name(dot)>'],
    ['sh', 'systemctl status --no-pager ssh.service', 'systemctl status --no-pager <unit:name(dot)>'],
    ['sh', 'systemctl is-active ssh', 'systemctl is-active <unit:name(dot)>'],
    ['sh', 'journalctl -n 50', 'journalctl -n <n:int(0,99999)>'],
    ['sh', 'journalctl -u ssh.service -n 50 --no-pager', 'journalctl -u <unit:name(dot)> -n <n:int(0,99999)> --no-pager'],
    ['sh', 'journalctl --lines=20', 'journalctl --lines=<n:int(0,99999)>'],
    ['sh', 'ethtool -i enp0s31f6', 'ethtool -i <iface:name(dot)>'],
    ['sh', 'pgrep node', 'pgrep <process:name>'],
    ['sh', 'ps -p 1234', 'ps -p <pid:int(0,99999)>'],
    ['sh', 'id wadeck', 'id <user:name>'],
    ['sh', 'orch logs build --tail 20', 'orch logs <job:name> --tail <n:int(0,99999)>'],
    ['sh', 'head -n 5 /etc/hostname', 'head -n <n:int(0,99999)> /etc/hostname'],
    ['ps', 'Get-Process -Name node', 'Get-Process -Name <process:name>'],
    ['ps', 'Get-Service -Name Spooler', 'Get-Service -Name <service:name>'],
  ])('%s: %s -> %s', (shell, command, expected) => {
    expect(template(shell, command)).toBe(expected);
  });

  it('describes every parameter: label, canonical type, what it accepts', () => {
    const proposal = proposeGenericEntry('sh', 'journalctl -u ssh.service -n 50');
    expect(proposal?.paramTypes).toEqual([
      { label: 'unit', type: 'name(max=64,dot)', accepts: 'a name of at most 64 characters: letters, digits, _ and inner -, inner single dots' },
      { label: 'n', type: 'int(0,99999)', accepts: 'a whole number from 0 to 99999, digits 0-9 only' },
    ]);
  });

  it('two parameters of the same kind get distinct labels', () => {
    expect(template('sh', 'systemctl status ssh nginx')).toBe('systemctl status <unit:name(dot)> <unit2:name(dot)>');
  });
});

describe('proposeGenericEntry: no proposal (the exact entry stays)', () => {
  it.each([
    ['sh', 'hostname', 'no parameter at all'],
    ['sh', 'df -h /home/wadeck', 'a path is not a type of this build'],
    ['sh', 'ls -la /home/wadeck', 'a path'],
    ['sh', 'cat /etc/hostname', 'a path'],
    ['sh', 'ps aux', 'a ps style is a fixed word'],
    ['sh', 'systemctl status foo@bar.service', 'the name type refuses @: the value stays fixed, nothing is left generic'],
    ['sh', 'systemctl show --property=a,b foo', 'a fixed word with a comma cannot be part of a template'],
    ['sh', 'journalctl -o json', 'an output mode is a choice, kept fixed'],
    ['sh', 'systemctl restart foo', 'not read-only'],
    ['sh', 'hostname; reboot', 'not read-only'],
    ['sh', 'systemctl status foo; reboot', 'not read-only'],
    ['cmd', 'systemctl status foo', 'not a command of cmd'],
    ['sh', 'ethtool -s enp0s31f6 speed 10', 'not read-only'],
    ['sh', '', 'empty'],
  ])('%s: %s (%s)', (shell, command) => {
    expect(proposeGenericEntry(shell, command)).toBeUndefined();
  });

  it('any input that is not text is no proposal, never a throw', () => {
    expect(proposeGenericEntry(undefined as never, 'systemctl status foo')).toBeUndefined();
    expect(proposeGenericEntry('sh', undefined as never)).toBeUndefined();
    expect(proposeGenericEntry('sh', 42 as never)).toBeUndefined();
  });

  it('a value the type refuses stays fixed while another one becomes generic', () => {
    expect(template('sh', 'systemctl status ssh foo@bar')).toBe('systemctl status <unit:name(dot)> foo@bar');
  });
});

describe('proposeGenericEntry: what the template accepts and refuses', () => {
  const proposal = proposeGenericEntry('sh', 'systemctl status foo');

  it('the previews are real command lines, checked by the validator of the target', () => {
    expect(proposal?.sampleAccepted.length).toBeGreaterThan(0);
    expect(proposal?.sampleRefused.length).toBeGreaterThan(0);
    const parsed = parseTemplate(proposal?.template as string, 'sh');
    for (const line of proposal?.sampleAccepted ?? []) expect(matchTemplate(parsed, line, 'posix').ok).toBe(true);
    for (const line of proposal?.sampleRefused ?? []) expect(matchTemplate(parsed, line, 'posix').ok).toBe(false);
  });

  it('every accepted preview is still read-only (the template never goes beyond the classifier)', () => {
    for (const line of proposal?.sampleAccepted ?? []) expect(classifyReadOnly('sh', line).readOnly).toBe(true);
  });

  it('a refused preview is short enough to be read', () => {
    for (const line of proposal?.sampleRefused ?? []) expect(line.length).toBeLessThanOrEqual(60);
  });

  it('the command that was asked is accepted by its own template', () => {
    for (const [shell, command] of [['sh', 'systemctl status foo'], ['sh', 'journalctl -u ssh.service -n 50'], ['sh', 'command -v git'], ['ps', 'Get-Process -Name node']] as const) {
      const p = proposeGenericEntry(shell, command);
      expect(p).toBeDefined();
      expect(matchTemplate(parseTemplate((p as { template: string }).template, shell), command, shell === 'sh' ? 'posix' : 'windows').ok).toBe(true);
    }
  });
});

describe('proposeGenericEntry: hostile values never match the template', () => {
  const unit = parseTemplate(proposeGenericEntry('sh', 'systemctl status foo')?.template as string, 'sh');
  it.each(['foo;reboot', 'foo$(id)', 'foo`id`', '-a', '--no-pager', 'foo bar', '../x', 'a/b', 'foo|id', 'foo&', "foo'", 'foo"', 'foo>x', 'a..b', '.foo', 'foo.', 'x'.repeat(65), 'fo\no', 'ｆoo'])('systemctl status %j is refused', (value) => {
    expect(matchTemplate(unit, `systemctl status ${value}`, 'posix').ok).toBe(false);
  });

  it('the fixed words stay fixed: another sub-command or another command never matches', () => {
    for (const line of ['systemctl restart foo', 'systemctl stop foo', 'systemctl status', 'systemctl status foo bar', 'systemctl  status foo']) expect(matchTemplate(unit, line, 'posix').ok).toBe(false);
  });

  const lines = parseTemplate(proposeGenericEntry('sh', 'journalctl -n 50')?.template as string, 'sh');
  it.each(['-1', '100000', '1e3', '0x10', '05', '5;id', ' 5', '+5', ''])('journalctl -n %j is refused', (value) => {
    expect(matchTemplate(lines, `journalctl -n ${value}`, 'posix').ok).toBe(false);
  });
});

describe('proposeGenericEntry: the template is one a signed policy can hold', () => {
  it.each([
    ['sh', 'command -v git'],
    ['sh', 'systemctl status foo'],
    ['sh', 'journalctl -u ssh.service -n 50'],
    ['sh', 'ethtool -i enp0s31f6'],
    ['ps', 'Get-Service -Name Spooler'],
  ])('%s: %s parses as a typed entry and every accepted preview is read-only', (shell, command) => {
    const p = proposeGenericEntry(shell, command);
    expect(p).toBeDefined();
    expect(() => parseTemplate((p as { template: string }).template, shell as 'sh' | 'ps')).not.toThrow();
    for (const line of (p as { sampleAccepted: string[] }).sampleAccepted) expect(classifyReadOnly(shell, line).readOnly).toBe(true);
  });
});

describe('classifyReadOnly: command -v', () => {
  it('prints where a command is found and runs nothing', () => {
    expect(classifyReadOnly('sh', 'command -v git').readOnly).toBe(true);
    expect(classifyReadOnly('bash', 'command -V git').readOnly).toBe(true);
  });
  it.each(['command git', 'command -p git', 'command -v', 'command -v git node', 'command -v git; id', 'command -v $x', 'command -v -p git'])('%s is not read-only', (command) => {
    expect(classifyReadOnly('sh', command).readOnly).toBe(false);
  });
});
