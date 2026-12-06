import { describe, expect, it } from 'vitest';
import { prepareAllow } from './allowFlow.js';
import { entryTextOf, genericOf, previewLine } from './genericAllow.js';

// User rule 2026-12-05: a recognised read-only request is PROPOSED as a generic typed template, pre-selected, switchable back to the exact entry.

describe('genericOf', () => {
  it('proposes the template of a recognised read-only command with a name or a number', () => {
    expect(genericOf({ shell: 'sh', command: 'systemctl status nginx' })?.template).toBe('systemctl status <unit:name(dot)>');
    expect(genericOf({ shell: 'sh', command: 'command -v git' })?.template).toBe('command -v <tool:name>');
  });

  it('proposes nothing for a command with nothing to generalise, or that is not read-only, or without a shell or command', () => {
    expect(genericOf({ shell: 'sh', command: 'df -h /home/wadeck' })).toBeUndefined();
    expect(genericOf({ shell: 'sh', command: 'hostname' })).toBeUndefined();
    expect(genericOf({ shell: 'sh', command: 'systemctl restart nginx' })).toBeUndefined();
    expect(genericOf({ command: 'systemctl status nginx' })).toBeUndefined();
    expect(genericOf({ shell: 'sh' })).toBeUndefined();
  });

  it('proposes nothing for a renewal (the entry that exists is replaced as it is) or a cut command', () => {
    expect(genericOf({ shell: 'sh', command: 'systemctl status nginx', renewal: {} })).toBeUndefined();
    expect(genericOf({ shell: 'sh', command: 'systemctl status nginx', commandTruncated: true })).toBeUndefined();
  });
});

describe('entryTextOf', () => {
  const row = { shell: 'sh', command: 'journalctl -u ssh.service -n 50' };
  it('the generic scope signs the template, the exact scope the command asked', () => {
    expect(entryTextOf(row, 'generic')).toBe('journalctl -u <unit:name(dot)> -n <n:int(0,99999)>');
    expect(entryTextOf(row, 'exact')).toBe(row.command);
  });
  it('a request with no proposal always signs its command, whatever the scope', () => {
    expect(entryTextOf({ shell: 'sh', command: 'df -h /home' }, 'generic')).toBe('df -h /home');
    expect(entryTextOf({ shell: 'sh', command: 'orch deploy' }, 'generic')).toBe('orch deploy');
  });
});

describe('previewLine', () => {
  it('says what the template accepts and refuses, in one line', () => {
    const proposal = genericOf({ shell: 'sh', command: 'systemctl status nginx' });
    const line = previewLine(proposal as NonNullable<typeof proposal>);
    expect(line).toMatch(/^Accepts systemctl status job1/);
    expect(line).toMatch(/Refuses systemctl status -a/);
    expect(line).not.toContain('\n');
  });
});

describe('prepareAllow: a template is signed as typed only when the page says so', () => {
  const context = { ok: true, target: { uuid: '22222222-2222-4222-8222-222222222222', name: 'desktop' }, toSelf: true, policyMode: 'admin', adminKeyId: 'k', adminPublicKey: 'p', current: null, source: 's', delivery: 'install' } as never;
  const TEXT = 'systemctl status <unit:name(dot)>';

  it('typed: the entry is a template', async () => {
    const prepared = await prepareAllow(context, { shell: 'sh', command: TEXT, typed: true }, 1_800_000_000);
    expect(prepared.changed && prepared.added).toEqual([{ shell: 'sh', template: TEXT }]);
  });

  it('not typed: a command that looks like a placeholder is refused, never turned into a template', async () => {
    await expect(prepareAllow(context, { shell: 'sh', command: TEXT }, 1_800_000_000)).rejects.toThrow(/cannot hold a <label:type> placeholder/);
  });

  it('typed but the text is no template: refused in plain words', async () => {
    await expect(prepareAllow(context, { shell: 'sh', command: 'systemctl status nginx', typed: true }, 1_800_000_000)).rejects.toThrow(/is not a typed entry/);
  });
});
