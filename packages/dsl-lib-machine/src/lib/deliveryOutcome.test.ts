import { describe, expect, it } from 'vitest';
import type { DeliveryMachine } from './approvalResult.js';
import { canRetryFromPage, describeOutcome } from './deliveryOutcome.js';

// The model of the result dialog (admin-ui.md, "Result and progress UX"): ONE sentence, a tone that is plain unless something needs attention, and a list of ONLY the
// machines that need attention. A machine whose direct delivery did not connect but whose documents wait in the relay inbox is NOT attention.

const machine = (over: Partial<DeliveryMachine> = {}): DeliveryMachine => ({ uuid: 'u-mac', name: 'thinkcentre', state: 'delivered', code: 'direct', reason: 'took it directly', next: 'nothing to do', ...over });
const inbox = (over: Partial<DeliveryMachine> = {}): DeliveryMachine => machine({ uuid: 'u-nas', name: 'nas', state: 'inbox', code: 'unreachable', reason: 'no direct connection', next: 'nothing to do', ...over });
const failed = (over: Partial<DeliveryMachine> = {}): DeliveryMachine => machine({ uuid: 'u-lap', name: 'laptop', state: 'failed', code: 'not-stored', reason: 'the relay did not store it', next: 'nothing to do', ...over });
const refused = (over: Partial<DeliveryMachine> = {}): DeliveryMachine => inbox({ uuid: 'u-ref', name: 'desktop', code: 'refused', reason: 'it refused the document', ...over });

const RETRY = 'machine admin distribute u-1';
const base = { retry: true, retryCommand: RETRY };

describe('describeOutcome: nothing needs attention', () => {
  it('nobody to tell: a plain sentence, no list', () => {
    const out = describeOutcome({ ...base, status: 'none', machines: [] });
    expect(out).toMatchObject({ sentence: 'No other machine to tell.', tone: 'plain', attention: [], waitingNames: [], showDetails: false });
  });

  it('every machine took the documents: one plain sentence, no per-machine line', () => {
    const out = describeOutcome({ ...base, status: 'delivered', machines: [machine(), machine({ uuid: 'u-2', name: 'nas' })] });
    expect(out).toMatchObject({ sentence: 'All 2 machines took the documents.', tone: 'plain', attention: [], deliveredCount: 2, showDetails: false });
  });

  it('one machine: it is named', () => {
    expect(describeOutcome({ ...base, status: 'delivered', machines: [machine()] }).sentence).toBe('thinkcentre took the documents.');
  });

  it('the sentence of what was done comes first', () => {
    expect(describeOutcome({ ...base, status: 'delivered', said: '"a" is now "b".', machines: [machine()] }).sentence).toBe('"a" is now "b". thinkcentre took the documents.');
  });

  it('a machine that could not be reached directly but whose documents wait in the relay inbox is NOT attention: named in the sentence, never "offline"', () => {
    for (const code of ['unreachable', 'no-answer', 'unknown-peer', 'inbox']) {
      const out = describeOutcome({ ...base, status: 'delivered', machines: [machine(), inbox({ code })] });
      expect(out.tone).toBe('plain');
      expect(out.attention).toEqual([]);
      expect(out.waitingNames).toEqual(['nas']);
      expect(out.sentence).toContain('nas');
      expect(out.sentence).toMatch(/relay inbox/);
      expect(out.sentence).toMatch(/no direct connection when sent/);
      expect(out.sentence).toMatch(/next check/);
      expect(out.sentence).not.toMatch(/offline|when it is back|when they are back/i);
      expect(out.showDetails).toBe(false);
    }
  });

  it('only waiting machines: they are all named, still plain', () => {
    const out = describeOutcome({ ...base, status: 'delivered', machines: [inbox(), inbox({ uuid: 'u-3', name: 'pi' })] });
    expect(out).toMatchObject({ tone: 'plain', attention: [], waitingNames: ['nas', 'pi'], deliveredCount: 0 });
    expect(out.sentence).toContain('nas, pi');
  });
});

describe('describeOutcome: a machine needs attention', () => {
  it('a refusal is worded "refused the documents" with its cause, never "waiting"', () => {
    const out = describeOutcome({ ...base, status: 'delivered', machines: [machine(), refused({ cause: 'the registration of this machine expired' })] });
    expect(out.tone).toBe('warning');
    expect(out.sentence).toMatch(/desktop refused the documents/);
    expect(out.sentence).not.toMatch(/wait|offline/i);
    expect(out.waitingNames).toEqual([]);
    expect(out.attention).toHaveLength(1);
    expect(out.attention[0]).toMatchObject({ machine: 'desktop' });
    expect(out.attention[0]?.what).toMatch(/refused the documents/);
    expect(out.attention[0]?.what).toContain('the registration of this machine expired');
    expect(out.showDetails).toBe(true);
  });

  it('a refusal without the cause (the daemon does not give it yet) sends to "Details"', () => {
    const out = describeOutcome({ ...base, status: 'delivered', machines: [machine(), refused()] });
    expect(out.attention[0]?.what).toMatch(/refused the documents/);
    expect(out.attention[0]?.what).toContain('Details');
  });

  it.each(['peer-too-old', 'unexpected-answer'])('%s needs attention, not "waiting"', (code) => {
    const out = describeOutcome({ ...base, status: 'delivered', machines: [machine(), refused({ code })] });
    expect(out.tone).toBe('warning');
    expect(out.attention).toHaveLength(1);
    expect(out.waitingNames).toEqual([]);
  });

  it('a document that was not stored needs attention', () => {
    const out = describeOutcome({ ...base, status: 'partial', machines: [machine(), failed()] });
    expect(out.tone).toBe('warning');
    expect(out.attention).toHaveLength(1);
    expect(out.attention[0]).toMatchObject({ machine: 'laptop' });
    expect(out.attention[0]?.what).toContain('the relay did not store it');
  });

  it('the fix names the page action when a retry exists', () => {
    const out = describeOutcome({ ...base, status: 'partial', machines: [machine(), failed()] });
    expect(out.attention[0]?.fix).toMatch(/Retry delivery/);
    expect(out.attention[0]?.command).toBeUndefined();
  });

  it('without a page retry the fix is the terminal command, in backticks, once, and the command is exposed', () => {
    const out = describeOutcome({ ...base, retry: false, status: 'partial', machines: [machine(), failed()] });
    expect(out.attention[0]?.fix).toContain(`\`${RETRY}\``);
    expect(out.attention[0]?.fix).not.toMatch(/Retry delivery/);
    expect(out.attention[0]?.command).toBe(RETRY);
  });

  it('a note that explains an odd command comes with the command', () => {
    const out = describeOutcome({ ...base, retry: false, retryCommand: 'machine admin rename a a', commandNote: 'Giving the same name twice sends the documents again.', status: 'partial', machines: [machine(), failed()] });
    expect(out.attention[0]?.fix).toContain('Giving the same name twice sends the documents again.');
  });

  it('nothing delivered anywhere is the danger tone', () => {
    const out = describeOutcome({ ...base, status: 'partial', machines: [failed(), failed({ uuid: 'u-4', name: 'nas' })] });
    expect(out.tone).toBe('danger');
    expect(out.attention).toHaveLength(2);
    expect(out.sentence).toMatch(/No machine took the documents/);
  });

  it('only refusals: nothing was delivered, danger', () => {
    expect(describeOutcome({ ...base, status: 'delivered', machines: [refused()] }).tone).toBe('danger');
  });

  it('a refusal and a machine waiting: the waiting one is named, the refusing one is listed', () => {
    const out = describeOutcome({ ...base, status: 'delivered', machines: [machine(), inbox(), refused()] });
    expect(out.tone).toBe('warning');
    expect(out.waitingNames).toEqual(['nas']);
    expect(out.attention.map((a) => a.machine)).toEqual(['desktop']);
    expect(out.sentence).toContain('nas');
  });

  it('the daemon could not be asked: the danger tone and ONE line that says so', () => {
    const out = describeOutcome({ ...base, status: 'failed', machines: [] });
    expect(out.tone).toBe('danger');
    expect(out.sentence).toMatch(/NOT told/);
    expect(out.attention).toHaveLength(1);
    expect(out.attention[0]?.fix).toMatch(/Retry delivery/);
    expect(out.showDetails).toBe(true);
  });

  it('a partial delivery without any machine says so', () => {
    const out = describeOutcome({ ...base, status: 'partial', machines: [] });
    expect(out.tone).toBe('danger');
    expect(out.attention).toHaveLength(1);
  });

  it('a revoked machine that stays in the relay is an attention line, even when every peer took its document', () => {
    const out = describeOutcome({ ...base, status: 'partial', machines: [machine()], notRemoved: 'mac-m2' });
    expect(out.tone).toBe('warning');
    expect(out.sentence).toContain('"mac-m2" was not removed from the relay');
    expect(out.attention.map((a) => a.machine)).toEqual(['mac-m2']);
  });

  it('a revoked machine that stays in the relay while nobody else is told: a warning, not a danger', () => {
    const out = describeOutcome({ ...base, status: 'partial', machines: [], notRemoved: 'mac-m2' });
    expect(out.tone).toBe('warning');
    expect(out.sentence).toBe('"mac-m2" was not removed from the relay.');
  });
});

describe('canRetryFromPage: the daemon keeps what a machine did not take, so the page offers "Retry delivery" for it', () => {
  const said = { said: '', retryCommand: RETRY };
  it('a delivery with a document not stored', () => {
    expect(canRetryFromPage({ ...said, status: 'partial', machines: [failed()] })).toBe(true);
    expect(canRetryFromPage({ ...said, status: 'failed', machines: [] })).toBe(true);
  });
  it('a delivery whose status is delivered but where a machine REFUSED (or is too old, or answered something unexpected)', () => {
    for (const code of ['refused', 'peer-too-old', 'unexpected-answer'] as const) {
      expect(canRetryFromPage({ ...said, status: 'delivered', machines: [machine(), refused({ code })] })).toBe(true);
    }
  });
  it('not for a machine that is only offline or waiting, nor when everything was taken, nor when nobody is to be told', () => {
    expect(canRetryFromPage({ ...said, status: 'delivered', machines: [machine(), inbox()] })).toBe(false);
    expect(canRetryFromPage({ ...said, status: 'delivered', machines: [machine()] })).toBe(false);
    expect(canRetryFromPage({ ...said, status: 'none', machines: [] })).toBe(false);
  });
});

describe('describeOutcome: an OFFLINE machine (signed and recorded here, not delivered yet, no relay keeps it)', () => {
  const offline = (over: Partial<DeliveryMachine> = {}): DeliveryMachine =>
    machine({ uuid: 'u-off', name: 'laptop', state: 'offline', code: 'unreachable', reason: 'signed and recorded here, not delivered yet', next: 'laptop cannot be reached', ...over });

  it('is attention, named with what is missing and the exact fix (Retry delivery when the page can), a warning rather than a danger', () => {
    const out = describeOutcome({ ...base, status: 'delivered', machines: [machine(), offline()] });
    expect(out.tone).toBe('warning');
    expect(out.sentence).toBe('1 machine took the documents; laptop is offline: signed and recorded here, not delivered yet.');
    expect(out.attention).toEqual([{ machine: 'laptop', what: 'is offline: signed and recorded here, not delivered yet', fix: 'Use "Retry delivery" while it is online.', state: 'offline' }]);
    expect(out.waitingNames).toEqual([]);
    expect(out.showDetails).toBe(true);
  });

  it('when every machine is offline it is still a warning (the decision stands), never "No machine took the documents" in danger', () => {
    const out = describeOutcome({ ...base, status: 'delivered', machines: [offline(), offline({ uuid: 'u-off2', name: 'nas' })] });
    expect(out.tone).toBe('warning');
    expect(out.sentence).toBe('laptop, nas are offline: signed and recorded here, not delivered yet.');
  });

  it('without a page retry the fix is the terminal command', () => {
    const out = describeOutcome({ status: 'delivered', machines: [offline()], retry: false, retryCommand: RETRY });
    expect(out.attention[0]).toEqual({ machine: 'laptop', what: 'is offline: signed and recorded here, not delivered yet', fix: `Run \`${RETRY}\` in a terminal while it is online.`, state: 'offline', command: RETRY });
  });

  it('a real failure next to an offline machine is a danger when nothing was taken', () => {
    const out = describeOutcome({ ...base, status: 'partial', machines: [offline(), failed()] });
    expect(out.tone).toBe('danger');
    expect(out.attention.map((a) => a.machine)).toEqual(['laptop', 'laptop']);
  });
});

describe('canRetryFromPage: offline', () => {
  it('is offered for an offline machine (the daemon keeps its documents for the retry)', () => {
    expect(canRetryFromPage({ status: 'delivered', machines: [machine(), machine({ uuid: 'u-off', name: 'laptop', state: 'offline', code: 'unreachable' })] })).toBe(true);
  });
});

describe('describeOutcome: a machine that is STILL offline after a retry (#279)', () => {
  const still = (): DeliveryMachine =>
    machine({ uuid: 'u-off', name: 'laptop', state: 'offline', code: 'unreachable', reason: 'still offline: signed and recorded here, not delivered yet', next: 'laptop cannot be reached' });

  it('says the still-offline wording of the daemon (its reason), not the first-time wording, and keeps Retry delivery as the fix', () => {
    const out = describeOutcome({ ...base, status: 'delivered', machines: [still()] });
    expect(out.tone).toBe('warning');
    expect(out.sentence).toBe('laptop is still offline: signed and recorded here, not delivered yet.');
    expect(out.attention).toEqual([{ machine: 'laptop', what: 'is still offline: signed and recorded here, not delivered yet', fix: 'Use "Retry delivery" while it is online.', state: 'offline' }]);
  });
});
