import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => ({ generateContent: vi.fn(), constructors: vi.fn() }));

vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    models = { generateContent: sdk.generateContent };
    constructor(options: unknown) {
      sdk.constructors(options);
    }
  },
}));

import { directPressEdit } from './pressDirector.js';
import { pressDirectorWords } from '../src/lib/pressDirector.js';
import { PRESS_STYLES } from '../src/lib/press.js';

const originalKey = process.env.GEMINI_API_KEY;
const words = pressDirectorWords([{ start: 0, end: 4, text: 'One two three four' }]);
const input = {
  words,
  style: PRESS_STYLES[0],
  duration: 4,
  detectedBoundaries: [2],
  audioPeaks: [1],
};
const plan = {
  version: 1,
  rationale: 'Promise, proof, payoff.',
  pace: 'balanced',
  hookWord: 0,
  payoffWord: 3,
  cutWords: [2],
  punchWords: [3],
  freezeWords: [],
  transitions: [{ wordIndex: 2, type: 'glitch' }],
  captionGroups: [[0, 3]],
  sfx: [{ wordIndex: 1, asset: 'pop' }],
  opening: 'straight',
  ending: 'hold',
};

beforeEach(() => {
  process.env.GEMINI_API_KEY = 'synthetic-test-key-1234567890';
  sdk.generateContent.mockReset();
  sdk.constructors.mockReset();
});

afterEach(() => {
  if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
  else process.env.GEMINI_API_KEY = originalKey;
});

describe('Press AI director adapter', () => {
  it('falls back honestly without constructing a client when no key is configured', async () => {
    delete process.env.GEMINI_API_KEY;
    const result = await directPressEdit(input);

    expect(result).toMatchObject({
      status: 'fallback', modelUsed: 'local', plan: null,
      reason: 'No AI engine is configured on this server.',
    });
    expect(sdk.constructors).not.toHaveBeenCalled();
    expect(sdk.generateContent).not.toHaveBeenCalled();
  });

  it('retries an unusable answer and normalizes the next model response', async () => {
    sdk.generateContent
      .mockResolvedValueOnce({ text: 'not an edit plan' })
      .mockResolvedValueOnce({ text: JSON.stringify(plan) });

    const result = await directPressEdit({ ...input, preferredModel: 'preferred-test-model' });

    expect(result.status).toBe('engine');
    expect(result.modelUsed).toBe(sdk.generateContent.mock.calls[1][0].model);
    expect(result.plan).toEqual(plan);
    expect(sdk.generateContent).toHaveBeenCalledTimes(2);
    expect(sdk.generateContent.mock.calls[0][0].model).toBe('preferred-test-model');
  });

  it('drops unsafe indices and sends at most six real image frames', async () => {
    sdk.generateContent.mockResolvedValue({
      text: JSON.stringify({
        ...plan,
        cutWords: [2, 2, -1, 99],
        punchWords: [3, 500],
        transitions: [
          { wordIndex: 2, type: 'glitch' },
          { wordIndex: 2, type: 'whip' },
          { wordIndex: 99, type: 'zoom' },
        ],
        captionGroups: [[0, 1], [2, 3]],
      }),
    });
    const frames = Array.from({ length: 8 }, (_, index) => ({
      timeSec: index,
      dataUrl: `data:image/jpeg;base64,${'A'.repeat(300)}`,
    }));

    const result = await directPressEdit({ ...input, frames });

    expect(result.plan?.cutWords).toEqual([2]);
    expect(result.plan?.punchWords).toEqual([3]);
    expect(result.plan?.transitions).toEqual([{ wordIndex: 2, type: 'glitch' }]);
    const parts = sdk.generateContent.mock.calls[0][0].contents[0].parts;
    expect(parts.filter((part: any) => part.inlineData)).toHaveLength(6);
    expect(parts.filter((part: any) => part.inlineData).every((part: any) =>
      part.inlineData.mimeType === 'image/jpeg' && part.inlineData.data.length === 300
    )).toBe(true);
  });

  it('stops at a service ceiling instead of making every model wait', async () => {
    sdk.generateContent.mockRejectedValue(new Error('Timeout with model preferred-test-model'));

    const result = await directPressEdit({ ...input, preferredModel: 'preferred-test-model' });

    expect(result.status).toBe('fallback');
    expect(result.reason).toMatch(/usable edit plan/i);
    expect(sdk.generateContent).toHaveBeenCalledTimes(1);
  });

  it('returns local direction after every candidate fails', async () => {
    sdk.generateContent.mockRejectedValue(new Error('Synthetic unavailable engine'));

    const result = await directPressEdit(input);

    expect(result.status).toBe('fallback');
    expect(result.plan).toBeNull();
    expect(sdk.generateContent).toHaveBeenCalledTimes(2);
    expect(new Set(sdk.generateContent.mock.calls.map(([request]) => request.model)).size).toBe(2);
  });
});
