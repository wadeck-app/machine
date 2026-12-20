import { entryFromText } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { pathPrefixRefusal, pathSecretWarnings, refuseUnsafePathTokens, unsafeTypedWarnings } from './allowSafety.js';

// "What a type cannot make safe" (typed-parameters.md): a typed entry on one of these programs or options is signed with a LOUD warning,
// never refused (the owner decides). An exact entry is not concerned: its text is written whole by the owner.

const warn = (text: string, shell: 'sh' | 'cmd' | 'ps' | 'bash' = 'sh'): string[] => unsafeTypedWarnings(entryFromText(text, shell));

describe('unsafeTypedWarnings', () => {
  it.each([
    'npm run <s:name>',
    'npm test <s:name>',
    'npm install <s:name>',
    'git pull <r:name>',
    'git -C <d:name> status',
    'git -c <k:name> status',
    'git fetch --upload-pack=<x:name>',
    'docker compose -f <f:name> up',
    'docker run <i:name>',
    'docker exec <c:name> ls',
    'find . -exec <c:name>',
    'tar --to-command=<c:name> -xf a.tar',
    'zip -TT <c:name> a.zip',
    'curl -o <f:name> http://x',
    'wget -e <c:name> http://x',
    'ssh -o <o:name> host',
    'ethtool -f <i:name> x',
    'ip netns exec <n:name> ls',
    'sudo <c:name>',
    'node -e <c:name>',
    'npx <p:name>',
    'orch add <j:name>',
    'orch edit <j:name>',
    'orch exec <j:name>',
    'orch stop --kill-jobs <j:name>',
    'queue sub add --command <c:name>',
    'queue dlq clear <q:name>',
    'flow worker source add --command <c:name>',
    'agent-browser eval <c:name>',
    'agent-browser open <u:name>',
    'machine run <m:name>',
    'machine admin allow <m:name>',
    'machine policy allow <m:name>',
    'machine join <r:name> --yes-final-code <c:name>',
    'tool --token <t:name>',
    'tool --invite=<t:name>',
    'tool credentials <u:name> <p:name>',
    'task delete --all <x:name>',
  ])('warns for the typed entry %s', (text) => {
    const w = warn(text);
    expect(w.length, text).toBeGreaterThan(0);
    for (const line of w) expect(line).toMatch(/^\[warn\]/);
  });

  it.each(['orch logs <j:name> --tail <n:int(1,500)>', 'journalctl -u <u:enum(ssh.service|machine.service)> --lines=<n:int(1,500)> --no-pager', 'task show <id:hexid(8)> --json', 'git show <r:hexid(40)>', 'ping <p:port>', 'npm.cmd ls <p:name>'])('does not warn for %s', (text) => {
    expect(warn(text)).toEqual([]);
  });

  it('knows the program under a path or an extension', () => {
    expect(warn('/usr/bin/sudo <c:name>').length).toBeGreaterThan(0);
    expect(warn('NPX.CMD <p:name>').length).toBeGreaterThan(0);
    expect(warn('C:/tools/node.exe -e <c:name>', 'cmd').length).toBeGreaterThan(0);
  });

  it('an exact entry is never warned about (its text is written whole by the owner)', () => {
    expect(warn('npm run build')).toEqual([]);
    expect(warn('sudo reboot')).toEqual([]);
  });

  it('says what makes each case unsafe, naming the cause', () => {
    expect(warn('npm run <s:name>').join('\n')).toMatch(/script/);
    expect(warn('sudo <c:name>').join('\n')).toMatch(/executes|writes/);
    expect(warn('orch add <j:name>').join('\n')).toMatch(/stores/);
    expect(warn('machine run <m:name>').join('\n')).toMatch(/relays|widens/);
    expect(warn('tool --token <t:name>').join('\n')).toMatch(/audit log/);
    expect(warn('task delete --all <x:name>').join('\n')).toMatch(/missing parameter/);
    expect(warn('agent-browser eval <c:name>').join('\n')).toMatch(/exact entries|fixed template/);
  });

  it('a warning names the fix: an exact entry', () => {
    expect(warn('sudo <c:name>').join('\n')).toMatch(/exact entry/);
  });
});

// Hard refusal at signing (threat model, path placeholders): a token that starts with `/` and holds a placeholder is allowed only with a few
// read-only programs and flags. The checks work on the template TEXT, so they do not depend on the compound-token parser of machine-core.

const LOG = '/home/wadeck/.config/flow/logs/<d:date>.ndjson';
const POOL = '/home/wadeck/pool/<r:name(dot,max=64)>';

describe('pathPrefixRefusal', () => {
  it.each([
    `tail -n <n:int(0,99)> ${LOG}`,
    `tail -q -c <n:int(0,99)> ${LOG}`,
    `head -n <n:int(1,50)> ${LOG}`,
    `grep -i -- <w:name(max=32)> ${LOG}`,
    `grep -i -n -c -F -w -v -m <n:int(1,9)> -- <w:name(max=32)> ${LOG}`,
    `ls -l ${POOL}`,
    `ls -latrhS1 ${POOL}`,
    `cat ${LOG}`,
    `wc -l ${LOG}`,
    `wc -l -w -c -m ${LOG}`,
    '/usr/bin/ls -l /home/wadeck/pool/<r:name>',
    'tail -n 5 /home/wadeck/x.log',
    'orch logs <j:name> --tail <n:int(1,500)>',
  ])('accepts %s', (text) => {
    expect(pathPrefixRefusal(text), text).toBeUndefined();
  });

  it.each([
    [`tail -f ${LOG}`, '-f'],
    [`tail -F ${LOG}`, '-F'],
    [`tail --follow ${LOG}`, '--follow'],
    [`tail --pid=<p:int(1,99)> ${LOG}`, '--pid'],
    [`tail -nf <n:int(0,9)> ${LOG}`, '-f'],
    [`head -f ${LOG}`, '-f'],
    [`grep -r -- <w:name> ${LOG}`, '-r'],
    [`grep -R -- <w:name> ${LOG}`, '-R'],
    [`grep -f <w:name> ${LOG}`, '-f'],
    [`grep -P -- <w:name> ${LOG}`, '-P'],
    [`grep -e <w:name> ${LOG}`, '-e'],
    [`grep -z -- <w:name> ${LOG}`, '-z'],
    [`grep -d <w:name> ${LOG}`, '-d'],
    [`grep --include=<w:name> -- x ${LOG}`, '--include'],
    [`grep -i <w:name> ${LOG}`, '--'],
    [`grep -i -- x <w:name> ${LOG}`, '<w:name>'],
    [`ls -l <o:name> ${POOL}`, '<o:name>'],
    [`grep -w <w:name> -- ${LOG}`, '--'],
    [`grep -i foo ${LOG}`, '--'],
    [`ls -R ${POOL}`, '-R'],
    [`ls -L ${POOL}`, '-L'],
    [`ls -lR ${POOL}`, '-R'],
    [`ls --recursive ${POOL}`, '--recursive'],
    [`cat -n ${LOG}`, '-n'],
    [`wc -L ${LOG}`, '-L'],
    [`wc --files0-from=<f:name> ${LOG}`, '--files0-from'],
    [`tee ${LOG}`, 'tee'],
    [`find ${POOL} -name x`, 'find'],
    [`flow run ${LOG}`, 'flow'],
    [`cp ${LOG} /tmp/x`, 'cp'],
    [`bash ${LOG}`, 'bash'],
    [`sh ${LOG}`, 'sh'],
    [`node ${LOG}`, 'node'],
    [`git show ${LOG}`, 'git'],
    [`sort ${LOG}`, 'sort'],
    [`tar -xf ${LOG}`, 'tar'],
    [`/x/<p:name> -l`, '<p:name>'],
  ])('refuses %s, naming %s and the fix', (text, named) => {
    const message = pathPrefixRefusal(text);
    expect(message, text).toBeDefined();
    expect(message).toContain(named);
    expect(message).toMatch(/allow the exact command instead, or remove the path placeholder/);
  });

  it('an entry without a path placeholder is never concerned', () => {
    expect(pathPrefixRefusal('tee <f:name>')).toBeUndefined();
    expect(pathPrefixRefusal('find . -name x')).toBeUndefined();
    expect(pathPrefixRefusal('cp /a/b /c/d')).toBeUndefined();
  });

  it('an exact entry is never refused', () => {
    expect(() => refuseUnsafePathTokens(entryFromText('tee /home/wadeck/x', 'sh'))).not.toThrow();
  });

  it('refuseUnsafePathTokens throws the message for a typed entry', () => {
    expect(() => refuseUnsafePathTokens({ shell: 'sh', template: `tail -f ${LOG}` })).toThrow(/-f.*allow the exact command instead/);
    expect(() => refuseUnsafePathTokens({ shell: 'sh', template: `tail -n 5 ${LOG}` })).not.toThrow();
  });

  // End to end through the real parser of compound tokens: what the admin types is what is refused or accepted.
  it.each([
    ['tail -f /home/wadeck/.config/flow/logs/<d:date>.ndjson', /-f/],
    ['tee /home/wadeck/.config/flow/logs/<d:name>', /tee/],
    ['grep -r -- <w:name> /home/wadeck/.config/flow/logs/<d:date>.ndjson', /-r/],
  ])('typed text %s is refused by the real parser path', (text, why) => {
    expect(() => refuseUnsafePathTokens(entryFromText(text, 'sh'))).toThrow(why);
  });

  it('typed text of the real use cases is accepted by the real parser path', () => {
    for (const text of [
      'tail -n <n:int(0,99)> /home/wadeck/.config/flow/logs/<d:date>.ndjson',
      'grep -i -- <w:name(max=32)> /home/wadeck/.config/flow/logs/<d:date>.ndjson',
      'ls -l /home/wadeck/pool/<r:name(dot,max=64)>',
    ]) {
      expect(() => refuseUnsafePathTokens(entryFromText(text, 'sh'))).not.toThrow();
    }
  });
});

describe('pathSecretWarnings', () => {
  it.each(['_secrets_', '.ssh', '.env', '.gnupg', '.aws'])('warns when a fixed part holds %s', (part) => {
    const w = pathSecretWarnings(`cat /home/wadeck/${part}/<f:name>`);
    expect(w.length).toBeGreaterThan(0);
    for (const line of w) {
      expect(line).toMatch(/^\[warn\]/);
      expect(line).toContain(part);
    }
  });

  it('does not warn for an ordinary path or a path without placeholder', () => {
    expect(pathSecretWarnings(`tail -n 5 ${LOG}`)).toEqual([]);
    expect(pathSecretWarnings('cat /home/wadeck/.ssh/config')).toEqual([]);
  });

  it('unsafeTypedWarnings adds them for a typed entry', () => {
    expect(unsafeTypedWarnings({ shell: 'sh', template: 'cat /home/wadeck/.ssh/<f:name>' }).join('')).toContain('.ssh');
  });
});

// Command aliases (command-aliases.md section 3, T-143): every check runs on the EXPANDED text, so `<@x>` as the program never hides a rule.
describe('the safety checks on command aliases', () => {
  const ALIASES = [
    { name: 'flow', text: '/home/me/.nvm/bin/node /home/me/.nvm/bin/flow' },
    { name: 'ls', text: '/bin/ls' },
    { name: 'npm', text: '/usr/bin/npm' },
    { name: 'cat', text: '/bin/cat' },
  ];
  const aliased = (text: string) => entryFromText(text, 'sh', undefined, ALIASES);

  it('warnings give the same result for an alias entry as for the spelled-out entry (expand, then check)', () => {
    const spelled = unsafeTypedWarnings(entryFromText('/usr/bin/npm run <s:name>', 'sh'));
    expect(spelled.length).toBeGreaterThan(0);
    expect(unsafeTypedWarnings(aliased('<@npm> run <s:name>'), ALIASES)).toEqual(spelled);
  });

  it('a path placeholder after an alias program is judged on the expanded program (refused for an unlisted program, accepted for ls)', () => {
    const bad = aliased('<@flow> logs /home/me/logs/<d:date>.log');
    expect(() => refuseUnsafePathTokens(bad, ALIASES)).toThrow(/"node" is not allowed with a path placeholder/);
    const ok = aliased('<@ls> -l /home/me/logs/<d:date>.log');
    expect(() => refuseUnsafePathTokens(ok, ALIASES)).not.toThrow();
    // the same check without the table must not silently pass: the entry cannot even be read
    expect(() => refuseUnsafePathTokens(ok)).toThrow(/unknown command alias/);
  });

  it('the path-secret warning runs on the expansion too', () => {
    const entry = aliased('<@cat> /home/me/.ssh/<n:name>');
    expect(() => refuseUnsafePathTokens(entry, ALIASES)).not.toThrow();
    expect(unsafeTypedWarnings(entry, ALIASES).join('')).toContain('.ssh');
  });

  it('node <script> worker --command warns: the rules are tested on the basename of the script too', () => {
    const entry = aliased('<@flow> worker --command=<c:name>');
    expect(unsafeTypedWarnings(entry, ALIASES).join('')).toContain('stores the value as a shell command');
    // without any alias: `node /x/flow worker` is the same case
    expect(warn('/usr/bin/node /opt/flow worker --command=<c:name>').join('')).toContain('stores the value as a shell command');
    expect(warn('bash /opt/queue sub --command <c:name>').join('')).toContain('stores the value as a shell command');
    // a script that is not a known program stays quiet
    expect(warn('node /opt/my-tool.js run <c:name>')).toEqual([]);
  });

  it('node -e is still the program rule (no script word before the flag)', () => {
    expect(warn('node -e <c:name>').join('')).toContain('executes or writes');
  });
});
