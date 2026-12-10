// GPT-SoVITS voice pieces that need no model: sentence splitting, token
// sampling rules, clip limiting.

import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { splitSentences } = require('../../../electron/services/voice-host/gsv/sentences.js');
const { sampleToken, limitPeak } = require('../../../electron/services/voice-host/gsv/synth.js');

describe('gsv sentence splitting', () => {
  it('cuts at punctuation, keeps decimals and ends every piece with a stop', () => {
    expect(splitSentences('今天天气不错，我们一起去公园散步吧。价格是3.5元', 'zh')).toEqual([
      '今天天气不错，',
      '我们一起去公园散步吧。',
      '价格是3.5元。',
    ]);
  });

  it('merges pieces shorter than five characters into the next', () => {
    expect(splitSentences('Hi, there. How are you doing today?', 'en')).toEqual(['Hi,there.', 'How are you doing today?']);
  });

  it('drops pieces with no letters or digits', () => {
    expect(splitSentences('……。', 'zh')).toEqual([]);
  });
});

describe('gsv token sampling', () => {
  const logits = (best) => {
    const a = new Float32Array(1025).fill(-5);
    a[best] = 10;
    return a;
  };

  it('never picks or reports the end token before it is allowed', () => {
    const { token, argmax } = sampleToken(logits(1024), [], false, () => 0.5);
    expect(token).not.toBe(1024);
    expect(argmax).not.toBe(1024);
  });

  it('follows a dominant logit once the end token is allowed', () => {
    expect(sampleToken(logits(1024), [], true, () => 0.5).token).toBe(1024);
    expect(sampleToken(logits(7), [], true, () => 0.5).token).toBe(7);
  });
});

describe('gsv clip limiting', () => {
  it('leaves quiet audio alone and scales a clipping chunk to peak 1', () => {
    const quiet = new Float32Array([0.2, -0.5]);
    expect(limitPeak(quiet)).toBe(quiet);
    expect(Array.from(limitPeak(new Float32Array([2, -1])))).toEqual([1, -0.5]);
  });
});
