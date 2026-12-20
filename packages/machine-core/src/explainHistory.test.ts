import { describe, expect, it } from 'vitest';
import { appendAudit, GENESIS_HASH } from './audit.js';
import type { Json } from './canonical.js';
import { explainHistory, HISTORY_KIND_TITLES } from './explainHistory.js';
import { HISTORY_KINDS, summarizeRequests, type HistoryEntry } from './requests.js';

const PEER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const T0 = Date.UTC(2026, 10, 20, 12, 0, 0) / 1000;

const entry = (over: Partial<HistoryEntry>): HistoryEntry => ({ at: T0, kind: 'session', event: 'x', verified: true, peer: PEER, peerName: 'thinkcentre', ...over });

describe('explainHistory: the sentence, the tone and the tooltip of an entry of the audit history', () => {
  it('daemon-stopping says why the daemon stopped and what the stop cut, with the raw name only in the tooltip', () => {
    const e = explainHistory(entry({ event: 'daemon-stopping', peer: undefined, peerName: undefined, reason: 'command', facts: { holds: '1', running: '0' } }));
    expect(e.text).toBe('The daemon was stopped on request (a stop command, also used to restart it after an update): it cut 1 held request(s) and 0 running command(s)');
    expect(e.text).not.toContain('daemon-stopping');
    expect(e.title).toContain('daemon-stopping');
    expect(e.title).toContain('reason: command');
    expect(e.tone).toBe('warning');
  });

  it('daemon-stopping without the counts (an older daemon) still reads', () => {
    expect(explainHistory(entry({ event: 'daemon-stopping', reason: 'signal' })).text).toBe('The daemon was stopped: the system asked the process to end (SIGTERM or SIGINT)');
  });

  it('refused unknown-message tells to update the peer, with the machine named', () => {
    const e = explainHistory(entry({ kind: 'refused', event: 'refused', reason: 'unknown-message' }));
    expect(e.text).toBe('Refused: thinkcentre sent a message this version does not know: update the machines (machine cli update)');
    expect(e.title).toContain('unknown-message');
    expect(e.tone).toBe('warning');
  });

  it('a refusal keeps the command and the detail, and explains not-listed', () => {
    const e = explainHistory(entry({ kind: 'refused', event: 'refused', reason: 'not-listed', shell: 'sh', command: 'ls', detail: 'closest typed entry "x": token 2' }));
    expect(e.text).toBe('Refused: the command is not on the allowed list: sh "ls" (closest typed entry "x": token 2)');
  });

  it('an unknown refusal reason is shown as is, never hidden', () => {
    const e = explainHistory(entry({ kind: 'refused', event: 'refused', reason: 'brand-new-reason', shell: 'sh', command: 'ls' }));
    expect(e.text).toBe('Refused: brand-new-reason: sh "ls"');
    expect(e.title).toContain('brand-new-reason');
    expect(e.title).toContain('no description');
  });

  it('a refusal without a reason says so', () => {
    expect(explainHistory(entry({ kind: 'refused', event: 'refused' })).text).toBe('Refused: no reason in the log');
  });

  it('request-notice-end says that a machine told us a request ended, and how', () => {
    const e = explainHistory(entry({ event: 'request-notice-end', id: 'r1', facts: { outcome: 'allowed' } }));
    expect(e.text).toBe('thinkcentre told us a request ended: it was allowed');
    expect(e.title).toContain('request-notice-end');
    expect(e.title).toContain('outcome: allowed');
    expect(e.tone).toBe('success');
    expect(explainHistory(entry({ event: 'request-notice-end', facts: { outcome: 'deadline' } })).text).toBe('thinkcentre told us a request ended: nobody answered before its deadline');
    expect(explainHistory(entry({ event: 'request-notice-end', facts: { outcome: 'denied' } })).tone).toBe('warning');
    expect(explainHistory(entry({ event: 'request-notice-end', facts: { outcome: 'weird' } })).text).toBe('thinkcentre told us a request ended: weird');
  });

  it('request-notice says that a machine told us a request is waiting, or was refused', () => {
    expect(explainHistory(entry({ event: 'request-notice', facts: { state: 'held' } })).text).toBe('thinkcentre told us a request is waiting there for its owner');
    expect(explainHistory(entry({ event: 'request-notice', facts: { state: 'refused' } })).text).toBe('thinkcentre told us it refused a request');
    expect(explainHistory(entry({ event: 'request-notice' })).text).toBe('thinkcentre sent us a request notice');
  });

  it('session-closed explains each reason it can have', () => {
    expect(explainHistory(entry({ event: 'session-closed', reason: 'peer-revoked' })).text).toBe('The connection with thinkcentre was closed: this machine no longer trusts it (revoked or removed)');
    expect(explainHistory(entry({ event: 'session-closed', reason: 'too-many-refusals', facts: { refusals: '11' } })).text).toBe('The connection with thinkcentre was closed after 11 refused messages');
    expect(explainHistory(entry({ event: 'session-closed', reason: 'new-one' })).text).toBe('The connection with thinkcentre was closed (new-one)');
    expect(explainHistory(entry({ event: 'session-closed', reason: 'peer-revoked' })).tone).toBe('warning');
  });

  it('session-error shows the error of the connection', () => {
    const e = explainHistory(entry({ event: 'session-error', facts: { error: 'frame too large' } }));
    expect(e.text).toBe('The connection with thinkcentre broke: frame too large');
    expect(e.tone).toBe('danger');
  });

  it('the rate limiters say what was limited and for whom', () => {
    expect(explainHistory(entry({ event: 'run-rate-limited', facts: { limit: '60' } })).text).toBe('thinkcentre sent too many run requests (limit 60 per minute): the extra ones were refused for a minute');
    expect(explainHistory(entry({ event: 'document-delivery-rate-limited', kind: 'document', facts: { limit: '30' } })).text).toBe('thinkcentre sent too many documents (limit 30 per minute): the extra ones were refused for a minute');
    expect(explainHistory(entry({ event: 'request-notice-rate-limited', facts: { limit: '30', dropped: '4' } })).text).toBe('thinkcentre sent too many request notices (limit 30 per minute): 4 dropped');
  });

  it('held and hold-ended read as sentences', () => {
    expect(explainHistory(entry({ event: 'held', shell: 'sh', command: 'ls' })).text).toBe('thinkcentre asked to run sh "ls": waiting for the owner to allow or deny it');
    expect(explainHistory(entry({ event: 'hold-ended', holdOutcome: 'denied', note: 'not now', shell: 'sh', command: 'ls' })).text).toBe('The waiting request sh "ls" was denied by the owner (not now)');
    expect(explainHistory(entry({ event: 'hold-ended', holdOutcome: 'allowed', shell: 'sh', command: 'ls' })).tone).toBe('success');
    expect(explainHistory(entry({ event: 'hold-ended', holdOutcome: 'deadline', shell: 'sh', command: 'ls' })).text).toBe('The waiting request sh "ls" ended: nobody answered before its deadline');
    expect(explainHistory(entry({ event: 'hold-ended', holdOutcome: 'disconnected', facts: { closedBy: 'the daemon was stopping (command)' } })).text).toBe('The waiting request ended: the caller disconnected (the daemon was stopping (command))');
    expect(explainHistory(entry({ event: 'hold-ended', holdOutcome: 'whatever' })).text).toBe('The waiting request ended: whatever');
  });

  it('the allow set events, the remote denial and the requests list name who did what', () => {
    expect(explainHistory(entry({ event: 'allow-set-requested', facts: { count: '3', name: 'deploy' } })).text).toBe('thinkcentre asked to allow a set of 3 commands: deploy');
    expect(explainHistory(entry({ event: 'allow-set-ended', facts: { outcome: 'expired' } })).text).toBe('The set of commands asked by thinkcentre expired without an answer');
    expect(explainHistory(entry({ event: 'allow-set-ended', facts: { outcome: 'withdrawn' } })).text).toBe('thinkcentre withdrew its set of commands');
    expect(explainHistory(entry({ event: 'allow-set-ended', facts: { outcome: 'denied', byName: 'mac-m2' } })).text).toBe('The set of commands asked by thinkcentre was denied by mac-m2');
    expect(explainHistory(entry({ event: 'allow-set-resolved', facts: { deny: 'true', byName: 'mac-m2' } })).text).toBe('mac-m2 denied a set of commands');
    expect(explainHistory(entry({ event: 'allow-set-resolved', facts: { deny: 'false', byName: 'mac-m2' } })).text).toBe('mac-m2 declined some commands of a set');
    expect(explainHistory(entry({ event: 'request-denied-remotely', shell: 'sh', command: 'ls', facts: { byName: 'mac-m2' } })).text).toBe('mac-m2 denied the waiting request sh "ls" from a distance');
    expect(explainHistory(entry({ event: 'requests-list' })).text).toBe('thinkcentre listed the requests of this machine (read-only, admin-signed)');
  });

  it('the document events say what happened to the document', () => {
    expect(explainHistory(entry({ kind: 'document', event: 'document-accepted', facts: { kind: 'policy' } })).text).toBe('A policy document of the admin was installed');
    expect(explainHistory(entry({ kind: 'document', event: 'document-accepted', reason: 'already-installed', facts: { kind: 'policy' } })).text).toBe('A policy document of the admin was already in force: nothing changed');
    expect(explainHistory(entry({ kind: 'document', event: 'document-delivered', facts: { kind: 'policy', outcome: 'installed' } })).text).toBe('thinkcentre delivered a policy document: installed');
    expect(explainHistory(entry({ kind: 'document', event: 'document-delivery-refused', reason: 'unknown-version' })).text).toBe('A document from thinkcentre was refused: it uses an envelope version this build does not read (update both machines)');
    expect(explainHistory(entry({ kind: 'document', event: 'document-rejected', reason: 'install-refused', facts: { kind: 'policy' } })).text).toBe('A policy document of the admin was refused for good (install-refused)');
    expect(explainHistory(entry({ kind: 'document', event: 'document-deferred', reason: 'waiting-predecessor', facts: { kind: 'policy' } })).text).toBe('A policy document is kept in the inbox: it waits for the version before it');
    expect(explainHistory(entry({ kind: 'document', event: 'documents-unverified', facts: { count: '2' } })).text).toBe('2 document(s) from the relay failed verification and were deleted');
  });

  it('the notice, revocation and admin key events are explained', () => {
    expect(explainHistory(entry({ event: 'notice-undelivered', peer: undefined, peerName: undefined, facts: { recipientName: 'mac-m2', cause: 'unreachable' } })).text).toBe('A request notice could not be delivered to mac-m2 (unreachable)');
    expect(explainHistory(entry({ event: 'notice-recipient-outdated', peer: undefined, peerName: undefined, facts: { recipientName: 'mac-m2' } })).text).toBe('mac-m2 runs an older build that does not understand request notices: update it (machine cli update)');
    expect(explainHistory(entry({ event: 'notice-no-recipient', peer: undefined, peerName: undefined })).text).toBe('No machine is set to receive request notices: nobody is told about held or refused requests');
    expect(explainHistory(entry({ event: 'revocation-catchup', facts: { accepted: '2', refused: '0', lists: '2' } })).text).toBe('thinkcentre sent 2 revocation list(s): 2 accepted, 0 refused');
    expect(explainHistory(entry({ event: 'revocation-hello-missing' })).text).toBe('thinkcentre is an older build: it sent no hello, so it cannot catch up on revocations');
    expect(explainHistory(entry({ event: 'admin-key-copy-sent', peer: undefined, peerName: undefined, facts: { to: OTHER } }), { nameOf: (u) => (u === OTHER ? 'mac-m2' : undefined) }).text).toBe('An encrypted copy of the admin key was sent to mac-m2');
    expect(explainHistory(entry({ event: 'admin-key-copy-received', peer: undefined, peerName: undefined, facts: { from: OTHER } })).text).toBe('An encrypted copy of the admin key came from 22222222 and waits for your accept or reject (machine admin key)');
    expect(explainHistory(entry({ event: 'audit-rotated', peer: undefined, peerName: undefined, facts: { entries: '5000' } })).text).toBe('The audit log was rotated: 5000 entries moved to an archive');
  });

  it('daemon-started, the held counterpart', () => {
    const e = explainHistory(entry({ event: 'daemon-started', peer: undefined, peerName: undefined }));
    expect(e.text).toBe('A new daemon run began: requests held before it are gone');
    expect(e.tone).toBe('info');
  });

  it('an event this version does not know shows its raw name, visibly', () => {
    const e = explainHistory(entry({ event: 'future-event', reason: 'because' }));
    expect(e.text).toBe('future-event (because)');
    expect(e.title).toContain('future-event');
    expect(e.title).toContain('no description');
    expect(e.tone).toBe('default');
  });

  it('a run keeps its one line and gets a tone from its outcome', () => {
    const base = { kind: 'run' as const, event: 'accepted', shell: 'sh', command: 'ls' };
    const ok = explainHistory(entry({ ...base, outcome: 'completed', exitCode: 0, durationMs: 1500 }));
    expect(ok.text).toBe('sh "ls" -> exit 0 in 1.5 s');
    expect(ok.tone).toBe('success');
    expect(explainHistory(entry({ ...base, outcome: 'completed', exitCode: 2, durationMs: 1500 })).tone).toBe('warning');
    expect(explainHistory(entry({ ...base, outcome: 'failed', error: 'spawn failed' })).tone).toBe('danger');
    expect(explainHistory(entry({ ...base, outcome: 'accepted' })).tone).toBe('warning');
  });

  it('a failed admin action keeps its line and is a danger', () => {
    const e = explainHistory(entry({ event: 'admin-action-failed', adminLine: 'Allow on mac-m2 failed at derive' }));
    expect(e.text).toBe('Allow on mac-m2 failed at derive');
    expect(e.tone).toBe('danger');
  });

  it('every kind has a tooltip for its badge, and the explanation carries it', () => {
    for (const kind of HISTORY_KINDS) {
      expect(HISTORY_KIND_TITLES[kind].length).toBeGreaterThan(10);
      expect(explainHistory(entry({ kind, event: 'whatever' })).kindTitle).toBe(HISTORY_KIND_TITLES[kind]);
    }
  });

  it('uses a placeholder for the machine when nobody is named, and the short uuid when only the uuid is known', () => {
    expect(explainHistory(entry({ event: 'request-notice', peer: undefined, peerName: undefined, facts: { state: 'held' } })).text).toBe('A machine told us a request is waiting there for its owner');
    expect(explainHistory(entry({ event: 'request-notice', peerName: undefined, facts: { state: 'held' } })).text).toBe('11111111 told us a request is waiting there for its owner');
    expect(explainHistory(entry({ event: 'request-notice', peerName: undefined, facts: { state: 'held' } }), { nameOf: () => 'nas' }).text).toBe('nas told us a request is waiting there for its owner');
  });

  it('is ASCII and bounded whatever the entry holds', () => {
    const e = explainHistory(entry({ kind: 'refused', event: 'refused', reason: 'not-listed', shell: 'sh', command: 'x'.repeat(5000) }));
    expect(e.text).toMatch(/^[\x20-\x7e]+$/);
    expect(e.title.length).toBeLessThanOrEqual(600);
  });
});

describe('summarizeRequests keeps the facts that explainHistory needs', () => {
  const log = (entries: Array<Record<string, Json>>): string[] => {
    const lines: string[] = [];
    let prev = GENESIS_HASH;
    entries.forEach((e, seq) => {
      const r = appendAudit({ prevHash: prev, seq, entry: e });
      lines.push(r.line);
      prev = r.hash;
    });
    return lines;
  };
  const iso = (n: number) => new Date((T0 + n) * 1000).toISOString();

  it('a notice end, a daemon stop and a notice that could not be delivered carry their fields (whitelisted, printable, scalar)', () => {
    const r = summarizeRequests(
      log([
        { ts: iso(0), event: 'request-notice-end', source: PEER, id: 'r1', outcome: 'allowed' },
        { ts: iso(1), event: 'daemon-stopping', reason: 'command', holds: 1, running: 0 },
        { ts: iso(2), event: 'notice-undelivered', recipient: OTHER, recipientName: 'mac-m2', id: 'r1', kind: 'held', cause: 'unreachable', attempts: 3, secret: 'nope', nested: { a: 1 } },
      ]),
      { now: T0 + 10, isAllowed: () => false, nameOf: () => 'thinkcentre' },
    );
    expect(r.history[0]?.facts).toEqual({ outcome: 'allowed' });
    expect(r.history[1]?.facts).toEqual({ holds: '1', running: '0' });
    expect(r.history[2]?.facts).toEqual({ recipientName: 'mac-m2', cause: 'unreachable', kind: 'held' });
    expect(explainHistory(r.history[0] as HistoryEntry).text).toBe('thinkcentre told us a request ended: it was allowed');
  });

  it('a run and a refusal carry no facts: the JSON of their entries is unchanged', () => {
    const r = summarizeRequests(
      log([
        { ts: iso(0), event: 'accepted', source: PEER, id: 'a', shell: 'sh', command: 'ls' },
        { ts: iso(1), event: 'refused', source: PEER, reason: 'not-listed', shell: 'sh', command: 'pwd' },
      ]),
      { now: T0 + 10, isAllowed: () => false },
    );
    expect(r.history.every((h) => !('facts' in h))).toBe(true);
  });
});

describe('explainHistory: alias refusals', () => {
  it('unknown-alias names the alias and the fix, invalid-alias says the rule', () => {
    const u = explainHistory(entry({ kind: 'refused', event: 'refused', reason: 'unknown-alias', shell: 'sh', command: '<@nope> x', detail: 'alias <@nope>' }));
    expect(u.text).toContain('<@nope>');
    expect(u.text).toContain('machine admin cmd-alias set <machine> <name> "<text>"');
    const i = explainHistory(entry({ kind: 'refused', event: 'refused', reason: 'invalid-alias', shell: 'sh', command: 'echo a<@x>', detail: 'glued' }));
    expect(i.text).toContain('alias');
    expect(i.text).not.toMatch(/^Refused: invalid-alias/);
  });
});
