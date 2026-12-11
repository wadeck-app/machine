import { afterEach, describe, expect, it } from 'vitest';
import { addressOf, grouped, NO_FILTERS, sourceErrorOf, stateFromAddress, urlOf, withCurrent } from './activityQuery.js';

// The address of the Activity page keeps only what differs from the defaults, and reads back only what is a choice of the page.

describe('activityQuery', () => {
  afterEach(() => window.history.replaceState(null, '', '/'));

  it('a plain state keeps a plain address', () => {
    expect(addressOf(NO_FILTERS, 1, 25, 25)).toBe('/');
  });

  it('writes the filters, the page and a page size that is not the default', () => {
    expect(addressOf({ ...NO_FILTERS, machine: 'a' }, 3, 50, 25)).toBe('/?machine=a&pageSize=50&page=3');
  });

  it('reads the address back and drops what is not a choice of the page', () => {
    window.history.replaceState(null, '', '/?outcome=ran&pageSize=7&page=-2');
    const state = stateFromAddress(25);
    expect(state.filters.outcome).toBe('ran');
    expect(state.pageSize).toBe(25);
    expect(state.page).toBe(1);
  });

  it('the route URL always carries the page and its size', () => {
    expect(urlOf({ ...NO_FILTERS, text: 'x y' }, 2, 100)).toBe('GET /api/modules/machine/activity?text=x+y&page=2&pageSize=100');
  });

  it('keeps a filter of the address that is not an option, so the select shows it', () => {
    expect(withCurrent([{ value: '', label: 'All' }], 'gone')).toEqual([{ value: '', label: 'All' }, { value: 'gone', label: 'gone' }]);
  });

  it('groups thousands and keeps the HTTP status of a failed read', () => {
    expect(grouped(1234567)).toBe('1,234,567');
    expect(sourceErrorOf(Object.assign(new Error('boom'), { status: 503 }))).toEqual({ message: 'boom', status: 503 });
  });
});
