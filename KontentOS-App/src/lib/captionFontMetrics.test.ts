import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { captionTextWidth, readCaptionFontMetrics } from './captionFontMetrics';

function fontBytes(): ArrayBuffer {
  const bytes = fs.readFileSync(path.resolve(process.cwd(), 'public/fonts/font.ttf'));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

describe('caption font metrics', () => {
  it('reads real advances from the bundled caption font', () => {
    const metrics = readCaptionFontMetrics(fontBytes());
    expect(metrics).not.toBeNull();
    expect(metrics!.unitsPerEm).toBeGreaterThan(0);
    expect(metrics!.advances.M).toBeGreaterThan(metrics!.advances.i);
    expect(metrics!.advances[' ']).toBeGreaterThan(0);
    expect(captionTextWidth('Hello', 60, metrics)).toBeGreaterThan(100);
  });

  it('falls back safely for an unknown font or unsupported character', () => {
    expect(readCaptionFontMetrics(new ArrayBuffer(8))).toBeNull();
    expect(captionTextWidth('ab', 60)).toBeCloseTo(62.4);
    const metrics = { unitsPerEm: 1000, advances: { a: 0.5 } };
    expect(captionTextWidth('a🙂', 60, metrics)).toBeCloseTo(63);
  });
});
