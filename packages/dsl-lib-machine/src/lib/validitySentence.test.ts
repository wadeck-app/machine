import { describe, expect, it } from 'vitest';
import { validitySentence } from './approveFlow.js';

// The ONE sentence the approval form says about who trusts the new machine. An approval has no expiry: it lasts until the admin revokes the machine. It lives in
// approveFlow.ts so the components never word it themselves.

describe('validitySentence', () => {
  it('names who trusts it (this machine and the machines told) and says it lasts until revoked', () => {
    expect(validitySentence('laptop', ['server', 'phone'])).toBe('Enrolls laptop until you revoke it: this machine and server, phone will trust it.');
  });

  it('nobody else to tell (the first machine of the network)', () => {
    expect(validitySentence('desktop', [])).toBe('Enrolls desktop until you revoke it: this machine will trust it.');
  });

  it('says nothing about a number of days or about trusting it again', () => {
    expect(validitySentence('laptop', ['server'])).not.toMatch(/days|approve it again|After that/);
  });
});
