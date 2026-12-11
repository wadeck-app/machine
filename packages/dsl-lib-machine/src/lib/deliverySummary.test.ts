import { describe, expect, it } from 'vitest';
import type { AllowResult } from './allowFlow.js';
import { deliverySummary, offlineDetails, offlineLine } from './deliverySummary.js';
import { isTechnical } from './loadFailure.js';

// The delivery of a policy after Allow, in ONE short line per fact (the cause in a smaller line, the long wording only for a details disclosure).

const target = { uuid: 'u', name: 'thinkcentre' };
const SKEW_CAUSE = "thinkcentre refused the document (not-yet-valid): thinkcentre's clock is 3 min behind this machine (its time 10:00:00, this machine 10:03:00): fix its time sync (Linux: `timedatectl status`, Windows: `w32tm /query /status`)";
const inbox = (fallback: AllowResult['fallback'], text: string): AllowResult => ({ ok: true, target, version: 1, delivery: 'inbox', ...(fallback !== undefined ? { fallback } : {}), deliveryText: { tone: 'warning', text } });

describe('deliverySummary: offline (signed and recorded here, not delivered yet)', () => {
  it('a warning line naming the machine, the cause on its own line, the long sentence (with the exact fix) for Details', () => {
    const text = 'Signed and recorded here (version 1), not delivered yet: thinkcentre cannot be reached (connect timed out). It gets the policy when you run `machine admin distribute --policy f` while it is online';
    const s = deliverySummary({ ok: true, target, version: 1, delivery: 'offline', fallback: { code: 'unreachable', cause: 'connect timed out' }, deliveryText: { tone: 'warning', text } });
    expect(s).toEqual({ tone: 'warning', text: 'Not delivered yet (thinkcentre is offline)', cause: 'connect timed out', explanation: text });
  });

  it('without a structured cause: no second line, the explanation still holds the sentence', () => {
    const s = deliverySummary({ ok: true, target, version: 1, delivery: 'offline' });
    expect(s.text).toBe('Not delivered yet (thinkcentre is offline)');
    expect(s.cause).toBeUndefined();
    expect(s.explanation).toContain('machine admin distribute --policy');
  });
});

describe('deliverySummary', () => {
  it('a refusal for the clock names the skew in the short line, and the cause is not repeated in a second line', () => {
    const s = deliverySummary(inbox({ code: 'refused', cause: SKEW_CAUSE }, `thinkcentre did not take the document directly: stored in the relay inbox, it installs it when it comes back (next poll within 60 s, or 5 s while it holds a request). Cause: ${SKEW_CAUSE}`));
    expect(s.tone).toBe('warning');
    expect(s.text).toBe('Stored on the relay (direct delivery refused: clock 3 min behind)');
    expect(s.cause).toBeUndefined();
    // The long wording (with the fix) stays available for the disclosure.
    expect(s.explanation).toContain('fix its time sync');
  });

  it('a clock ahead is said ahead, with the unit of the measure', () => {
    const cause = "thinkcentre's clock is 3 h 2 min ahead of this machine (its time 13:00:00, this machine 09:58:00): fix its time sync (x)";
    expect(deliverySummary(inbox({ code: 'refused', cause }, `x. Cause: ${cause}`)).text).toBe('Stored on the relay (direct delivery refused: clock 3 h 2 min ahead)');
  });

  it('a cause that is not a skew goes to the secondary line, and the explanation does not repeat it', () => {
    const s = deliverySummary(inbox({ code: 'unreachable', cause: 'connect timed out' }, 'thinkcentre is not reachable directly: stored in the relay inbox, it installs it when it comes back (next poll within 60 s, or 5 s while it holds a request). Cause: connect timed out'));
    expect(s.text).toBe('Stored on the relay (not reachable directly)');
    expect(s.cause).toBe('connect timed out');
    expect(s.explanation).not.toContain('connect timed out');
    expect(s.explanation).toContain('next poll within 60 s');
  });

  it('an older daemon sends no structured fallback: the cause is read from its sentence, never lost', () => {
    const s = deliverySummary(inbox(undefined, 'thinkcentre is not reachable directly: stored in the relay inbox. Cause: connect timed out'));
    expect(s.text).toBe('Stored on the relay (direct delivery failed)');
    expect(s.cause).toBe('connect timed out');
  });

  it('stored in the relay without a direct attempt: no reason in brackets, no cause', () => {
    const s = deliverySummary({ ok: true, target, version: 1, delivery: 'inbox' });
    expect(s).toMatchObject({ tone: 'warning', text: 'Stored on the relay' });
    expect(s.cause).toBeUndefined();
    expect(s.explanation).toMatch(/next poll.*60 s.*5 s while it holds a request/);
  });

  it('a direct delivery and a local installation keep the short sentence of the daemon, with the success tone', () => {
    expect(deliverySummary({ ok: true, target, version: 1, delivery: 'direct', deliveryText: { tone: 'success', text: 'Delivered directly to thinkcentre (installed, 0.4 s)' } })).toEqual({ tone: 'success', text: 'Delivered directly to thinkcentre (installed, 0.4 s)' });
    expect(deliverySummary({ ok: true, target, version: 1, delivery: 'installed' })).toEqual({ tone: 'success', text: 'Installed on thinkcentre' });
  });

  it.each([
    ['peer-too-old', 'Stored on the relay (peer too old for direct delivery)'],
    ['no-answer', 'Stored on the relay (not reachable directly)'],
    ['unexpected-answer', 'Stored on the relay (direct delivery failed)'],
  ])('the code %s is worded short', (code, text) => {
    expect(deliverySummary(inbox({ code, cause: 'some cause' }, 'x. Cause: some cause')).text).toBe(text);
  });
});

// The row of the Requests page (variant B, #334): ONE plain line, the technical detail only in the Details fold.
describe('offlineLine and offlineDetails (the row of an offline Allow)', () => {
  const text = 'Signed and recorded here (version 3), not delivered yet: thinkcentre cannot be reached (connect timed out). It gets the policy when you run `machine admin distribute --policy f` while it is online';
  const offline: AllowResult = { ok: true, target, version: 3, delivery: 'offline', fallback: { code: 'unreachable', cause: 'connect ETIMEDOUT 10.0.0.5:7000' }, deliveryText: { tone: 'warning', text } };

  it('the line names the machine and says signed, not delivered: no address, port, flag or command', () => {
    expect(offlineLine(offline)).toBe('thinkcentre is offline: signed, not delivered');
    expect(isTechnical(offlineLine(offline))).toBe(false);
    expect(offlineLine(offline, true)).toBe('thinkcentre is still offline: signed, not delivered');
  });

  it('the details keep the cause (ETIMEDOUT, address), the explanation with the exact fix, the policy version and `machine allowed <name>`', () => {
    const lines = offlineDetails(offline);
    expect(lines).toContain('Cause: connect ETIMEDOUT 10.0.0.5:7000');
    expect(lines).toContain(text);
    expect(lines).toContain('Policy version 3. `machine allowed thinkcentre` lists it.');
  });

  it('without a structured cause there is no Cause line', () => {
    expect(offlineDetails({ ...offline, fallback: undefined }).some((l) => l.startsWith('Cause:'))).toBe(false);
  });
});
