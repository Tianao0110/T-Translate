// TTS engine seam (v0.3.9 前置三): neural is registered but must stay
// invisible and harmless until its bridge + voice pack exist (v0.4.x), and a
// configured-but-unavailable engine degrades to web-speech instead of erroring.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import ttsManager, { NeuralTTSEngine } from '../../../src/tts/index.js';

function stubSpeechSynthesis() {
  const synth = {
    getVoices: () => [{ name: 'Stub Voice', lang: 'zh-CN', voiceURI: 'stub' }],
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    speak: vi.fn(),
    cancel: vi.fn(),
  };
  Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
  return synth;
}

beforeEach(() => {
  stubSpeechSynthesis();
});

afterEach(() => {
  ttsManager.dispose();
  delete window.speechSynthesis;
  delete window.electron;
});

describe('neural TTS engine shell', () => {
  it('is unavailable while the audio-engine bridge does not exist', async () => {
    const engine = new NeuralTTSEngine({});
    expect(await engine.isAvailable()).toBe(false);
    expect(await engine.getVoices()).toEqual([]);
  });

  it('is unavailable when the bridge exists but reports no voice pack', async () => {
    window.electron = {
      audioEngine: {
        ttsGenerate: vi.fn(),
        ttsStatus: vi.fn(async () => ({ available: false })),
      },
    };
    const engine = new NeuralTTSEngine({});
    expect(await engine.isAvailable()).toBe(false);
  });

  it('speak refuses without the bridge instead of pretending', async () => {
    const engine = new NeuralTTSEngine({});
    await expect(engine.speak('你好')).rejects.toThrow('NEURAL_UNAVAILABLE');
  });

  function stubBridge(voices) {
    window.electron = {
      audioEngine: {
        ttsStatus: vi.fn(async () => ({ available: voices.length > 0, packs: [], loaded: '' })),
        ttsVoices: vi.fn(async () => voices),
        ttsGenerate: vi.fn(async () => ({ success: true })),
        ttsCancel: vi.fn(),
        onTtsChunk: vi.fn(() => () => {}),
      },
    };
    return window.electron.audioEngine;
  }
  const zhVoice = { id: 'tts-kokoro-zh-en:3', packId: 'tts-kokoro-zh-en', sid: 3, lang: 'zh', gender: 'f', n: 1, featured: true, preferMixed: false, languages: ['zh', 'en'], engine: 'kokoro' };

  it('is available once the bridge reports an installed pack, and names voices for the picker', async () => {
    stubBridge([zhVoice]);
    const engine = new NeuralTTSEngine({});
    expect(await engine.isAvailable()).toBe(true);
    const voices = await engine.getVoices();
    expect(voices).toHaveLength(1);
    expect(voices[0].id).toBe('tts-kokoro-zh-en:3');
    expect(typeof voices[0].name).toBe('string');
    expect(voices[0].name.length).toBeGreaterThan(0);
  });

  it('a language no installed pack covers is refused per utterance, not swallowed', async () => {
    const bridge = stubBridge([zhVoice]);
    const engine = new NeuralTTSEngine({});
    await expect(engine.speak('こんにちは', { lang: 'ja' })).rejects.toThrow('NO_VOICE_FOR_LANG:ja');
    expect(bridge.ttsGenerate).not.toHaveBeenCalled();
  });
});

describe('TTSManager with a live neural engine', () => {
  // Picking a voice on the settings page calls updateConfig with the engine
  // live; the engine must accept it (it used to throw "not a function").
  it('updateConfig reaches the engine without throwing', async () => {
    window.electron = {
      audioEngine: {
        ttsStatus: vi.fn(async () => ({ available: true })),
        ttsVoices: vi.fn(async () => [zhVoice]),
        ttsGenerate: vi.fn(async () => ({ success: true })),
        ttsCancel: vi.fn(),
        onTtsChunk: vi.fn(() => () => {}),
      },
      store: { get: vi.fn(async () => null), set: vi.fn(async () => {}) },
    };
    await ttsManager.init({ enabled: true, engine: 'neural' });
    expect(ttsManager.currentEngineId).toBe('neural');
    await expect(ttsManager.updateConfig({ voiceId: 'tts-kokoro-zh-en:3', rate: 1.2 })).resolves.toBeUndefined();
    expect(ttsManager.currentEngine.config.defaultRate).toBe(1.2);
  });
});

// Enough of WebAudio for the scheduling code: buffers, sources, gain, clock.
class FakeAudioContext {
  constructor() {
    this.sampleRate = 48000;
    this.currentTime = 0;
    this.state = 'running';
    this.destination = {};
  }
  createGain() { return { gain: { value: 1 }, connect() {} }; }
  createBuffer(ch, len, rate) { return { duration: len / rate, copyToChannel() {} }; }
  createBufferSource() { return { connect() {}, start() {}, stop() {}, onended: null }; }
  close() { return Promise.resolve(); }
  suspend() { return Promise.resolve(); }
  resume() { return Promise.resolve(); }
}

function neuralBridge(voices) {
  const bridge = {
    ttsStatus: vi.fn(async () => ({ available: true })),
    ttsVoices: vi.fn(async () => voices),
    ttsGenerate: vi.fn(async () => ({ success: true })),
    ttsCancel: vi.fn(),
    onTtsChunk: vi.fn(() => () => {}),
  };
  window.electron = { audioEngine: bridge, store: { get: vi.fn(async () => null), set: vi.fn(async () => {}) } };
  window.AudioContext = FakeAudioContext;
  return bridge;
}
const zhVoiceFull = { id: 'tts-kokoro-zh-en:3', packId: 'tts-kokoro-zh-en', sid: 3, lang: 'zh', gender: 'f', n: 1, featured: true, preferMixed: false, languages: ['zh', 'en'], engine: 'kokoro' };

describe('neural engine playback control', () => {
  afterEach(() => {
    delete window.AudioContext;
  });

  it('speak announces SPEAKING without an IDLE first, and stop() ends it (the panel toggle)', async () => {
    const bridge = neuralBridge([zhVoiceFull]);
    const engine = new NeuralTTSEngine({});
    const seen = [];
    engine.onStatusChange((s) => seen.push(s));
    const speaking = engine.speak('你好', { lang: 'zh' });
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual(['speaking']);
    expect(bridge.ttsGenerate).toHaveBeenCalledTimes(1);
    engine.stop();
    await speaking;
    expect(seen).toEqual(['speaking', 'idle']);
    expect(bridge.ttsCancel).toHaveBeenCalledWith({ id: bridge.ttsGenerate.mock.calls[0][0].id });
  });

  it('the manager passes rate and volume through to the worker request and the gain', async () => {
    const bridge = neuralBridge([zhVoiceFull]);
    await ttsManager.init({ enabled: true, engine: 'neural', rate: 1.5, volume: 0.6 });
    expect(ttsManager.currentEngineId).toBe('neural');
    const speaking = ttsManager.speak('你好', { lang: 'zh' });
    await new Promise((r) => setTimeout(r, 0));
    const req = bridge.ttsGenerate.mock.calls[0][0];
    expect(req.speed).toBe(1.5);
    expect(req.packId).toBe('tts-kokoro-zh-en');
    expect(req.sid).toBe(3);
    expect(ttsManager.currentEngine._gain.gain.value).toBe(0.6);
    ttsManager.stop();
    await speaking;
  });

  it('picks from the current voice list on every utterance (packs change while a window stays open)', async () => {
    const bridge = neuralBridge([zhVoiceFull]);
    const engine = new NeuralTTSEngine({});
    const first = engine.speak('你好', { lang: 'zh' });
    await new Promise((r) => setTimeout(r, 0));
    expect(bridge.ttsGenerate.mock.calls[0][0].packId).toBe('tts-kokoro-zh-en');
    engine.stop();
    await first;

    const gove = { id: 'gsv-gove:0', packId: 'gsv-gove', sid: 0, lang: 'zh', gender: 'm', n: 1, featured: false, preferMixed: false, languages: ['zh', 'en'], engine: 'gpt-sovits' };
    bridge.ttsVoices.mockResolvedValue([gove]);
    const second = engine.speak('你好', { lang: 'zh' });
    await new Promise((r) => setTimeout(r, 0));
    expect(bridge.ttsGenerate.mock.calls[1][0].packId).toBe('gsv-gove');
    engine.stop();
    await second;
  });
});

describe('external endpoint engine', () => {
  it('is unavailable without the stack bridge or without a configured server', async () => {
    const { EndpointTTSEngine } = await import('../../../src/tts/index.js');
    const engine = new EndpointTTSEngine({});
    expect(await engine.isAvailable()).toBe(false);
    window.electron = { stack: { ttsSpeak: vi.fn(), ttsCapability: vi.fn(async () => ({ available: false, reason: 'offline-mode', code: 'OFFLINE_BLOCKED' })), abort: vi.fn(async () => {}) } };
    expect(await engine.isAvailable()).toBe(false);
    window.electron.stack.ttsCapability = vi.fn(async () => ({ available: true, baseUrl: 'http://localhost:8880/v1' }));
    expect(await engine.isAvailable()).toBe(true);
  });

  it('a failed server reply is an ENDPOINT_ error the manager can cover with system voices', async () => {
    const { EndpointTTSEngine } = await import('../../../src/tts/index.js');
    window.electron = {
      stack: {
        ttsSpeak: vi.fn(async () => ({ success: false, error: 'ECONNREFUSED' })),
        ttsCapability: vi.fn(async () => ({ available: true })),
        abort: vi.fn(async () => {}),
      },
      store: { get: vi.fn(async () => null), set: vi.fn(async () => {}) },
    };
    window.AudioContext = FakeAudioContext;
    const engine = new EndpointTTSEngine({});
    await expect(engine.speak('hello', { lang: 'en' })).rejects.toThrow('ENDPOINT_FAILED:ECONNREFUSED');

    await ttsManager.init({ enabled: true, engine: 'endpoint' });
    expect(ttsManager.currentEngineId).toBe('endpoint');
    const spy = vi.spyOn(ttsManager, '_speakWithFallback').mockResolvedValue(undefined);
    await ttsManager.speak('hello', { lang: 'en' });
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    delete window.AudioContext;
  });
});

describe('TTSManager per-utterance fallback', () => {
  it('hands an uncovered language to web-speech and keeps the neural engine configured', async () => {
    window.electron = {
      audioEngine: {
        ttsStatus: vi.fn(async () => ({ available: true })),
        ttsVoices: vi.fn(async () => [
          { id: 'tts-kokoro-zh-en:3', packId: 'tts-kokoro-zh-en', sid: 3, lang: 'zh', gender: 'f', n: 1, featured: true, preferMixed: false, languages: ['zh', 'en'], engine: 'kokoro' },
        ]),
        ttsGenerate: vi.fn(async () => ({ success: true })),
        ttsCancel: vi.fn(),
        onTtsChunk: vi.fn(() => () => {}),
      },
      store: { get: vi.fn(async () => null), set: vi.fn(async () => {}) },
    };
    await ttsManager.init({ enabled: true, engine: 'neural' });
    expect(ttsManager.currentEngineId).toBe('neural');

    const spy = vi.spyOn(ttsManager, '_speakWithFallback').mockResolvedValue(undefined);
    await ttsManager.speak('こんにちは', { lang: 'ja' });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1].voiceId).toBe('');
    expect(window.electron.audioEngine.ttsGenerate).not.toHaveBeenCalled();
    expect(ttsManager.currentEngineId).toBe('neural');
    spy.mockRestore();
  });
});

describe('TTSManager engine fallback', () => {
  it('listEngines reports web-speech available and neural not (today)', async () => {
    const list = await ttsManager.listEngines();
    const byId = Object.fromEntries(list.map((e) => [e.id, e.available]));
    expect(byId['web-speech']).toBe(true);
    expect(byId['neural']).toBe(false);
  });

  it('a config pointing at neural falls back to web-speech without touching the config', async () => {
    await ttsManager.init({ enabled: true, engine: 'neural' });
    expect(ttsManager.currentEngineId).toBe('web-speech');
    // the user's choice survives so the engine comes back with its pack
    expect(ttsManager.config.engine).toBe('neural');
  });

  it('comes back to the configured engine once its pack is installed, without a restart', async () => {
    await ttsManager.init({ enabled: true, engine: 'neural' });
    await ttsManager.getVoices();
    expect(ttsManager.currentEngineId).toBe('web-speech');
    const voice = { id: 'gsv-gove:0', packId: 'gsv-gove', sid: 0, lang: 'zh', gender: 'm', n: 1, featured: false, preferMixed: false, languages: ['zh', 'en'], engine: 'gpt-sovits', label: 'Gove', speed: false };
    window.electron = {
      audioEngine: {
        ttsStatus: vi.fn(async () => ({ available: true, packs: [], loaded: '' })),
        ttsVoices: vi.fn(async () => [voice]),
        ttsGenerate: vi.fn(async () => ({ success: true })),
        ttsCancel: vi.fn(),
        onTtsChunk: vi.fn(() => () => {}),
      },
    };
    const voices = await ttsManager.getVoices();
    expect(ttsManager.currentEngineId).toBe('neural');
    expect(voices.map((v) => v.id)).toEqual(['gsv-gove:0']);

    // The last pack removed: back to the system voices, config untouched.
    window.electron.audioEngine.ttsStatus = vi.fn(async () => ({ available: false, packs: [], loaded: '' }));
    const after = await ttsManager.getVoices();
    expect(ttsManager.currentEngineId).toBe('web-speech');
    expect(after.map((v) => v.name)).toEqual(['Stub Voice']);
    expect(ttsManager.config.engine).toBe('neural');
  });
});
