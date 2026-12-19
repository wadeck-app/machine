import React, { useRef, useState } from 'react';
import { ButtonAction, HorizontalStack, Notice, VerticalStack } from '@wadeck-app/dsl-ui';
import { shellAllowApi, type AllowApi } from '../lib/allowFlow.js';
import { startDaemonFromPage, type StartMode } from '../lib/daemonStartFlow.js';
import { CommandNotice } from './CommandNotice.js';

// The daemon is meant to run as the supervised orch job, so the first button asks orch. The second button (not supervised) appears only after a start failed with orch,
// and only a press starts it: there is no automatic fallback from one to the other.

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

type Phase = { phase: 'idle' } | { phase: 'starting'; mode: StartMode } | { phase: 'started' } | { phase: 'failed'; mode: StartMode; message: string };

export function DaemonStartPanel({ onRefresh, api }: { onRefresh: (() => Promise<void> | void) | undefined; api: AllowApi | undefined }) {
  const shell = useRef<AllowApi | null>(null);
  shell.current ??= api ?? shellAllowApi();
  const backend = api ?? shell.current;
  const [state, setState] = useState<Phase>({ phase: 'idle' });
  // Offered once orch was tried and failed (kept while a later direct start runs or fails).
  const [orchFailed, setOrchFailed] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);

  const start = async (mode: StartMode): Promise<void> => {
    setProblem(undefined);
    setState({ phase: 'starting', mode });
    try {
      await startDaemonFromPage(backend, mode);
    } catch (e) {
      if (mode === 'orch') setOrchFailed(true);
      setState({ phase: 'failed', mode, message: errorText(e) });
      return;
    }
    setState({ phase: 'started' });
    try {
      await onRefresh?.();
    } catch (e) {
      setProblem(`The daemon started, but the page could not load its data again: ${errorText(e)}`);
    }
  };

  const busy = state.phase === 'starting';
  return (
    <VerticalStack gap="gap-2">
      {state.phase === 'started' && <Notice variant="success" label="The daemon started. Loading the data again." />}
      {state.phase === 'failed' && <CommandNotice variant="danger" label={state.message} />}
      {problem !== undefined && <CommandNotice variant="danger" label={problem} />}
      {state.phase !== 'started' && (
        <HorizontalStack gap="gap-2" align="items-center" wrap>
          <ButtonAction
            label={state.phase === 'starting' && state.mode === 'orch' ? 'Starting...' : 'Start the daemon'}
            variant="primary"
            size="sm"
            loading={state.phase === 'starting' && state.mode === 'orch'}
            disabled={busy}
            onClick={() => void start('orch')}
          />
          {orchFailed && (
            <ButtonAction
              label={state.phase === 'starting' && state.mode === 'direct' ? 'Starting...' : 'Start without orch (not supervised)'}
              variant="secondary"
              size="sm"
              loading={state.phase === 'starting' && state.mode === 'direct'}
              disabled={busy}
              onClick={() => void start('direct')}
            />
          )}
        </HorizontalStack>
      )}
    </VerticalStack>
  );
}
