import type { VisualLook } from './timeline';

/** FFmpeg and preview grades share the same contrast, saturation and temperature intent. */
export const FFMPEG_LOOK_FILTERS: Record<VisualLook, string> = {
  original: '',
  viral: 'eq=contrast=1.14:brightness=0.012:saturation=1.22,colorbalance=bs=0.035:rs=-0.018,vignette=PI/4.8',
  clean: 'eq=contrast=1.03:brightness=0.004:saturation=1.03',
  cinematic: 'eq=contrast=1.2:brightness=-0.012:saturation=0.82,colorbalance=bs=0.025:rh=0.02,vignette=PI/4',
  bold: 'eq=contrast=1.24:brightness=0.006:saturation=1.32,vignette=PI/4.5',
  warm: 'eq=contrast=1.12:brightness=0.014:saturation=1.14,colorbalance=rh=0.035:bh=-0.02,vignette=PI/4.6',
  crisp: 'eq=contrast=1.12:saturation=1.22,colorbalance=bs=0.03:bh=-0.03',
  golden: 'colorbalance=rs=0.07:gs=0.02:bs=-0.09:rm=0.06:bm=-0.05:rh=0.04,eq=saturation=1.12:brightness=0.02:contrast=1.04',
  cool: 'colorbalance=rs=-0.06:bs=0.08:rm=-0.03:bm=0.06:rh=-0.02:bh=0.03,eq=saturation=1.02:contrast=1.04',
  tealorange: 'colorbalance=rs=-0.08:gs=-0.02:bs=0.1:rh=0.09:gh=0.02:bh=-0.08,eq=contrast=1.08:saturation=1.15',
  moody: 'eq=contrast=1.12:brightness=-0.035:saturation=0.78:gamma=0.96,colorbalance=bs=0.05:bm=0.03:rh=0.02,vignette=PI/4.5',
  film: "curves=r='0/0.04 0.5/0.52 1/0.97':g='0/0.03 0.5/0.5 1/0.96':b='0/0.07 0.5/0.48 1/0.9',eq=saturation=0.94",
  vintage: 'curves=preset=vintage,eq=saturation=0.88:contrast=1.02',
  faded: "curves=all='0/0.09 0.5/0.52 1/0.92',eq=saturation=0.78:contrast=0.96",
  pastel: 'eq=saturation=0.72:brightness=0.05:contrast=0.9',
  neon: 'eq=contrast=1.16:saturation=1.6',
  sepia: 'colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131,eq=contrast=1.05',
  bw: 'hue=s=0,eq=contrast=1.15:gamma=0.97',
  noir: 'hue=s=0,eq=contrast=1.35:brightness=-0.04:gamma=0.92,vignette=PI/4',
};

export const CSS_LOOK_FILTERS: Record<VisualLook, string> = {
  original: '',
  viral: 'contrast(1.14) brightness(1.012) saturate(1.22) hue-rotate(-4deg)',
  clean: 'contrast(1.03) brightness(1.004) saturate(1.03)',
  cinematic: 'contrast(1.2) brightness(0.988) saturate(0.82) hue-rotate(3deg)',
  bold: 'contrast(1.24) brightness(1.006) saturate(1.32)',
  warm: 'contrast(1.12) brightness(1.014) saturate(1.14) sepia(0.08)',
  crisp: 'contrast(1.12) saturate(1.22)',
  golden: 'sepia(0.22) saturate(1.25) contrast(1.04) brightness(1.03)',
  cool: 'saturate(0.95) contrast(1.04) hue-rotate(10deg) brightness(1.01)',
  tealorange: 'contrast(1.08) saturate(1.2) hue-rotate(-6deg)',
  moody: 'contrast(1.12) brightness(0.93) saturate(0.78)',
  film: 'contrast(0.96) saturate(0.94) sepia(0.1)',
  vintage: 'sepia(0.35) saturate(0.9) contrast(0.95)',
  faded: 'contrast(0.85) saturate(0.78) brightness(1.06)',
  pastel: 'saturate(0.72) brightness(1.08) contrast(0.9)',
  neon: 'contrast(1.16) saturate(1.6)',
  sepia: 'sepia(1) contrast(1.05)',
  bw: 'grayscale(1) contrast(1.15)',
  noir: 'grayscale(1) contrast(1.35) brightness(0.94)',
};

/** Preview vignette opacity mirrors the FFmpeg `vignette` strength for each look. */
export const LOOK_VIGNETTE_OPACITY: Record<VisualLook, number> = {
  original: 0,
  viral: 0.18,
  clean: 0,
  cinematic: 0.36,
  bold: 0.22,
  warm: 0.2,
  crisp: 0,
  golden: 0.1,
  cool: 0,
  tealorange: 0.12,
  moody: 0.3,
  film: 0.08,
  vintage: 0.15,
  faded: 0,
  pastel: 0,
  neon: 0,
  sepia: 0.15,
  bw: 0,
  noir: 0.35,
};

/** The filter picker: every look, its name and a preview frame graded with it. */
export const EDITOR_FILTERS: { id: VisualLook; name: string; thumb: string }[] = (
  [
    ['original', 'Original', 'none'], ['clean', 'Clean', 'clean'], ['bold', 'Bold', 'bold'], ['viral', 'Vibrant', 'viral'],
    ['crisp', 'Crisp', 'crisp'], ['warm', 'Warm', 'warm'], ['golden', 'Golden Hour', 'golden'], ['cool', 'Cool', 'cool'],
    ['tealorange', 'Teal & Orange', 'tealorange'], ['cinematic', 'Cinematic', 'cinematic'], ['moody', 'Moody', 'moody'],
    ['film', 'Film', 'film'], ['vintage', 'Vintage', 'vintage'], ['faded', 'Faded', 'faded'], ['pastel', 'Pastel', 'pastel'],
    ['neon', 'Neon', 'neon'], ['sepia', 'Sepia', 'sepia'], ['bw', 'Black & White', 'bw'], ['noir', 'Noir', 'noir'],
  ] as const
).map(([id, name, thumb]) => ({ id, name, thumb: `/filters/${thumb}.jpg` }));
