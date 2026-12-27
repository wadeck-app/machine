import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodePng, encodePng, greyPng } from '../scripts/greyPng.mjs';

const icon = (size: number) => readFileSync(new URL(`../icons/icon-${size}.png`, import.meta.url));

describe('greyPng', () => {
  it('decodes the committed icons (size, RGBA)', () => {
    for (const size of [16, 32, 48, 128]) {
      const img = decodePng(icon(size));
      expect([img.width, img.height, img.data.length]).toEqual([size, size, size * size * 4]);
    }
  });

  it('keeps size and alpha, removes the colour (r = g = b), and is deterministic', () => {
    for (const size of [16, 128]) {
      const src = decodePng(icon(size));
      const out = greyPng(icon(size));
      expect(out.equals(greyPng(icon(size)))).toBe(true);
      const img = decodePng(out);
      expect([img.width, img.height]).toEqual([size, size]);
      let coloured = false;
      for (let i = 0; i < img.data.length; i += 4) {
        expect(img.data[i]).toBe(img.data[i + 1]);
        expect(img.data[i]).toBe(img.data[i + 2]);
        expect(img.data[i + 3]).toBe(src.data[i + 3]);
        if (src.data[i] !== src.data[i + 2]) {
          coloured = true;
        }
      }
      expect(coloured).toBe(true);
    }
  });

  it('round trips encode and decode', () => {
    const data = new Uint8Array([1, 2, 3, 255, 4, 5, 6, 128]);
    const back = decodePng(encodePng({ width: 2, height: 1, data }));
    expect([...back.data]).toEqual([...data]);
  });

  it('refuses what is not a PNG, with the cause', () => {
    expect(() => decodePng(Buffer.from('nope'))).toThrow(/not a PNG/);
  });
});
