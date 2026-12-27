import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Badge, ButtonAction, Card, CodeBlock, HorizontalStack, Notice, RefreshButton, Text, usePollTick, VerticalStack, type BadgeVariant } from '@wadeck-app/dsl-ui';
import { shellAllowApi } from '../lib/allowFlow.js';
import type { SourceError } from '../lib/loadFailure.js';
import { effectLines, emptyNetworkLines, notOnNetwork, resultSummary, type NetworkData, type NetworksData, type ResultRow, type SwitchData } from '../lib/networksFlow.js';
import { SourceFailureNotice } from './SourceFailureNotice.js';
import { getErrorMessage } from '@wadeck-app/machine-core/src/errors.js';

// The page is read again this often, and every 3 s for at most a minute after a Switch while a machine has not been checked with the new addresses
// (the daemon probes every 30 s while a page asks, so the first answers can still be the old ones).
const REFRESH_MS = 15_000;
const AFTER_SWITCH_MS = 3_000;
const AFTER_SWITCH_MAX_MS = 60_000;

// No props: the interface exists so that the registry generator does not take the component for a container of children.
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface NetworksPanelProps {}

const errorOf = (e: unknown): SourceError => {
  const status = typeof e === 'object' && e !== null ? (e as { status?: unknown }).status : undefined;
  const message = getErrorMessage(e);
  return typeof status === 'number' ? { message, status } : { message };
};

const STATE_VARIANT: Record<string, BadgeVariant> = { direct: 'success', 'not-direct': 'warning', pending: 'default' };

function PeerLine({ name, addresses }: { name: string; addresses: string[] }) {
  return <Text size="sm" text={`${name}: ${addresses.join(', ')}`} />;
}

function NetworkCard({ data, network, switching, onSwitch }: { data: NetworksData; network: NetworkData; switching: string | undefined; onSwitch: (name: string) => void }) {
  const canSwitch = !network.active && network.problem === undefined;
  return (
    <Card padding="sm" border>
      <VerticalStack gap="gap-2" ariaLabel={`Network ${network.name}`}>
        <HorizontalStack wrap align="items-center" gap="gap-2">
          <Text weight="semibold" text={network.name} />
          {network.active ? <Badge variant="success" label="Active" /> : null}
          <Text size="xs" tone="muted" text={network.exists ? network.file : `${network.file} (no file yet)`} />
        </HorizontalStack>
        {network.problem !== undefined ? <Notice variant={network.active ? 'danger' : 'warning'} label={network.problem} /> : null}
        {network.problem === undefined && network.peers.length > 0 ? (
          <VerticalStack gap="gap-1">
            {network.peers.map((p) => (
              <PeerLine key={p.uuid} name={p.name} addresses={p.addresses} />
            ))}
          </VerticalStack>
        ) : null}
        {network.problem === undefined && network.peers.length === 0 ? (
          <VerticalStack gap="gap-1">
            {emptyNetworkLines(network, data.commands).map((line) => (line.includes('`') ? <CodeBlock key={line} text={line.slice(line.indexOf('`') + 1, line.lastIndexOf('`'))} wrap copyPlacement="end" copyLabel={`Copy the command that pins a peer in ${network.name}`} /> : <Text key={line} size="sm" tone="muted" text={line} />))}
          </VerticalStack>
        ) : null}
        {/* Machines this one knows that are pinned only in another network: elsewhere, not offline (MACH-197). */}
        {network.active
          ? notOnNetwork(data).map((o) => (
              <VerticalStack key={o.uuid} gap="gap-1" ariaLabel={`${o.name} is not on this network`}>
                <Text size="sm" text={`${o.name}: ${o.text}`} />
                <Text size="sm" tone="muted" text={o.fix} />
                <CodeBlock text={o.command} wrap copyPlacement="end" copyLabel={`Copy the command that pins ${o.name} here`} />
              </VerticalStack>
            ))
          : null}
        {/* The effect is said before the click; a network that cannot be used gets the sentence that says to fix it, and no button. */}
        {!network.active ? (
          <VerticalStack gap="gap-1">
            {effectLines(data, network).map((line) => (
              <Text key={line} size="sm" tone="muted" text={line} />
            ))}
          </VerticalStack>
        ) : null}
        {canSwitch ? (
          <HorizontalStack>
            <ButtonAction label={switching === network.name ? 'Switching...' : `Switch to ${network.name}`} ariaLabel={`Switch to the network ${network.name}`} variant="primary" size="sm" disabled={switching !== undefined} onClick={() => onSwitch(network.name)} />
          </HorizontalStack>
        ) : null}
      </VerticalStack>
    </Card>
  );
}

function ResultRows({ rows }: { rows: ResultRow[] }) {
  return (
    <VerticalStack gap="gap-1" role="list" ariaLabel="Reachability after the switch">
      {rows.map((r) => (
        <HorizontalStack key={r.uuid} wrap align="items-center" gap="gap-2" role="listitem">
          <Text size="sm" weight="semibold" text={r.name} />
          <Badge variant={STATE_VARIANT[r.state] ?? 'default'} label={r.state === 'pending' ? 'Checking' : r.state === 'direct' ? 'Reachable' : 'Not reachable'} />
          <Text size="sm" tone="muted" text={`via ${r.via}: ${r.text}`} />
        </HorizontalStack>
      ))}
    </VerticalStack>
  );
}

/**
 * The named networks of this machine (`machine network list|use|copy`): the active one, every network with its pinned peers and addresses, and a Switch on every
 * network that is not the active one. Before the click each network says what the switch does (which addresses are used, what happens to the peers pinned only in the
 * current one); after it the page shows the active network and, per machine, the address now used and the state the daemon measured with it. Creating or copying a
 * network and editing pins stay in the CLI: the page says so, with the exact commands.
 *
 * @registryCategory composite
 * @registryTags networks network switch active pinned addresses connections
 */
export function NetworksPanel(_props: NetworksPanelProps) {
  const [data, setData] = useState<NetworksData | undefined>(undefined);
  const [error, setError] = useState<SourceError | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [switching, setSwitching] = useState<string | undefined>(undefined);
  const [switchError, setSwitchError] = useState<string | undefined>(undefined);
  const [switched, setSwitched] = useState<(SwitchData & { at: number }) | undefined>(undefined);
  const latest = useRef(0);

  const load = useCallback(() => {
    const mine = ++latest.current;
    setLoading(true);
    Promise.resolve()
      .then(() => shellAllowApi().get('/networks'))
      .then((answer) => {
        if (mine === latest.current) {
          setData(answer as NetworksData);
          setError(undefined);
        }
      })
      .catch((e: unknown) => {
        if (mine === latest.current) {
          setError(errorOf(e));
        }
      })
      .finally(() => {
        if (mine === latest.current) {
          setLoading(false);
        }
      });
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const pending = switched !== undefined && data !== undefined && resultSummary(data, switched.switchedAt).pending && Date.now() - switched.at < AFTER_SWITCH_MAX_MS;
  const tick = usePollTick({ active: true, intervalMs: pending ? AFTER_SWITCH_MS : REFRESH_MS });
  useEffect(() => {
    if (tick > 0) {
      load();
    }
  }, [tick, load]);

  const doSwitch = (name: string): void => {
    if (data === undefined) {
      return;
    }
    setSwitching(name);
    setSwitchError(undefined);
    Promise.resolve()
      .then(() => shellAllowApi().post('/networks/switch', { network: name, from: data.active }))
      .then((answer) => {
        setSwitched({ ...(answer as SwitchData), at: Date.now() });
        load();
      })
      .catch((e: unknown) => {
        setSwitchError(getErrorMessage(e));
        // A refused switch (a stale page, a network deleted meanwhile) is followed by a new read: the page shows what is true now.
        load();
      })
      .finally(() => setSwitching(undefined));
  };

  const result = data !== undefined && switched !== undefined ? resultSummary(data, switched.switchedAt) : undefined;

  return (
    <VerticalStack as="section" gap="gap-3" ariaLabel="Networks">
      <HorizontalStack wrap align="items-center" gap="gap-3">
        {data !== undefined ? (
          <HorizontalStack align="items-center" gap="gap-2">
            <Text text="Active network" tone="muted" />
            <Badge variant="success" label={data.active} />
          </HorizontalStack>
        ) : null}
        <RefreshButton loading={loading} onClick={load} />
      </HorizontalStack>

      {error !== undefined ? <SourceFailureNotice source="networks" error={error} onRefresh={load} /> : null}
      {data === undefined && error === undefined ? <Notice variant="default" label="Loading..." /> : null}
      {switchError !== undefined ? <Notice variant="danger" label={switchError} /> : null}

      {switched !== undefined && result !== undefined ? (
        <Card padding="sm" border>
          <VerticalStack gap="gap-2" ariaLabel="Result of the switch">
            <Notice variant="success" label={switched.changed ? `${result.title} (was ${switched.was}).` : `${result.title} (it already was).`} />
            {result.note !== undefined ? <Notice variant="default" label={result.note} /> : null}
            {result.rows.length > 0 ? <ResultRows rows={result.rows} /> : null}
            {result.pending ? <Text size="sm" tone="muted" text="Machines marked Checking are measured again by the daemon (every 30 s while this page is open): this page follows." /> : null}
          </VerticalStack>
        </Card>
      ) : null}

      {data !== undefined && data.reachability.note !== undefined && switched === undefined ? <Notice variant="default" label={data.reachability.note} /> : null}

      {data !== undefined && data.networks.length === 1 ? <Notice variant="info" label={`Only the network "${data.networks[0]?.name}" exists: there is nothing to switch to. Create another one in a terminal with the command at the bottom of the page.`} /> : null}

      {/* The active network first, then the others in the order of the module. */}
      {data !== undefined && [...data.networks].sort((x, y) => Number(y.active) - Number(x.active)).map((n) => (
        <NetworkCard key={n.name} data={data} network={n} switching={switching} onSwitch={doSwitch} />
      ))}

      {data !== undefined ? (
        // What the page does not do, with the exact commands: never a dead end.
        <VerticalStack gap="gap-1" ariaLabel="Done in the CLI">
          <Text size="sm" tone="muted" text="Creating a network and changing pins is done in a terminal:" />
          <CodeBlock text={data.commands.copy} wrap copyPlacement="end" copyLabel="Copy the command that creates a network" />
          <CodeBlock text={data.commands.pin} wrap copyPlacement="end" copyLabel="Copy the command that pins an address" />
        </VerticalStack>
      ) : null}
    </VerticalStack>
  );
}
