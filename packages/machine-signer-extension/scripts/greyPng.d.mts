export interface RgbaImage {
  width: number;
  height: number;
  /** RGBA, 4 bytes per pixel. */
  data: Uint8Array;
}
export function decodePng(png: Buffer): RgbaImage;
export function encodePng(image: RgbaImage): Buffer;
/** Muted grey copy of a PNG (same size and alpha). */
export function greyPng(png: Buffer): Buffer;
