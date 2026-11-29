export interface CaptionFontMetrics {
  unitsPerEm: number;
  advances: Record<string, number>;
  family?: string | null;
}

const u16 = (view: DataView, offset: number) => view.getUint16(offset, false);
const u32 = (view: DataView, offset: number) => view.getUint32(offset, false);

function tableOffset(view: DataView, tag: string): number | null {
  const tables = u16(view, 4);
  for (let index = 0; index < tables; index += 1) {
    const record = 12 + index * 16;
    const wanted = tag.charCodeAt(0) * 0x1000000 + tag.charCodeAt(1) * 0x10000 + tag.charCodeAt(2) * 0x100 + tag.charCodeAt(3);
    if (view.getUint32(record, false) !== wanted) continue;
    return u32(view, record + 8);
  }
  return null;
}

function fontFamily(view: DataView, name: number): string | null {
  const count = u16(view, name + 2);
  const storage = u16(view, name + 4);
  let fallback = '';
  for (let index = 0; index < count; index += 1) {
    const record = name + 6 + index * 12;
    if (u16(view, record + 6) !== 1) continue;
    const platform = u16(view, record);
    const length = u16(view, record + 8);
    const offset = u16(view, record + 10);
    const start = name + storage + offset;
    let text = '';
    if (platform === 3 || platform === 0) {
      for (let cursor = 0; cursor + 1 < length; cursor += 2) text += String.fromCharCode(u16(view, start + cursor));
    } else if (platform === 1) {
      for (let cursor = 0; cursor < length; cursor += 1) text += String.fromCharCode(view.getUint8(start + cursor));
    }
    text = text.trim();
    if (!text) continue;
    if (platform === 3 && u16(view, record + 4) === 0x0409) return text;
    if (!fallback) fallback = text;
  }
  return fallback || null;
}

function glyphForFormat4(view: DataView, cmap: number, code: number): number {
  const segments = u16(view, cmap + 6) / 2;
  const ends = cmap + 14;
  const starts = ends + segments * 2 + 2;
  const deltas = starts + segments * 2;
  const ranges = deltas + segments * 2;
  for (let index = 0; index < segments; index += 1) {
    const start = u16(view, starts + index * 2);
    const end = u16(view, ends + index * 2);
    if (code < start || code > end) continue;
    const delta = u16(view, deltas + index * 2);
    const range = u16(view, ranges + index * 2);
    if (range === 0) return (code + delta) & 0xffff;
    const glyph = u16(view, ranges + index * 2 + range + (code - start) * 2);
    return glyph === 0 ? 0 : (glyph + delta) & 0xffff;
  }
  return 0;
}

function glyphForFormat12(view: DataView, cmap: number, code: number): number {
  const groups = u32(view, cmap + 12);
  for (let index = 0; index < groups; index += 1) {
    const group = cmap + 16 + index * 12;
    const start = u32(view, group);
    const end = u32(view, group + 4);
    if (code < start || code > end) continue;
    return u32(view, group + 8) + code - start;
  }
  return 0;
}

/** Read the bundled font's advances so drawtext word overlays use its real widths, not a guess. */
export function readCaptionFontMetrics(bytes: ArrayBuffer): CaptionFontMetrics | null {
  try {
    const view = new DataView(bytes);
    const head = tableOffset(view, 'head');
    const maxp = tableOffset(view, 'maxp');
    const hhea = tableOffset(view, 'hhea');
    const hmtx = tableOffset(view, 'hmtx');
    const cmap = tableOffset(view, 'cmap');
    const name = tableOffset(view, 'name');
    if (head === null || maxp === null || hhea === null || hmtx === null || cmap === null) return null;

    const unitsPerEm = u16(view, head + 18);
    const glyphCount = u16(view, maxp + 4);
    const metricCount = u16(view, hhea + 34);
    if (!unitsPerEm || !glyphCount || !metricCount) return null;

    let format4 = 0;
    let format12 = 0;
    const maps = u16(view, cmap + 2);
    for (let index = 0; index < maps; index += 1) {
      const record = cmap + 4 + index * 8;
      const offset = u32(view, record + 4);
      const format = u16(view, cmap + offset);
      if (format === 12) format12 = cmap + offset;
      if (format === 4) format4 = cmap + offset;
    }
    if (!format4 && !format12) return null;

    const codePoints = new Set<number>();
    for (let code = 32; code <= 0x024f; code += 1) codePoints.add(code);
    for (let code = 0x2010; code <= 0x205e; code += 1) codePoints.add(code);
    for (let code = 0x20a0; code <= 0x20bf; code += 1) codePoints.add(code);
    codePoints.add(0x2122);
    for (let code = 0x2190; code <= 0x2193; code += 1) codePoints.add(code);

    const advances: Record<string, number> = {};
    for (const code of codePoints) {
      const glyph = format12
        ? glyphForFormat12(view, format12, code)
        : glyphForFormat4(view, format4, code);
      if (!glyph || glyph >= glyphCount) continue;
      const advance = u16(view, hmtx + Math.min(glyph, metricCount - 1) * 4);
      if (advance > 0) advances[String.fromCodePoint(code)] = advance / unitsPerEm;
    }
    return { unitsPerEm, advances, family: name === null ? null : fontFamily(view, name) };
  } catch {
    return null;
  }
}

export function captionTextWidth(text: string, fontSize: number, metrics?: CaptionFontMetrics | null): number {
  if (!metrics) return Array.from(text).length * fontSize * 0.52;
  let width = 0;
  for (const character of text) width += metrics.advances[character] ?? 0.55;
  return width * fontSize;
}

export async function loadCaptionFontMetrics(signal?: AbortSignal): Promise<CaptionFontMetrics | null> {
  if (typeof fetch === 'undefined') return null;
  try {
    const response = await fetch('/fonts/font.ttf', { credentials: 'same-origin', signal });
    if (!response.ok) return null;
    return readCaptionFontMetrics(await response.arrayBuffer());
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
}
