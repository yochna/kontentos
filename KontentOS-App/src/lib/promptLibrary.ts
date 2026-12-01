/**
 * Ready-made Magic Click prompts. Each one is a full edit brief: cuts, captions, fonts, animation,
 * effects and sound. A creator picks one, tweaks the words, and the reel is edited to match.
 */
export interface EditPrompt {
  id: string;
  name: string;
  /** One line on what it is for. */
  for: string;
  tags: string[];
  prompt: string;
  /** The base look it is written for. */
  look: 'hook' | 'montage' | 'explainer' | 'story' | 'documentary' | 'product';
}

export const PROMPT_LIBRARY: EditPrompt[] = [
  {
    id: 'retention',
    look: 'hook',
    name: 'High-retention talking head',
    for: 'Advice, hot takes, business tips',
    tags: ['Tight cuts', 'Montserrat', 'Pop', 'Flash'],
    prompt:
      'Fast pace with tight jump cuts, remove the ums and retakes. Montserrat captions, 2 words at a time, all caps, pop animation, yellow highlight on the spoken word. Strong zooms, impact shakes and sound effects. Boxed hook title. Flash transitions. Upbeat music, music quieter. Progress bar. Emoji stickers, number callouts, end with follow for more.',
  },
  {
    id: 'storytime',
    look: 'story',
    name: 'Cinematic storytime',
    for: 'Personal stories, journeys, emotional moments',
    tags: ['Serif', 'Fade', 'Grain', 'Cinema bars'],
    prompt:
      'Natural pace that keeps my pauses. Serif hook title. DM Serif font, sentence case, 4 words at a time, fade animation. Cinematic grade with film grain, vignette and cinema bars. Gentle zooms, no shakes, no sound effects. Cinematic music, music quieter. No stickers, no call to action.',
  },
  {
    id: 'podcast',
    look: 'explainer',
    name: 'Podcast clip',
    for: 'Interviews, conversations, long talks',
    tags: ['Inter', 'Slide', 'Green highlight', 'No music'],
    prompt:
      'Remove the ums and retakes but keep it natural. Inter font captions, 3 words at a time, white text with green highlight, slide animation. Subtle zooms, no music, no flashes, progress bar. No stickers. CTA: Follow for the full episode.',
  },
  {
    id: 'product',
    look: 'product',
    name: 'Product demo',
    for: 'Launches, reviews, unboxings',
    tags: ['Poppins', 'Boxed', 'Bounce', 'Warm'],
    prompt:
      'Fast pace. Poppins font with boxed captions, 3 words at a time, bounce animation, orange highlight. Punchy zooms, flash transitions, sound effects, upbeat music, warm grade, boxed hook title. Emoji stickers, number callouts. CTA: Shop the link in bio.',
  },
  {
    id: 'vlog',
    look: 'story',
    name: 'Aesthetic vlog',
    for: 'Day in the life, travel, lifestyle',
    tags: ['Playfair', 'Lowercase', 'Grain', 'Lo-fi'],
    prompt:
      'Natural pace. Playfair italic captions in lowercase, 5 words at a time, fade animation, white text. Warm grade, film grain, vignette. Lo-fi music. No hook title. No shakes. No stickers, no call to action.',
  },
  {
    id: 'explainer',
    look: 'explainer',
    name: 'Clear explainer',
    for: 'Tutorials, how-tos, education',
    tags: ['Inter', 'Bottom', 'Blue highlight', 'Pop'],
    prompt:
      'Normal pace, remove the ums. Clean captions with Inter font, 4 words at a time, captions at the bottom, blue highlight, pop animation. Subtle zooms, lo-fi music, music quieter, progress bar, boxed hook title. Number callouts, emoji stickers. CTA: Save this for later.',
  },
  {
    id: 'retro',
    look: 'montage',
    name: 'Retro VHS',
    for: 'Throwbacks, music, nostalgia edits',
    tags: ['Anton', 'Typewriter', 'Glitch', 'Grain'],
    prompt:
      'Fast pace. Anton font, all caps, typewriter captions word by word, red highlight. Retro film grain, vignette, glitch transitions, impact shakes, hype music. Emoji stickers.',
  },
  {
    id: 'hype',
    look: 'montage',
    name: 'Gaming hype',
    for: 'Gaming, sports, reactions',
    tags: ['Bangers', '1 word', 'Bounce', 'Glitch'],
    prompt:
      'Fastest pace. Bangers comic font, one word at a time, bounce animation, yellow highlight, strong zooms, impact shakes, glitch transitions, vibrant colours, sound effects, hype music, music louder. Lots of stickers. CTA: Follow for part 2.',
  },
  {
    id: 'minimal',
    look: 'documentary',
    name: 'Clean and minimal',
    for: 'Brands, quotes, calm content',
    tags: ['Bebas Neue', 'Static', 'No music', 'Original'],
    prompt:
      'Bebas font captions, 2 words at a time, no animation, white text. No zooms, no music, no sound effects, no shakes, no progress bar, original colours. No stickers, no call to action.',
  },
  {
    id: 'handwritten',
    look: 'explainer',
    name: 'Handwritten notes',
    for: 'Creators who teach, journaling, study tips',
    tags: ['Marker', 'Typewriter', 'Captions top', 'Lo-fi'],
    prompt:
      'Normal pace, remove the ums. Handwritten marker font, captions at the top, 3 words at a time, typewriter animation, pink highlight. Gentle zooms, warm grade, lo-fi music. Emoji stickers. CTA: Save this for later.',
  },
];
