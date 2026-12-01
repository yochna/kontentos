import { FILTER_LIST } from './filters';
import { PROMPT_LIBRARY } from './promptLibrary';
/** Prompt builder chips: phrases the edit parser understands, grouped by what they control. */

export interface Chip { label: string; phrase: string; font?: string; img?: string }
export interface Group { id: string; label: string; icon: string; exclusive?: boolean; chips: Chip[] }

export const BUILDER: Group[] = [
  { id: 'quick', label: 'One tap', icon: 'bolt', chips: [
    { label: 'Make it reel-ready', phrase: 'Make it reel ready' },
    { label: 'Add effects', phrase: 'Add effects' },
    { label: 'Apply a filter', phrase: 'Apply a filter' },
    { label: 'Add animation', phrase: 'Add animation' },
  ] },
  { id: 'pace', label: 'Pace', icon: 'speed', exclusive: true, chips: [
    { label: 'Fast', phrase: 'Fast pace' },
    { label: 'Natural', phrase: 'Natural pace' },
  ] },
  { id: 'clean', label: 'Clean-up', icon: 'content_cut', exclusive: true, chips: [
    { label: 'Cut ums & retakes', phrase: 'Remove the ums and retakes' },
    { label: 'Keep everything', phrase: 'Keep the ums and retakes' },
  ] },
  { id: 'words', label: 'Words on screen', icon: 'short_text', exclusive: true, chips: [
    { label: '1 word', phrase: 'One word at a time' },
    { label: '2 words', phrase: '2 words at a time' },
    { label: '3 words', phrase: '3 words at a time' },
    { label: '5 words', phrase: '5 words at a time' },
  ] },
  { id: 'style', label: 'Caption style', icon: 'closed_caption', chips: [
    { label: 'All caps', phrase: 'All caps' },
    { label: 'Lowercase', phrase: 'Lowercase' },
    { label: 'Boxed', phrase: 'Boxed captions' },
    { label: 'Bigger', phrase: 'Bigger captions' },
    { label: 'Top', phrase: 'Captions at the top' },
    { label: 'Bottom', phrase: 'Captions at the bottom' },
  ] },
  { id: 'font', label: 'Font', icon: 'match_case', exclusive: true, chips: [
    { label: 'Montserrat', phrase: 'Montserrat font', font: 'kt-montserrat' },
    { label: 'Anton', phrase: 'Anton font', font: 'kt-anton' },
    { label: 'Bebas', phrase: 'Bebas font', font: 'kt-bebas' },
    { label: 'Bangers', phrase: 'Bangers comic font', font: 'kt-bangers' },
    { label: 'Marker', phrase: 'Handwritten marker font', font: 'kt-marker' },
    { label: 'Poppins', phrase: 'Poppins font', font: 'kt-poppins' },
    { label: 'Inter', phrase: 'Inter font', font: 'kt-inter' },
    { label: 'DM Serif', phrase: 'DM Serif font', font: 'kt-dmserif' },
    { label: 'Playfair', phrase: 'Playfair italic font', font: 'kt-playfair' },
  ] },
  { id: 'anim', label: 'Animation', icon: 'animation', exclusive: true, chips: [
    { label: 'Pop', phrase: 'Pop animation' },
    { label: 'Bounce', phrase: 'Bounce animation' },
    { label: 'Typewriter', phrase: 'Typewriter word by word' },
    { label: 'Fade', phrase: 'Fade animation' },
    { label: 'Slide', phrase: 'Slide animation' },
    { label: 'Static', phrase: 'No animation' },
  ] },
  { id: 'colour', label: 'Highlight', icon: 'format_color_text', exclusive: true, chips: [
    { label: 'Yellow', phrase: 'Yellow highlight' },
    { label: 'Green', phrase: 'Green highlight' },
    { label: 'Pink', phrase: 'Pink highlight' },
    { label: 'Blue', phrase: 'Blue highlight' },
    { label: 'Orange', phrase: 'Orange highlight' },
    { label: 'Red', phrase: 'Red highlight' },
  ] },
  { id: 'zoom', label: 'Zooms', icon: 'zoom_in', exclusive: true, chips: [
    { label: 'Strong', phrase: 'Strong zooms' },
    { label: 'Subtle', phrase: 'Subtle zooms' },
    { label: 'None', phrase: 'No zooms' },
  ] },
  { id: 'camera', label: 'Camera', icon: 'videocam', exclusive: true, chips: [
    { label: 'Moving camera', phrase: 'Moving camera' },
    { label: 'Static camera', phrase: 'Static camera' },
  ] },
  { id: 'cuts', label: 'Transitions', icon: 'transition_slide', exclusive: true, chips: [
    { label: 'Glitch', phrase: 'Glitch transitions' },
    { label: 'Flash', phrase: 'Flash transitions' },
    { label: 'Smooth zoom', phrase: 'Smooth zoom transitions' },
    { label: 'Blur', phrase: 'Blur transitions' },
    { label: 'Clean cuts', phrase: 'No transitions' },
  ] },
  { id: 'filter', label: 'Filter', icon: 'palette', exclusive: true, chips: FILTER_LIST.map((f) => ({ label: f.name, phrase: `${f.name} filter`, img: `/filters/${f.id}.jpg` })) },
  { id: 'fx', label: 'Effects', icon: 'auto_fix_high', chips: [
    { label: 'Film grain', phrase: 'Film grain' },
    { label: 'Vignette', phrase: 'Vignette' },
    { label: 'Cinema bars', phrase: 'Cinema bars' },
    { label: 'Impact shakes', phrase: 'Impact shakes' },
    { label: 'Sound effects', phrase: 'Sound effects' },
  ] },
  { id: 'stickers', label: 'Stickers', icon: 'add_reaction', exclusive: true, chips: [
    { label: 'Emoji stickers', phrase: 'Emoji stickers' },
    { label: 'Lots of stickers', phrase: 'Lots of stickers' },
    { label: 'No stickers', phrase: 'No stickers' },
  ] },
  { id: 'extras', label: 'Callouts & CTA', icon: 'campaign', chips: [
    { label: 'Number callouts', phrase: 'Number callouts' },
    { label: 'Follow for more', phrase: 'End with follow for more' },
    { label: 'No CTA', phrase: 'No call to action' },
  ] },
  { id: 'music', label: 'Music', icon: 'music_note', exclusive: true, chips: [
    { label: 'Upbeat', phrase: 'Upbeat music' },
    { label: 'Hype', phrase: 'Hype music' },
    { label: 'Lo-fi', phrase: 'Lo-fi music' },
    { label: 'Cinematic', phrase: 'Cinematic music' },
    { label: 'No music', phrase: 'No music' },
  ] },
];

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const phraseRe = (phrase: string) => new RegExp(`(^|[.,;]\\s*)${escape(phrase)}\\s*[.,;]?\\s*`, 'i');

export function hasPhrase(prompt: string, phrase: string): boolean {
  return phraseRe(phrase).test(prompt);
}

export function removePhrase(prompt: string, phrase: string): string {
  return prompt.replace(phraseRe(phrase), (_m, lead: string) => lead).replace(/\s{2,}/g, ' ').replace(/^[.,;\s]+/, '').trim();
}

export function addPhrase(prompt: string, phrase: string): string {
  const base = prompt.trim();
  if (!base) return `${phrase}.`;
  return `${/[.!?]$/.test(base) ? base : `${base}.`} ${phrase}.`;
}

/** Tap a chip: add it, or take it out; in an exclusive group the others make way. */
export function toggleChip(prompt: string, group: Group, chip: Chip): string {
  if (hasPhrase(prompt, chip.phrase)) return removePhrase(prompt, chip.phrase);
  let next = prompt;
  if (group.exclusive) for (const other of group.chips) if (other !== chip) next = removePhrase(next, other.phrase);
  return addPhrase(next, chip.phrase);
}

export type BaseLook = 'hook' | 'montage' | 'explainer' | 'story' | 'documentary' | 'product';

/**
 * The base look a prompt implies. The prompt overrides the look anyway; the base only fills in
 * what the prompt does not mention (grade, music, caption style), so it should match the mood.
 */
export function lookForPrompt(prompt: string): BaseLook {
  const s = prompt.toLowerCase();
  // A pro prompt (even one with chips added after it) keeps the look it was written for.
  const pro = PROMPT_LIBRARY.find((item) => s.startsWith(item.prompt.toLowerCase().slice(0, 48)));
  if (pro) return pro.look;
  const rules: [RegExp, BaseLook][] = [
    [/\b(product|demo|unbox|review|launch|shop|sell)/, 'product'],
    [/\b(documentary|observational|interview|calm)\b/, 'documentary'],
    [/\b(cinematic|storytime|story|moody|aesthetic|vlog|serif|elegant|film grain|cinema bars)\b/, 'story'],
    [/\b(explain|explainer|tutorial|how-?to|teach|educat|podcast|lesson)/, 'explainer'],
    [/\b(hype|gaming|montage|energetic|high energy|glitch|fastest|beat)\b/, 'montage'],
  ];
  for (const [re, look] of rules) if (re.test(s)) return look;
  return 'hook';
}
