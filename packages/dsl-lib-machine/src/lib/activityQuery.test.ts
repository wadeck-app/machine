import { describe, expect, it } from 'vitest';
import { filterFromParam, grouped, NO_FILTERS, pageFromParam, sizeFromParam, sourceErrorOf, urlOf, withCurrent } from './activityQuery.js';

// What the address of the Activity page says is read back only as a choice of the page; the route URL always carries the page and its size.

describe('activityQuery', () => {
  it('reads a page number from the address and drops what is not one', () => {
    expect(pageFromParam('3')).toBe(3);
    expect(pageFromParam(null)).toBe(1);
    expect(pageFromParam('-2')).toBe(1);
    expect(pageFromParam('abc')).toBe(1);
  });

  it('reads a page size from the address and drops one the page does not offer', () => {
    expect(sizeFromParam('50', 25)).toBe(50);
    expect(sizeFromParam('7', 25)).toBe(25);
    expect(sizeFromParam(null, 100)).toBe(100);
  });

  it('cuts a filter of the address to 100 characters, and reads an absent one as empty', () => {
    expect(filterFromParam(null)).toBe('');
    expect(filterFromParam('x'.repeat(150))).toHaveLength(100);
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
