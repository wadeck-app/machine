import { describe, expect, it } from 'vitest';
import { createJoinLog, JOIN_LOG_FILE, JOIN_LOG_MAX_BYTES, readJoinLogTail, type JoinLogFs } from './joinLog.js';

// The diagnostic log of `machine join` (item 9): one timestamped line per step, appended in <configDir>/join.log, never a PIN or a secret, bounded. In-memory fs and clock: nothing touches the disk.

function memoryFs(initial = ''): JoinLogFs & { text: () => string; failAppend?: string } {
  let content = initial;
  let exists = initial !== '';
  const fs: JoinLogFs & { text: () => string; failAppend?: string } = {
    append: (_path, text) => {
      if (fs.failAppend !== undefined) {
        throw new Error(fs.failAppend);
      }
      content += text;
      exists = true;
    },
    read: () => {
      if (!exists) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }
      return content;
    },
    write: (_path, text) => {
      content = text;
      exists = true;
    },
    text: () => content,
  };
  return fs;
}
const clock = (iso: string[]) => () => new Date(iso.shift() as string);

describe('createJoinLog', () => {
  it('appends one line per call: the UTC time, a space, the text; the file is join.log in the config directory', () => {
    const fs = memoryFs();
    const paths: string[] = [];
    const log = createJoinLog({ configDir: '/cfg', now: clock(['2026-12-21T12:00:00.000Z', '2026-12-21T12:00:01.500Z']), fs: { ...fs, append: (p, t) => (paths.push(p), fs.append(p, t)) } });
    log.line('scan: nothing answered');
    log.line('connect 192.168.1.220:47921: ok');
    expect(fs.text()).toBe('2026-12-21T12:00:00.000Z scan: nothing answered\n2026-12-21T12:00:01.500Z connect 192.168.1.220:47921: ok\n');
    expect(log.path.replace(/\\/g, '/')).toBe(`/cfg/${JOIN_LOG_FILE}`);
    expect(paths.map((p) => p.replace(/\\/g, '/'))).toEqual(['/cfg/join.log', '/cfg/join.log']);
  });

  it('a control character cannot forge a line or drive the terminal: it becomes a space', () => {
    const fs = memoryFs();
    const log = createJoinLog({ configDir: '/cfg', now: clock(['2026-12-21T12:00:00.000Z']), fs });
    log.line('failed: a\nfake line\u001b[31m');
    expect(fs.text()).toBe('2026-12-21T12:00:00.000Z failed: a fake line [31m\n');
  });

  it('a log that cannot be written never stops the join: the first failure is reported once through onError, with the cause and the fix', () => {
    const fs = memoryFs();
    fs.failAppend = 'EACCES: permission denied';
    const errors: string[] = [];
    const log = createJoinLog({ configDir: '/cfg', now: () => new Date(0), fs, onError: (m) => errors.push(m) });
    log.line('a');
    log.line('b');
    expect(errors).toEqual(['join.log could not be written (EACCES: permission denied): the join goes on without it. Check the permissions of /cfg']);
  });

  it('is bounded: past the limit the oldest lines go, the newest stay, and a line is never cut in half', () => {
    const line = `2026-12-21T12:00:00.000Z ${'x'.repeat(95)}\n`;
    const fs = memoryFs(line.repeat(Math.ceil(JOIN_LOG_MAX_BYTES / line.length) + 1));
    const log = createJoinLog({ configDir: '/cfg', now: () => new Date('2026-12-21T12:00:01.000Z'), fs });
    log.line('newest');
    const text = fs.text();
    expect(text.length).toBeLessThan(JOIN_LOG_MAX_BYTES);
    expect(text.endsWith('2026-12-21T12:00:01.000Z newest\n')).toBe(true);
    expect(text.split('\n').filter((l) => l !== '').every((l) => l.startsWith('2026-12-21T12:00:0'))).toBe(true);
  });
});

describe('readJoinLogTail (machine join --log)', () => {
  it('the last lines, oldest first', () => {
    const fs = memoryFs('l1\nl2\nl3\nl4\n');
    expect(readJoinLogTail('/cfg', 2, fs)).toEqual({ ok: true, path: expect.stringMatching(/join\.log$/), text: 'l3\nl4\n' });
  });

  it('no log yet: says where it will be and what writes it', () => {
    const r = readJoinLogTail('/cfg', 20, memoryFs());
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toMatch(/^no join log yet: .*join\.log is written by `machine join` and `machine join --via`, one line per step\. Run one of them first$/);
    }
  });
});
