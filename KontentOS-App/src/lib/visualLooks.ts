import type { VisualLook } from './timeline';

/** FFmpeg and preview grades share the same contrast, saturation and temperature intent. */
export const FFMPEG_LOOK_FILTERS: Record<VisualLook, string> = {
  original: '',
  viral: 'eq=contrast=1.14:brightness=0.012:saturation=1.22,colorbalance=bs=0.035:rs=-0.018,vignette=PI/4.8',
  clean: 'eq=contrast=1.03:brightness=0.004:saturation=1.03',
  cinematic: 'eq=contrast=1.2:brightness=-0.012:saturation=0.82,colorbalance=bs=0.025:rh=0.02,vignette=PI/4',
  bold: 'eq=contrast=1.24:brightness=0.006:saturation=1.32,vignette=PI/4.5',
  warm: 'eq=contrast=1.12:brightness=0.014:saturation=1.14,colorbalance=rh=0.035:bh=-0.02,vignette=PI/4.6',
};

export const CSS_LOOK_FILTERS: Record<VisualLook, string> = {
  original: '',
  viral: 'contrast(1.14) brightness(1.012) saturate(1.22) hue-rotate(-4deg)',
  clean: 'contrast(1.03) brightness(1.004) saturate(1.03)',
  cinematic: 'contrast(1.2) brightness(0.988) saturate(0.82) hue-rotate(3deg)',
  bold: 'contrast(1.24) brightness(1.006) saturate(1.32)',
  warm: 'contrast(1.12) brightness(1.014) saturate(1.14) sepia(0.08)',
};

/** Preview vignette opacity mirrors the FFmpeg `vignette` strength for each look. */
export const LOOK_VIGNETTE_OPACITY: Record<VisualLook, number> = {
  original: 0,
  viral: 0.18,
  clean: 0,
  cinematic: 0.36,
  bold: 0.22,
  warm: 0.2,
};
