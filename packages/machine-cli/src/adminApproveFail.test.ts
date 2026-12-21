import { describe, expect, it } from 'vitest';
import { distributionFailedText } from './adminApprove.js';

// The approval stands when the other machines could not be told: the short form is `[fail] cause` then ONE `Fix:` line (exit codes are unchanged: the caller keeps failed = true).

describe('distributionFailedText', () => {
  it('a renewal: [fail] with the cause, then one Fix line with the retry', () => {
    expect(distributionFailedText({ about: 'the renewal of "desktop"', cause: 'the relay refused the token (401)', retry: 'machine join --resume, then `machine admin approve <id>` again', renewal: true })).toBe(
      '[fail] the other peers could not be informed about the renewal of "desktop": the relay refused the token (401)\n' +
        'Fix: the approval stands (nothing was undone): run `machine join --resume, then `machine admin approve <id>` again` to send it again (safe to run again)\n',
    );
  });

  it('an approval: [fail] with the cause, then one Fix line with the retry', () => {
    expect(distributionFailedText({ about: '"laptop"', cause: 'connect ECONNREFUSED', retry: 'machine admin distribute 1b4e28ba' })).toBe(
      '[fail] the other peers could not be informed about "laptop": connect ECONNREFUSED\n' +
        'Fix: the approval stands (nothing was undone): run `machine admin distribute 1b4e28ba` to send what is missing (safe to run again)\n',
    );
  });
});
