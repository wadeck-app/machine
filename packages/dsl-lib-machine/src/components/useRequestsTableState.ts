import { useContext, useRef, useState } from 'react';
import { ToastContext } from '@wadeck-app/dsl-ui';
import type { AllowResult } from '../lib/allowFlow.js';
import type { LifetimeChoice } from '../lib/lifetimeChoice.js';
import type { RefusedGroup, TableRow } from '../lib/requestsTableRows.js';
import type { StateFilter } from '../lib/requestsTable.js';
import type { AllowSetItem } from './requestRows.js';
import type { BatchAllowItem } from './BatchAllowDialog.js';
import type { HeldRequestRow } from './requestRows.js';
import type { PendingRequestRow } from './requestRows.js';

export type ResultLine = { tone: 'success' | 'warning' | 'danger'; text: string };
export type InfoLine = { text: string; more?: { title: string; lines: string[] } };

/** What the table remembers between two renders: the filters, the open dialogs, and which rows already ended. Only state: the rules are in useRequestsTableActions. */
export function useRequestsTableState(initialState: StateFilter) {
  // What waits first: a refused request is history (its caller is meant to ask properly and wait), kept behind the Refused chip.
  const [stateFilter, setStateFilter] = useState<StateFilter>(initialState);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<HeldRequestRow | null>(null);
  const [selectedRefused, setSelectedRefused] = useState<{ row: PendingRequestRow; group: RefusedGroup } | null>(null);
  // `auto`: the owner clicked Allow on a set with the extension ready: the dialog signs at once (the extension window is the confirmation).
  const [batch, setBatch] = useState<{ items: BatchAllowItem[]; sets: AllowSetItem[]; choice?: LifetimeChoice; auto?: true } | null>(null);
  const [denying, setDenying] = useState<TableRow[] | null>(null);
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
  const [allowedRefused, setAllowedRefused] = useState<ReadonlySet<string>>(new Set());
  // A refused request that was allowed but whose policy could not be delivered (the machine is offline): its row stays, with the line and Retry delivery. By the key of the row.
  const [undelivered, setUndelivered] = useState<Readonly<Record<string, AllowResult>>>({});
  const toast = useContext(ToastContext);
  // The Allows whose success was already told (a record that ends is announced once).
  const announced = useRef(new Set<string>());
  const [result, setResult] = useState<ResultLine | null>(null);
  const [dismissError, setDismissError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<Readonly<Record<string, string>>>({});
  const [infos, setInfos] = useState<Readonly<Record<string, InfoLine>>>({});
  const [setsAnswered, setSetsAnswered] = useState<ReadonlySet<string>>(new Set());
  const [setsActive, setSetsActive] = useState<Readonly<Record<string, AllowSetItem>>>({});
  const clearSelection = useRef<(() => void) | null>(null);
  return {
    stateFilter, setStateFilter, query, setQuery, selected, setSelected, selectedRefused, setSelectedRefused, batch, setBatch, denying, setDenying, answered, setAnswered, allowedRefused, setAllowedRefused,
    undelivered, setUndelivered, toast, announced, result, setResult, dismissError, setDismissError, warnings, setWarnings, infos, setInfos, setsAnswered, setSetsAnswered, setsActive, setSetsActive, clearSelection,
  };
}

export type RequestsTableState = ReturnType<typeof useRequestsTableState>;
