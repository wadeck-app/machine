import { useCallback, useEffect, useRef, useState } from 'react';
import { appFetcher } from '../lib/shellApi.js';
import type { SourceError } from '../lib/loadFailure.js';
import { addressOf, sourceErrorOf, stateFromAddress, urlOf, type ActivityPageData, type Filters } from '../lib/activityQuery.js';

/** The page is re-read this often while its first page is shown: a command sent from a terminal shows up without a click. */
const REFRESH_MS = 15_000;

/** The state of the Activity page (filters, page, size: kept in the address), the page of rows read from the module and its reload. */
export function useActivityPage(defaultSize: number) {
  const [initial] = useState(() => stateFromAddress(defaultSize));
  const [filters, setFilters] = useState<Filters>(initial.filters);
  const [page, setPage] = useState(initial.page);
  const [size, setSize] = useState(initial.pageSize);
  const [data, setData] = useState<ActivityPageData | undefined>(undefined);
  // The failure as `$sourceErrors` would carry it (message and HTTP status): the same notice as every page tells what it is (SourceFailureNotice).
  const [error, setError] = useState<SourceError | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const latest = useRef(0);

  // The address follows the state (replace, not push: the Back button leaves the page, it does not replay every click).
  useEffect(() => {
    const next = addressOf(filters, page, size, defaultSize);
    if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      window.history.replaceState(window.history.state, '', next);
    }
  }, [filters, page, size, defaultSize]);

  useEffect(() => {
    const mine = ++latest.current;
    setLoading(true);
    const url = urlOf(filters, page, size);
    // appFetcher throws at once (not a rejected promise) when the shell offers none: the same path as a failed request.
    Promise.resolve()
      .then(() => appFetcher(url))
      .then((answer) => {
        // A slower, older answer never replaces a newer one.
        if (mine === latest.current) {
          setData(answer as ActivityPageData);
          setError(undefined);
        }
      })
      .catch((e: unknown) => {
        if (mine === latest.current) {
          setError(sourceErrorOf(e));
        }
      })
      .finally(() => {
        if (mine === latest.current) {
          setLoading(false);
        }
      });
  }, [filters, page, size, reload]);

  useEffect(() => {
    if (page !== 1) {
      return undefined;
    }
    const timer = setInterval(() => setReload((n) => n + 1), REFRESH_MS);
    return () => clearInterval(timer);
  }, [page]);

  const change = useCallback((key: keyof Filters, value: string) => {
    setFilters((f) => ({ ...f, [key]: value }));
    setPage(1);
  }, []);
  const refresh = (): void => setReload((n) => n + 1);

  return { filters, page, size, data, error, loading, change, refresh, setPage, setSize };
}
