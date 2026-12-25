// Fixed, valid bodies of the seven signer domains, shared by the signer tests. Deterministic on purpose (golden summaries).

export const NOW = 1_800_000_000; // 2027-01-15T08:00:00Z
export const ADMIN_ID = '0123456789abcdef0123456789abcdef';
export const U1 = '11111111-1111-4111-8111-111111111111';
export const U2 = '22222222-2222-4222-8222-222222222222';
export const U3 = '33333333-3333-4333-8333-333333333333';
export const PUBLIC_KEY = 'A'.repeat(43);
export const DOC_ID = 'A'.repeat(22);
// 16 bytes: the last character of a canonical 22-character base64url value carries only 2 bits.
export const NONCE = 'B'.repeat(21) + 'A';

export function policyBody(): Record<string, unknown> {
  return {
    v: 4,
    target: U1,
    version: 8,
    baseVersion: 7,
    adminKeyId: ADMIN_ID,
    issuedAt: NOW,
    notBefore: NOW,
    notAfter: NOW + 30 * 86_400,
    defaults: [
      { shell: 'bash', command: 'orch status' },
      { shell: 'bash', template: 'orch logs <j:name> --tail=<n:int(1,500)>', limits: { maxCalls: 5, expiresAt: NOW + 30 * 86_400, renewals: 2 } },
      { shell: 'ps', command: 'Get-Date', input: { format: 'text', maxBytes: 65_536, chars: ['letters', 'digits', 'space'] } },
    ],
    peers: { [U2]: [{ shell: 'sh', command: 'uptime', limits: { maxCalls: 3 } }], [U3]: [] },
    deny: [{ shell: 'bash', command: 'rm -rf /', reason: 'never' }],
  };
}

/** A version 5 policy: command aliases <@name> (decision 183), used by an exact entry, a typed entry, an own list and a block. */
export const FLOW_TEXT = '/home/me/.nvm/versions/node/v24/bin/node /home/me/.nvm/versions/node/v24/bin/flow';
export function policyBodyWithAliases(): Record<string, unknown> {
  return {
    v: 5,
    target: U1,
    version: 8,
    baseVersion: 7,
    adminKeyId: ADMIN_ID,
    issuedAt: NOW,
    notBefore: NOW,
    notAfter: NOW + 30 * 86_400,
    defaults: [
      { shell: 'sh', command: 'uptime' },
      { shell: 'sh', command: '<@sbx> list' },
      { shell: 'sh', template: '<@flow> show <id:name>', limits: { maxCalls: 5 } },
    ],
    peers: { [U2]: [{ shell: 'sh', command: '<@sbx> ps' }] },
    deny: [{ shell: 'sh', command: '<@sbx> rm', reason: 'never' }],
    aliases: [
      { name: 'flow', text: FLOW_TEXT },
      { name: 'sbx', text: '/usr/bin/sbx' },
    ],
  };
}

export function registrationBody(): Record<string, unknown> {
  return { v: 1, uuid: U2, name: 'laptop', identityPublicKey: PUBLIC_KEY, serial: 3, validFrom: NOW, validTo: NOW + 365 * 86_400, adminKeyId: ADMIN_ID };
}

export function revocationBody(): Record<string, unknown> {
  return { v: 1, adminKeyId: ADMIN_ID, issuedAt: NOW, entries: [{ uuid: U1, serial: 2 }, { uuid: U3, serial: 1 }] };
}

export function aliasesBody(): Record<string, unknown> {
  return { v: 1, adminKeyId: ADMIN_ID, serial: 4, issuedAt: NOW, entries: [{ alias: 'build', uuid: U2 }, { alias: 'nas', uuid: U3 }] };
}

export function noticeRecipientsBody(): Record<string, unknown> {
  return { v: 1, adminKeyId: ADMIN_ID, serial: 5, issuedAt: NOW, recipients: [U1, U3] };
}

export function requestsListBody(): Record<string, unknown> {
  return { v: 1, id: U1, nonce: NONCE, source: U2, target: U3, limit: 50, issuedAt: NOW, expiresAt: NOW + 30 };
}

export function policyReadBody(): Record<string, unknown> {
  return { v: 1, id: U1, nonce: NONCE, source: U2, target: U3, issuedAt: NOW, expiresAt: NOW + 30 };
}

export function documentBody(kind = 'policy'): Record<string, unknown> {
  return { v: 2, kind, to: U2, id: DOC_ID, issuedAt: NOW, expiresAt: NOW + 86_400, payload: { sealed: 'c2VhbGVk' } };
}

export const OP_ID = 'O'.repeat(22);

/** A restriction op (policy-op/v1): remove from the defaults, remove an alias-form entry from an own list, block one command. */
export function policyOpBody(): Record<string, unknown> {
  return {
    v: 1,
    level: 1,
    id: OP_ID,
    target: U3,
    adminKeyId: ADMIN_ID,
    signer: U2,
    issuedAt: NOW,
    notBefore: NOW,
    notAfter: NOW + 3 * 86_400,
    items: [
      { list: 'defaults', shell: 'sh', text: 'uptime', action: 'remove', expanded: 'uptime', scope: 'all' },
      { list: `peers.${U1}`, shell: 'bash', text: '<@flow> show', action: 'remove', expanded: '/usr/bin/flow show' },
      { list: 'deny', shell: 'bash', text: 'rm -rf /', action: 'put', expanded: 'rm -rf /' },
    ],
  };
}

/** A version 6 policy that folded two restriction ops (`reads`). */
export function policyReadsBody(): Record<string, unknown> {
  return { ...policyBody(), v: 6, reads: { ids: ['A'.repeat(22), 'B'.repeat(22)], digest: 'ab'.repeat(32) } };
}

/** A version 6 policy that answers a reset of a damaged restriction store (`resets`). */
export function policyResetsBody(): Record<string, unknown> {
  return { ...policyBody(), v: 6, resets: 'R'.repeat(22) };
}

/** A version 7 policy that sets the cap of a list (`maxEntriesPerList`, MACH-257). */
export function policyCapBody(): Record<string, unknown> {
  return { ...policyBody(), v: 7, maxEntriesPerList: 500 };
}
