// Each window loads its own copy of the TTS modules; the main process keys
// running requests by id, so two windows must never produce the same one.

import { describe, it, expect, vi, afterEach } from 'vitest';

const voice = { id: 'tts-kokoro-zh-en:3', packId: 'tts-kokoro-zh-en', sid: 3, lang: 'zh', gender: 'f', n: 1, featured: true, preferMixed: false, languages: ['zh', 'en'], engine: 'kokoro' };

class FakeAudioContext {
  createGain() { return { gain: { value: 1 }, connect() {} }; }
  close() { return Promise.resolve(); }
}

const settle = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  delete window.electron;
  delete window.AudioContext;
});

describe('TTS request ids across windows', () => {
  it('neural: two windows send different ids the main process accepts', async () => {
    const ttsGenerate = vi.fn(async () => ({ success: true }));
    window.electron = {
      audioEngine: { ttsVoices: vi.fn(async () => [voice]), ttsGenerate, ttsCancel: vi.fn(), onTtsChunk: vi.fn(() => () => {}) },
    };
    window.AudioContext = FakeAudioContext;

    for (let i = 0; i < 2; i += 1) {
      vi.resetModules();
      const { NeuralTTSEngine } = await import('../../../src/tts/neural.js');
      const engine = new NeuralTTSEngine({});
      const speaking = engine.speak('你好', { lang: 'zh' });
      await settle();
      engine.stop();
      await speaking;
    }

    const ids = ttsGenerate.mock.calls.map(([req]) => req.id);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
    for (const id of ids) expect(id).toMatch(/^tts-(?=[A-Za-z0-9_-]{1,60}$)/);
  });

  it('endpoint: two windows send different ids', async () => {
    const ttsSpeak = vi.fn(async () => ({ success: false, cancelled: true }));
    window.electron = { stack: { ttsSpeak, abort: vi.fn(async () => {}) } };

    for (let i = 0; i < 2; i += 1) {
      vi.resetModules();
      const { EndpointTTSEngine } = await import('../../../src/tts/endpoint.js');
      await new EndpointTTSEngine({}).speak('hello');
    }

    const ids = ttsSpeak.mock.calls.map(([req]) => req.requestId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
    for (const id of ids) expect(id).toMatch(/^tts-ep-/);
  });
});
