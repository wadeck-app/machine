import { describe, expect, it } from 'vitest';
import { aliasProgramProblem } from './aliasProgram.js';
import { commandAliasView } from './allowedList.js';
import { nextCommandAliasBody } from './policyEdit.js';

const ctx = { target: '11111111-1111-4111-8111-111111111111', adminKeyId: 'a'.repeat(32), now: 1_800_000_000, machineName: 'box' };

describe('aliasProgramProblem', () => {
  it.each([
    ['/usr/bin/node /usr/bin/flow'],
    ['C:/ProgramData/machine/nodejs/node.exe C:/x/queue.js'],
    ['/usr/bin/node src/main.js'],
    ['node --version'],
    ['C:/tools/node.exe C:/x/queue.js'],
  ])('accepts %j', (text) => {
    expect(aliasProgramProblem(text)).toBeUndefined();
  });

  it('refuses a Windows program path with a space and gives the junction and the new text', () => {
    const problem = aliasProgramProblem('C:/Program Files/nodejs/node.exe C:/x/queue.js') as string;
    expect(problem).toContain('holds a space');
    expect(problem).toContain('mklink /J C:\\ProgramData\\machine\\nodejs "C:\\Program Files\\nodejs"');
    expect(problem).toContain('"C:/ProgramData/machine/nodejs/node.exe C:/x/queue.js"');
  });

  it('refuses an 8.3 name', () => {
    const problem = aliasProgramProblem('C:/PROGRA~1/nodejs/node.exe C:/x/queue.js') as string;
    expect(problem).toContain('"~"');
    expect(problem).toContain('mklink /J C:\\ProgramData\\machine\\nodejs "C:\\PROGRA~1\\nodejs"');
  });

  it('gives a ln -s on Unix', () => {
    const problem = aliasProgramProblem('/opt/my$tool/bin/node /opt/x.js') as string;
    expect(problem).toContain("ln -s '/opt/my$tool/bin' /opt/machine/bin");
    expect(problem).toContain('"/opt/machine/bin/node /opt/x.js"');
  });

  it('is applied when an alias is signed: nothing is built', () => {
    expect(() => nextCommandAliasBody(undefined, ctx, { kind: 'set', name: 'q', text: 'C:/Program Files/nodejs/node.exe C:/x/queue.js' })).toThrow(/<@q> is refused.*mklink \/J.*Nothing was signed/);
  });

  it('is a warning on an existing table (list), never a refusal', () => {
    const body = { defaults: [], peers: {}, aliases: [{ name: 'q', text: 'C:/Program Files/nodejs/node.exe C:/x/queue.js' }, { name: 'ok', text: '/usr/bin/x' }] };
    const [q, ok] = commandAliasView(body);
    expect(q?.warning).toContain('mklink /J');
    expect(ok).not.toHaveProperty('warning');
  });
});
