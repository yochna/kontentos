import { describe, expect, it } from 'vitest';
import { CSS_LOOK_FILTERS, EDITOR_FILTERS, FFMPEG_LOOK_FILTERS, LOOK_VIGNETTE_OPACITY } from './visualLooks';

describe('editor filters', () => {
  it('every filter has an export chain, a preview filter, a vignette and a thumbnail', () => {
    expect(EDITOR_FILTERS).toHaveLength(19);
    for (const f of EDITOR_FILTERS) {
      expect(FFMPEG_LOOK_FILTERS[f.id], f.id).toBeTypeOf('string');
      expect(CSS_LOOK_FILTERS[f.id], f.id).toBeTypeOf('string');
      expect(LOOK_VIGNETTE_OPACITY[f.id], f.id).toBeTypeOf('number');
      expect(f.thumb).toMatch(/^\/filters\/\w+\.jpg$/);
    }
  });
});
