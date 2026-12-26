import { useCallback, useEffect, useRef, useState } from 'react';
import { useOptionalUrlParam, usePollTick, useUrlParam } from '@wadeck-app/dsl-ui';
import { appFetcher } from '../lib/shellApi.js';
import type { SourceError } from '../lib/loadFailure.js';
import { filterFromParam, pageFromParam, sizeFromParam, sourceErrorOf, urlOf, type ActivityPageData, type Filters } from '../lib/activityQuery.js';

/** The page is re-read this often while its first page is shown: a command sent from a terminal shows up without a click. */
const REFRESH_MS = 15_000;

/** A filter or the page size changes the list: the page number is dropped from the address in the same update. */
const RESET_PAGE = { resetUrlParams: ['page'] };

/** The state of the Activity page (filters, page, size: kept in the address by the url params of dsl-ui), the page of rows read from the module and its reload. */
export function useActivityPage(defaultSize: number) {
  const [direction, setDirection] = useOptionalUrlParam('direction', RESET_PAGE);
  const [machine, setMachine] = useOptionalUrlParam('machine', RESET_PAGE);
  const [outcome, setOutcome] = useOptionalUrlParam('outcome', RESET_PAGE);
  const [since, setSince] = useOptionalUrlParam('since', RESET_PAGE);
  const [text, setText] = useOptionalUrlParam('text', RESET_PAGE);
  const [pageParam, setPageParam] = useUrlParam('page');
  const [sizeParam, setSizeParam] = useOptionalUrlParam('pageSize', RESET_PAGE);
  const filters: Filters = { direction: filterFromParam(direction), machine: filterFromParam(machine), outcome: filterFromParam(outcome), since: filterFromParam(since), text: filterFromParam(text) };
  const page = pageFromParam(pageParam);
  const size = sizeFromParam(sizeParam, defaultSize);
  const [data, setData] = useState<ActivityPageData | undefined>(undefined);
  // The failure as `$sourceErrors` would carry it (message and HTTP status): the same notice as every page tells what it is (SourceFailureNotice).
  const [error, setError] = useState<SourceError | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const latest = useRef(0);
  const tick = usePollTick({ active: page === 1, intervalMs: REFRESH_MS });
  const url = urlOf(filters, page, size);

  useEffect(() => {
    const mine = ++latest.current;
    setLoading(true);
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
  }, [url, reload, tick]);

  const setters = { direction: setDirection, machine: setMachine, outcome: setOutcome, since: setSince, text: setText };
  // An empty filter leaves no `?key=` in the address.
  const change = (key: keyof Filters, value: string): void => setters[key](value === '' ? null : value);
  const refresh = useCallback((): void => setReload((n) => n + 1), []);
  const setPage = (n: number): void => setPageParam(n > 1 ? String(n) : null);
  const setSize = (n: number): void => setSizeParam(n === defaultSize ? null : String(n));

  return { filters, page, size, data, error, loading, change, refresh, setPage, setSize };
}
