import { MACHINE_ADMIN_CHIP } from './adminAccess.js';

// The screen of the console login (adminDeviceLogin.ts): the code and the page on their own aligned lines, one instruction line.

export interface DeviceLoginScreenInput {
  relayUrl: string;
  /** The name of the request in the relay console. */
  label: string;
  userCode: string;
  verificationUrl: string;
  minutes: number;
  access: 'machine-admin' | 'full';
  /** `machine setup`: the same token is also the relay token of this machine. */
  asMachineToken: boolean;
}

export function deviceLoginScreen(o: DeviceLoginScreenInput): string {
  const heading =
    o.access === 'full'
      ? `Admin login on ${o.relayUrl} (FULL ACCESS: can also manage tokens).`
      : o.asMachineToken
        ? `Relay login on ${o.relayUrl} (${MACHINE_ADMIN_CHIP}): one confirmation gives this machine its relay token and the admin rights to approve machines.`
        : `Admin login on ${o.relayUrl} (${MACHINE_ADMIN_CHIP}).`;
  const instruction = o.access === 'full' ? `Type it in the relay console, check the request is named "${o.label}", then approve.` : 'Compare it in the relay console, then approve.';
  return [
    heading,
    '',
    `  Code   ${o.userCode}`,
    `  Page   ${o.verificationUrl}`,
    '',
    instruction,
    `Waiting for the approval (up to ${o.minutes} min, Ctrl-C stops it and nothing is stored).`,
    '',
  ].join('\n');
}
