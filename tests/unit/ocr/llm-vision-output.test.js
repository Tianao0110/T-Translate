import { describe, it, expect } from 'vitest';
import LLMVisionEngine from '../../../src/stack/ocr/llm-vision.js';

const engine = new LLMVisionEngine();

describe('LLMVisionEngine.cleanLLMOutput', () => {
  const nothing = [
    'No text',
    'NO TEXT DETECTED',
    'No text detected.',
    'No text found in the image.',
    'No text was detected in this image.',
    'Cannot detect any text',
    'I cannot detect any text in the image.',
    "I can't detect any text in this image.",
    '[NO TEXT DETECTED]',
    '[NO TEXT DETECTED] The image shows a blank wall.',
  ];

  for (const output of nothing) {
    it(`returns empty for ${JSON.stringify(output)}`, () => {
      expect(engine.cleanLLMOutput(output)).toBe('');
    });
  }

  const content = [
    'There is no textbook on the desk.\nSecond line.',
    'No text messages today',
    'Error: cannot detect device',
    'No text detected\nTotal: 42',
  ];

  for (const output of content) {
    it(`keeps ${JSON.stringify(output)}`, () => {
      expect(engine.cleanLLMOutput(output)).toBe(output);
    });
  }
});
