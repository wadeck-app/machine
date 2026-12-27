import React, { useEffect, useRef, useState } from 'react';
import { ButtonAction, Card, HorizontalStack, Link, Notice, Text, usePollTick, VerticalStack } from '@wadeck-app/dsl-ui';
import { cancelAdminLogin, readAdminLogin, startAdminLogin, type AdminLoginState } from '../lib/adminLoginFlow.js';
import { shellAllowApi, type AllowApi } from '../lib/allowFlow.js';
import { CommandNotice } from './CommandNotice.js';

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

type Login =
  | { phase: 'idle' }
  | { phase: 'starting' }
  | { phase: 'waiting'; state: Extract<AdminLoginState, { state: 'waiting' }> }
  | { phase: 'approved' }
  | { phase: 'failed'; message: string };

const phaseOf = (state: AdminLoginState): Login => {
  switch (state.state) {
    case 'waiting':
      return { phase: 'waiting', state };
    case 'approved':
      return { phase: 'approved' };
    case 'failed':
      return { phase: 'failed', message: state.message };
    default:
      return { phase: 'idle' };
  }
};

/**
 * `machine admin login` from the page: the button asks the PIN, the daemon starts the login with the relay and answers the code; the admin compares it in the relay
 * console and confirms there (nothing is typed here); the panel follows the wait and reloads the sources when the token is saved.
 */
export function AdminLoginPanel({ what, onRefresh, api, pollMs, onWaiting }: { what: string; onRefresh: (() => Promise<void> | void) | undefined; api: AllowApi | undefined; pollMs: number; onWaiting: (waiting: boolean) => void }) {
  const shell = useRef<AllowApi | null>(null);
  shell.current ??= api ?? shellAllowApi();
  const backend = api ?? shell.current;
  const [login, setLogin] = useState<Login>({ phase: 'idle' });
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const refreshed = useRef(false);

  // A login the daemon already holds (the page was reloaded while the admin was in the relay console) is shown at once.
  useEffect(() => {
    let alive = true;
    readAdminLogin(backend).then(
      (state) => {
        if (alive) {
          setLogin(phaseOf(state));
        }
      },
      (e: unknown) => {
        if (alive) {
          setProblem(`Could not read the state of the login: ${errorText(e)}`);
        }
      },
    );
    return () => {
      alive = false;
    };
  }, [backend]);

  // While it waits: read the state of the daemon until the admin confirmed, denied or let it expire.
  const waiting = login.phase === 'waiting';
  useEffect(() => {
    onWaiting(waiting);
    return () => onWaiting(false);
  }, [waiting, onWaiting]);
  const tick = usePollTick({ active: waiting, intervalMs: pollMs });
  useEffect(() => {
    if (!waiting || tick === 0) {
      return undefined;
    }
    let alive = true;
    readAdminLogin(backend).then(
      (state) => {
        if (!alive) {
          return;
        }
        setProblem(undefined);
        setLogin(phaseOf(state));
      },
      (e: unknown) => {
        if (alive) {
          setProblem(`Could not read the state of the login: ${errorText(e)}`);
        }
      },
    );
    return () => {
      alive = false;
    };
    // Only a new tick reads: `waiting` and the backend are read at that moment, they do not start a read by themselves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);

  // The token is saved: the sources are loaded again, once (the failure goes away with them).
  useEffect(() => {
    if (login.phase !== 'approved' || refreshed.current) {
      return;
    }
    refreshed.current = true;
    void Promise.resolve(onRefresh?.()).catch((e: unknown) => setProblem(`Could not load ${what} again: ${errorText(e)}`));
  }, [login.phase, onRefresh, what]);

  const start = async (): Promise<void> => {
    setProblem(undefined);
    setLogin({ phase: 'starting' });
    try {
      setLogin(phaseOf(await startAdminLogin(backend)));
    } catch (e) {
      setLogin({ phase: 'idle' });
      setProblem(`Could not start the login: ${errorText(e)}`);
    }
  };

  const cancel = async (): Promise<void> => {
    try {
      setLogin(phaseOf(await cancelAdminLogin(backend)));
    } catch (e) {
      setProblem(`Could not cancel the login: ${errorText(e)}`);
    }
  };

  return (
    <VerticalStack gap="gap-2">
      {login.phase === 'waiting' && <WaitingCard state={login.state} />}
      {login.phase === 'approved' && <Notice variant="success" label={`Admin token saved. Loading ${what} again.`} />}
      {login.phase === 'failed' && <CommandNotice variant="danger" label={login.message} />}
      {problem !== undefined && <CommandNotice variant="danger" label={problem} />}
      <HorizontalStack gap="gap-2" align="items-center" wrap>
        {(login.phase === 'idle' || login.phase === 'starting') && <ButtonAction label="Log in to the relay" variant="primary" size="sm" loading={login.phase === 'starting'} onClick={() => void start()} />}
        {login.phase === 'failed' && <ButtonAction label="Try again" variant="primary" size="sm" onClick={() => void start()} />}
        {login.phase === 'waiting' && <ButtonAction label="Cancel" variant="secondary" size="sm" onClick={() => void cancel()} />}
      </HorizontalStack>
    </VerticalStack>
  );
}

/** Only an http(s) address becomes a link: the address comes from the daemon, a `javascript:` one would run in the page. Anything else stays text. */
function isWebAddress(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

function WaitingCard({ state }: { state: Extract<AdminLoginState, { state: 'waiting' }> }) {
  const minutes = Math.max(1, Math.ceil((state.expiresAt - Date.now() / 1000) / 60));
  return (
    <Card padding="sm">
      <VerticalStack gap="gap-1">
        <Text size="sm" text="Code to compare in the relay console:" />
        <Text mono text={state.userCode} />
        <Text size="sm" text={state.consoleHint} />
        <HorizontalStack gap="gap-1" align="items-center" wrap>
          <Text size="sm" text="Relay page:" />
          {isWebAddress(state.verificationUrl) ? <Link href={state.verificationUrl} label={state.verificationUrl} external /> : <Text size="sm" text={state.verificationUrl} />}
        </HorizontalStack>
        <Text tone="muted" size="sm" text={`Waiting for your confirmation in the relay console. Code lives about ${minutes} min.`} />
      </VerticalStack>
    </Card>
  );
}
