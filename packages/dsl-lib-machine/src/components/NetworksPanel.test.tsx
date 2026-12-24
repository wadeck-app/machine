import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { APP_CORE_SHELL_GLOBAL } from '../lib/shellApi.js';
import type { NetworksData } from '../lib/networksFlow.js';
import { NetworksPanel } from './NetworksPanel.js';

// The Networks page (MACH-197): the active network, every network with its pins, the Switch (effect before, result after), and the CLI commands.

const LAPTOP = { uuid: 'u-laptop', name: 'laptop' };
const NAS = { uuid: 'u-nas', name: 'nas' };
const COMMANDS = { copy: 'machine network copy <from> <to>', pin: 'machine peer connect <machine> --network <name> --address <host:port>' };

const two = (): NetworksData => ({
  active: 'vissigen',
  networks: [
    { name: 'default', file: 'connections.json', active: false, exists: false, peers: [] },
    { name: 'home', file: 'connections-home.json', active: false, exists: true, peers: [{ ...LAPTOP, addresses: ['192.0.2.20:7000'] }] },
    { name: 'vissigen', file: 'connections-vissigen.json', active: true, exists: true, peers: [{ ...LAPTOP, addresses: ['198.51.100.5:7000'] }, { ...NAS, addresses: ['198.51.100.9:7000'] }] },
  ],
  reachability: { known: true, peers: [{ ...LAPTOP, state: 'direct', text: 'direct (9 ms)', checkedAt: 1000 }] },
  commands: COMMANDS,
  now: 1000,
});

interface Shell {
  asked: string[];
  bodies: unknown[];
}

/** The shell answers GET /networks with `read()` (called at each read) and POST /networks/switch with `onSwitch`. */
function shell(read: () => unknown, onSwitch: (body: unknown) => unknown = () => ({ ok: true, active: 'home', was: 'vissigen', changed: true, switchedAt: 1000 })): Shell {
  const s: Shell = { asked: [], bodies: [] };
  Reflect.set(globalThis, APP_CORE_SHELL_GLOBAL, {
    elevate: async () => {},
    fetcher: async (url: string, _p: unknown, body: unknown) => {
      s.asked.push(url);
      if (url.startsWith('POST')) {
        s.bodies.push(body);
        return onSwitch(body);
      }
      return read();
    },
  });
  return s;
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, APP_CORE_SHELL_GLOBAL);
});

describe('NetworksPanel', () => {
  it('shows the active network, every network with its pinned peers and addresses, and the two CLI commands', async () => {
    shell(() => two());
    render(<NetworksPanel />);
    const active = await screen.findByLabelText('Network vissigen');
    expect(within(active).getByText('laptop: 198.51.100.5:7000')).toBeTruthy();
    expect(within(active).getByText('nas: 198.51.100.9:7000')).toBeTruthy();
    expect(within(screen.getByLabelText('Network home')).getByText('laptop: 192.0.2.20:7000')).toBeTruthy();
    expect(screen.getByText('machine network copy <from> <to>')).toBeTruthy();
    expect(screen.getByText('machine peer connect <machine> --network <name> --address <host:port>')).toBeTruthy();
  });

  it('offers Switch on every network but the active one, with its effect said before the click', async () => {
    shell(() => two());
    render(<NetworksPanel />);
    await screen.findByLabelText('Network vissigen');
    expect(screen.queryByRole('button', { name: 'Switch to the network vissigen' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Switch to the network home' })).toBeTruthy();
    const home = screen.getByLabelText('Network home');
    expect(within(home).getByText(/nas is pinned only in "vissigen" \(198\.51\.100\.9:7000\): it is reached with the address the relay gives/)).toBeTruthy();
  });

  it('a network with no pinned peer says so with the exact command, and its Switch says every machine uses the relay address', async () => {
    const d = two();
    d.networks[0] = { name: 'default', file: 'connections.json', active: false, exists: true, peers: [] };
    shell(() => d);
    render(<NetworksPanel />);
    const card = await screen.findByLabelText('Network default');
    expect(within(card).getByText('No peer is pinned in "default": its machines are reached with the address the relay gives.')).toBeTruthy();
    expect(within(card).getByText('machine peer connect <machine> --network default --address <host:port>')).toBeTruthy();
    expect(within(card).getByText(/"default" pins no address: from now on every machine is reached with the address the relay gives/)).toBeTruthy();
  });

  it('Switch posts the network and the one the page showed, then states the active network and the reachability, Checking until the daemon measured again', async () => {
    const user = userEvent.setup();
    let after = false;
    const s = shell(
      () => (after ? { ...two(), active: 'home', networks: two().networks.map((n) => ({ ...n, active: n.name === 'home' })), reachability: { known: true, peers: [{ ...LAPTOP, state: 'direct', text: 'direct (2 ms)', checkedAt: 990 }, { ...NAS, state: 'not-direct', text: 'old', checkedAt: 990 }] } } : two()),
      () => {
        after = true;
        return { ok: true, active: 'home', was: 'vissigen', changed: true, switchedAt: 1000 };
      },
    );
    render(<NetworksPanel />);
    await user.click(await screen.findByRole('button', { name: 'Switch to the network home' }));
    expect(s.bodies).toEqual([{ network: 'home', from: 'vissigen' }]);
    const result = await screen.findByLabelText('Result of the switch');
    expect(within(result).getByText('Active network: home (was vissigen).')).toBeTruthy();
    // checked before the switch (990 < 1000): the daemon has not measured with the new addresses yet.
    await waitFor(() => expect(within(result).getAllByText('Checking')).toHaveLength(1));
    expect(within(result).getByText(/via 192\.0\.2\.20:7000: waiting for the daemon to check again/)).toBeTruthy();
    // nas is pinned only in vissigen: with home active it is elsewhere, not waiting for a check.
    expect(within(result).getByText(/via no address pinned in "home": not on this network \(pinned in: vissigen\)/)).toBeTruthy();
    // the old active network now offers Switch, the new one does not.
    expect(screen.queryByRole('button', { name: 'Switch to the network home' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Switch to the network vissigen' })).toBeTruthy();
  });

  it('a refused Switch shows the message of the module (cause and fix) and reads the page again', async () => {
    const user = userEvent.setup();
    const s = shell(
      () => two(),
      () => {
        throw new Error('the active network is now "default", not "vissigen" (changed by another window): reload the page and choose again');
      },
    );
    render(<NetworksPanel />);
    await user.click(await screen.findByRole('button', { name: 'Switch to the network home' }));
    expect(await screen.findByText(/the active network is now "default", not "vissigen"/)).toBeTruthy();
    await waitFor(() => expect(s.asked.filter((u) => u.startsWith('GET')).length).toBeGreaterThanOrEqual(2));
  });

  it('a network whose file cannot be read shows its cause and fix and has no Switch', async () => {
    const d = two();
    d.networks[1] = { ...d.networks[1]!, problem: 'connections-home.json cannot be used (not valid JSON): edit it or delete it' };
    shell(() => d);
    render(<NetworksPanel />);
    const card = await screen.findByLabelText('Network home');
    expect(within(card).getAllByText(/connections-home\.json cannot be used \(not valid JSON\)/).length).toBeGreaterThan(0);
    expect(within(card).queryByRole('button')).toBeNull();
  });

  it('a machine pinned only in another network is told as not on this network, with the fix, in the active network', async () => {
    const d = two();
    d.reachability = { known: true, peers: [{ ...LAPTOP, state: 'direct', text: 'direct', checkedAt: 1000 }, { uuid: 'u-mid', name: 'midgard2', state: 'not-direct', text: 'not direct', checkedAt: 1000 }] };
    d.networks[1] = { ...d.networks[1]!, peers: [{ uuid: 'u-mid', name: 'midgard2', addresses: ['192.0.2.30:7000'] }] };
    shell(() => d);
    render(<NetworksPanel />);
    const card = await screen.findByLabelText('Network vissigen');
    const away = within(card).getByLabelText('midgard2 is not on this network');
    expect(within(away).getByText('midgard2: not on this network (pinned in: home)')).toBeTruthy();
    expect(within(away).getByText('Switch to "home", or pin it here with:')).toBeTruthy();
    expect(within(away).getByText('machine peer connect midgard2 --network vissigen --address <host:port>')).toBeTruthy();
  });

  it('with only "default", says there is nothing to switch to and shows no Switch', async () => {
    const d = two();
    d.networks = [{ name: 'default', file: 'connections.json', active: true, exists: true, peers: [{ ...LAPTOP, addresses: ['192.0.2.20:7000'] }] }];
    d.active = 'default';
    shell(() => d);
    render(<NetworksPanel />);
    expect(await screen.findByText(/Only the network "default" exists: there is nothing to switch to/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Switch to/ })).toBeNull();
  });

  it('a failed load goes through the notice of the page (what it is and Retry), not a text of its own', async () => {
    Reflect.set(globalThis, APP_CORE_SHELL_GLOBAL, {
      elevate: async () => {},
      fetcher: async () => {
        throw Object.assign(new Error('/x/active-network.json cannot be used (not valid JSON): choose one with `machine network use <name>`'), { status: 500 });
      },
    });
    render(<NetworksPanel />);
    expect(await screen.findByText(/Internal error: the networks could not be loaded/)).toBeTruthy();
  });
});
