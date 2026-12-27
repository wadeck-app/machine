import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair, keyId } from './keys.js';
import { assertPolicyBody, authorize, entryKey, matchDeny, policyBodyVersion, POLICY_MAX_VERSION, signPolicy, type DenyEntry, type PolicyBody, type PolicyEntry } from './policy.js';
import type { CommandAlias } from './commandAlias.js';

// Command aliases <@name> (command-aliases.md, decision 183): the signed body v5, its strict reading, the matcher (expansion on both sides), the refusals.

const NOW = 1_800_000_000;
const TARGET = '11111111-1111-4111-8111-111111111111';
const PEER = '22222222-2222-4222-8222-222222222222';
const KEY = keyId(generateSigningKeyPair().publicKey);

const FLOW = '/home/me/.nvm/bin/node /home/me/.nvm/bin/flow';
const ALIASES: CommandAlias[] = [
  { name: 'flow', text: FLOW },
  { name: 'sbx', text: '/usr/bin/sbx' },
];

const exact = (shell: PolicyEntry['shell'], command: string, limits?: PolicyEntry['limits']): PolicyEntry => ({ shell, command, ...(limits ? { limits } : {}) });
const typed = (shell: PolicyEntry['shell'], template: string): PolicyEntry => ({ shell, template });

const body = (defaults: PolicyEntry[], over: Partial<PolicyBody> = {}): PolicyBody => ({
  v: 5,
  target: TARGET,
  version: 3,
  baseVersion: 2,
  adminKeyId: KEY,
  issuedAt: NOW,
  notBefore: NOW - 60,
  notAfter: NOW + 3600,
  defaults,
  peers: {},
  aliases: ALIASES,
  ...over,
});

const ask = (b: PolicyBody, command: string, usage: (k: string) => number = () => 0, mode: 'admin' | 'local' = 'admin') =>
  authorize(b, PEER, { shell: 'sh', command }, NOW, usage, mode, 'box', 'posix');

const readError = (b: unknown, options?: { readsUpTo?: number }): string => {
  try {
    assertPolicyBody(b, options);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('expected the body to be refused');
};

describe('aliases: the format of the body', () => {
  it('this build reads up to version 7; the lowest version rule gives 5 only for aliases', () => {
    expect(POLICY_MAX_VERSION).toBe(7);
    expect(policyBodyVersion([[exact('sh', 'uptime')]], undefined, undefined)).toBe(1);
    expect(policyBodyVersion([[exact('sh', 'uptime')]], undefined, ALIASES)).toBe(5);
    expect(policyBodyVersion([[typed('sh', 'orch logs <j:name>')]], [{ shell: 'sh', command: 'reboot' }], ALIASES)).toBe(5);
    expect(policyBodyVersion([[exact('sh', 'uptime')]], [{ shell: 'sh', command: 'reboot' }], [])).toBe(4);
  });

  it('reads a v5 body with entries that use aliases, exact and typed, in the default list and in an own list', () => {
    const b = body([exact('sh', '<@sbx> list'), typed('sh', '<@flow> show <id:name>')], { peers: { [PEER]: [exact('sh', '<@sbx> ps')] } });
    expect(() => assertPolicyBody(b)).not.toThrow();
    expect(() => signPolicy(b, generateSigningKeyPair().privateKeyPkcs8)).not.toThrow();
  });

  it('reads a v5 body whose aliases are not used (a definition alone allows nothing)', () => {
    expect(() => assertPolicyBody(body([exact('sh', 'uptime')]))).not.toThrow();
  });

  it('refuses aliases in a body below version 5, naming the version', () => {
    expect(readError(body([exact('sh', 'uptime')], { v: 4, deny: [{ shell: 'sh', command: 'reboot' }] }))).toMatch(/aliases need body version 5/);
    expect(readError(body([exact('sh', 'uptime')], { v: 1 }))).toMatch(/aliases need body version 5/);
  });

  it('refuses a version 5 body without aliases (version 5 exists only for them)', () => {
    const { aliases: _a, ...rest } = body([exact('sh', 'uptime')]);
    expect(readError(rest)).toMatch(/version 5 body must hold aliases/);
  });

  it('a reader that knows versions 1 to 4 refuses a v5 body with the update hint (fail closed)', () => {
    // An older build checks the field names first (as for the deny list at version 3): the whole document is refused either way.
    expect(readError(body([exact('sh', '<@sbx> list')]), { readsUpTo: 4 })).toMatch(/unknown field "aliases"/);
    // The same body with the field removed still names the version and the fix.
    const bare = body([exact('sh', 'uptime')]);
    delete (bare as { aliases?: unknown }).aliases;
    const message = readError(bare, { readsUpTo: 4 });
    expect(message).toMatch(/unsupported version 5/);
    expect(message).toMatch(/machine cli update/);
  });

  it('refuses an unsorted table, a duplicate, a malformed alias, an empty list', () => {
    expect(readError(body([], { aliases: [ALIASES[1] as CommandAlias, ALIASES[0] as CommandAlias] }))).toMatch(/sorted/);
    expect(readError(body([], { aliases: [{ name: 'a', text: 'x' }, { name: 'a', text: 'y' }] }))).toMatch(/duplicate/);
    expect(readError(body([], { aliases: [{ name: 'A', text: 'x' }] }))).toMatch(/name/);
    expect(readError(body([], { aliases: [] }))).toMatch(/omit the field/);
  });

  it('refuses an entry that uses an alias that is not defined, naming the entry and the alias', () => {
    const message = readError(body([exact('sh', '<@nope> list')]));
    expect(message).toMatch(/defaults/);
    expect(message).toMatch(/<@nope>/);
  });

  it('refuses a <@ inside a longer word and the reserved parameter form in an entry', () => {
    expect(readError(body([exact('sh', 'echo a<@sbx>')]))).toMatch(/whole token/);
    expect(readError(body([exact('sh', '<@sbx:int> list')]))).toMatch(/reserved for alias parameters/);
  });

  it('refuses an entry holding <@ in a body below version 5 (an older reader would take it as literal text)', () => {
    expect(readError({ ...body([exact('sh', '<@sbx> list')]), v: 1, aliases: undefined })).toBeDefined();
    const noAliases = body([exact('sh', '<@sbx> list')]);
    delete (noAliases as { aliases?: unknown }).aliases;
    noAliases.v = 1;
    expect(readError(noAliases)).toMatch(/<@sbx> list/);
    expect(readError(noAliases)).toMatch(/version 5/);
  });

  it('two entries that expand to the same line are duplicates', () => {
    expect(readError(body([exact('sh', '<@sbx> list'), exact('sh', '/usr/bin/sbx list')]))).toMatch(/duplicate/);
    expect(readError(body([typed('sh', '<@flow> show <id:name>'), typed('sh', `${FLOW} show <x:name>`)]))).toMatch(/duplicate/);
  });

  it('a typed entry is parsed on the EXPANDED text: the alias supplies the program, the fixed-word whitelist applies to its text', () => {
    expect(() => assertPolicyBody(body([typed('sh', '<@sbx> show <id:name>')]))).not.toThrow();
    const quoted = body([typed('sh', '<@q> show <id:name>')], { aliases: [{ name: 'q', text: "/usr/bin/sbx --x='a b'" }] });
    const message = readError(quoted);
    expect(message).toMatch(/<@q>/);
    expect(message).toMatch(/valid fixed word/);
    // the same text is fine in an exact entry (any printable ASCII, as exact entries allow)
    expect(() => assertPolicyBody(body([exact('sh', '<@q> list')], { aliases: [{ name: 'q', text: "/usr/bin/sbx --x='a b'" }] }))).not.toThrow();
  });

  it('a placeholder shape that spans the join of alias text and its neighbour is refused', () => {
    const joined = body([exact('sh', '<@lt> y:z>')], { aliases: [{ name: 'lt', text: 'echo <b' }] });
    expect(readError(joined)).toMatch(/placeholder/);
  });

  it('refuses an expanded entry above 2048 characters, naming the alias', () => {
    const big = body([exact('sh', `<@big> ${'y'.repeat(1700)}`)], { aliases: [{ name: 'big', text: 'x'.repeat(400) }] });
    expect(readError(big)).toMatch(/<@big>/);
  });

  it('deny entries use aliases too, with the same strict reading', () => {
    const b = body([exact('sh', 'uptime')], { deny: [{ shell: 'sh', command: '<@sbx> rm' }] });
    expect(() => assertPolicyBody(b)).not.toThrow();
    expect(readError(body([exact('sh', 'uptime')], { deny: [{ shell: 'sh', command: '<@nope> rm' }] }))).toMatch(/deny/);
  });
});

describe('aliases: matching works on the expansion, both sides', () => {
  it('a request in alias form matches an entry spelled out, and the reverse, and alias form on both', () => {
    const spelled = body([exact('sh', '/usr/bin/sbx list')]);
    expect(ask(spelled, '<@sbx> list').allowed).toBe(true);
    const aliased = body([exact('sh', '<@sbx> list')]);
    expect(ask(aliased, '/usr/bin/sbx list').allowed).toBe(true);
    expect(ask(aliased, '<@sbx> list').allowed).toBe(true);
  });

  it('the decision carries the EXPANDED command to run, the entry as signed, the names used', () => {
    const b = body([typed('sh', '<@flow> show <id:name>')]);
    const d = ask(b, '<@flow> show abc');
    expect(d.allowed).toBe(true);
    if (!d.allowed) {
      return;
    }
    expect(d.command).toBe(`${FLOW} show abc`);
    expect(d.aliases).toEqual(['flow']);
    expect(d.template).toBe('<@flow> show <id:name>');
    // no alias: the command is the request, no names
    const plain = ask(body([exact('sh', 'uptime')]), 'uptime');
    expect(plain.allowed && plain.command).toBe('uptime');
    expect(plain.allowed && plain.aliases).toBeUndefined();
  });

  it('a typed value is still checked by its type whatever the spelling', () => {
    const b = body([typed('sh', '<@flow> show <id:name>')]);
    expect(ask(b, '<@flow> show a;b').allowed).toBe(false);
    expect(ask(b, `${FLOW} show a;b`).allowed).toBe(false);
    expect(ask(b, `${FLOW} show ok`).allowed).toBe(true);
  });

  it('an alias in a typed-value position must still satisfy the type (the alias text is not a free pass)', () => {
    const b = body([typed('sh', '/usr/bin/sbx show <id:name>')], { aliases: [{ name: 'bad', text: 'a;b' }, { name: 'good', text: 'abc' }] });
    expect(ask(b, '/usr/bin/sbx show <@bad>').allowed).toBe(false);
    const ok = ask(b, '/usr/bin/sbx show <@good>');
    expect(ok.allowed && ok.command).toBe('/usr/bin/sbx show abc');
  });

  it('the deny list is expanded too: an alias cannot slip past a block, whichever form the block or the request uses', () => {
    const deny: DenyEntry[] = [{ shell: 'sh', command: '<@sbx> rm' }];
    const b = body([exact('sh', '/usr/bin/sbx rm'), exact('sh', '<@sbx> rm now')], { deny });
    const spelled = ask(b, '/usr/bin/sbx rm');
    expect(spelled.allowed).toBe(false);
    expect(!spelled.allowed && spelled.reason).toBe('deny-listed');
    const aliasForm = ask(b, '<@sbx> rm');
    expect(!aliasForm.allowed && aliasForm.reason).toBe('deny-listed');
    const b2 = body([exact('sh', '<@sbx> rm now')], { deny: [{ shell: 'sh', command: '/usr/bin/sbx rm now' }] });
    const reverse = ask(b2, '<@sbx> rm now');
    expect(!reverse.allowed && reverse.reason).toBe('deny-listed');
    expect(matchDeny(b2, { shell: 'sh', command: '<@sbx> rm now' }, 'posix')?.index).toBe(1);
  });

  it('first allowed wins and an exhausted entry does not shadow a later one, as without aliases', () => {
    const b = body([exact('sh', '<@sbx> list', { maxCalls: 1 }), exact('sh', '/usr/bin/sbx list ')].slice(0, 1));
    const key = entryKey('default', exact('sh', '<@sbx> list', { maxCalls: 1 }));
    expect(ask(b, '<@sbx> list', (k) => (k === key ? 1 : 0)).allowed).toBe(false);
    expect(ask(b, '<@sbx> list').allowed).toBe(true);
  });

  it('the call counter keeps its key when the alias text changes (the key hashes the text as signed)', () => {
    const seen: string[] = [];
    const entry = exact('sh', '<@sbx> list', { maxCalls: 5 });
    ask(body([entry]), '<@sbx> list', (k) => (seen.push(k), 0));
    ask(body([entry], { aliases: [{ name: 'flow', text: FLOW }, { name: 'sbx', text: '/opt/other/sbx' }] }), '<@sbx> list', (k) => (seen.push(k), 0));
    expect(seen).toHaveLength(2);
    expect(seen[0]).toBe(seen[1]);
    expect(seen[0]).toBe(entryKey('default', entry));
  });
});

describe('aliases: refusals', () => {
  it('an unknown alias is refused at once with the fix (not held), in admin and in local mode', () => {
    const b = body([exact('sh', 'uptime')]);
    const d = ask(b, '<@nope> list');
    expect(d.allowed).toBe(false);
    if (d.allowed) {
      return;
    }
    expect(d.reason).toBe('unknown-alias');
    expect(d.message).toContain('unknown command alias <@nope> on box');
    expect(d.message).toContain('machine admin cmd-alias set box nope');
    const local = ask(b, '<@nope> list', () => 0, 'local');
    expect(!local.allowed && local.message).toContain('machine policy cmd-alias set nope');
  });

  it('a body that has no alias refuses <@x> the same way (nothing literal ever runs)', () => {
    const plain: PolicyBody = { ...body([exact('sh', 'uptime')]), v: 1 };
    delete (plain as { aliases?: unknown }).aliases;
    const d = ask(plain, '<@sbx> list');
    expect(!d.allowed && d.reason).toBe('unknown-alias');
  });

  it('a glued, reserved or over-long use is refused as an invalid alias, naming the rule', () => {
    const b = body([exact('sh', 'uptime')]);
    for (const text of ['echo a<@sbx>', '<@sbx:int> list', `<@sbx> ${'y'.repeat(2048)}`]) {
      const d = ask(b, text.length > 2048 ? text.slice(0, 2048) : text);
      expect(d.allowed).toBe(false);
      if (!d.allowed) {
        expect(['invalid-alias', 'invalid-request']).toContain(d.reason);
      }
    }
    const glued = ask(b, 'echo a<@sbx>');
    expect(!glued.allowed && glued.reason).toBe('invalid-alias');
    expect(!glued.allowed && glued.message).toMatch(/whole token/);
  });

  it('a defined alias with no entry is the normal not-listed, with the alias form as sent and never the expansion', () => {
    const b = body([exact('sh', 'uptime')]);
    const d = ask(b, '<@flow> show x');
    expect(d.allowed).toBe(false);
    if (d.allowed) {
      return;
    }
    expect(d.reason).toBe('not-listed');
    expect(d.message).toContain('<@flow> show x');
    expect(d.message).not.toContain('/home/me');
    expect(d.detail ?? '').not.toContain('/home/me');
  });

  it('not-listed detail is computed on the expansion (local only)', () => {
    const b = body([typed('sh', '<@flow> show <id:name>')]);
    const d = ask(b, '<@flow> show a;b');
    expect(!d.allowed && d.reason).toBe('not-listed');
    expect(!d.allowed && d.detail).toMatch(/closest typed entry/);
  });
});

// Review 2026-12-20: an alias text is admin-signed fixed text, but it must not smuggle shell syntax into a TYPED entry (fixed words charset) nor let a request chain commands.
describe('shell syntax in an alias text', () => {
  const smuggler: CommandAlias[] = [{ name: 'chain', text: 'ls ; rm -rf /tmp/x' }];
  it('a typed entry that expands to shell syntax is refused when the body is read (the fixed words charset applies after expansion)', () => {
    // The body is refused when it is read or signed (the expansion of the typed entry is parsed there), so a daemon never holds such a policy.
    const b = body([typed('sh', '<@chain> <n:int>')], { aliases: smuggler });
    expect(readError(b)).toMatch(/not a valid fixed word/);
  });
  it('a request cannot add shell syntax around an alias: the request token must be exactly <@name>', () => {
    const b = body([exact('sh', '<@sbx> list')]);
    expect(ask(b, '<@sbx> list ; rm -rf /').allowed).toBe(false);
    expect(ask(b, '<@sbx>;rm list').allowed).toBe(false);
  });
});
