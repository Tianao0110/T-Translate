// The voice engine adapter (GPT-SoVITS host) on the T-Engine host framework,
// with a fake fork: provider in init, load bookkeeping, chunks routed to the
// right utterance, cancel forwarding, crash rejection, idle shutdown.

import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'events';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { createVoiceEngine } = require('../../../electron/tengine/engines/voice.js');

const quiet = { info() {}, warn() {}, error() {}, debug() {} };

function fakeChild(script) {
  const child = new EventEmitter();
  child.sent = [];
  child.postMessage = (msg) => {
    child.sent.push(msg);
    for (const reply of [].concat(script(msg, child) || [])) setImmediate(() => child.emit('message', reply));
  };
  child.kill = () => setImmediate(() => child.emit('exit', 0));
  child.crash = () => child.emit('exit', 3221225477);
  return child;
}

// Answers load with its info and generate with two chunks then the totals.
const host = (msg) => {
  if (msg.type === 'init') return { type: 'ready' };
  if (msg.type === 'load') return { type: 'result', id: msg.id, ok: true, value: { loadMs: 5, provider: 'cpu', fallback: 'no adapter', sampleRate: 32000 } };
  if (msg.type === 'generate') {
    return [
      { type: 'tts-chunk', ttsId: msg.ttsId, samples: new Float32Array(2), sampleRate: 32000, progress: 0.5 },
      { type: 'tts-chunk', ttsId: 'someone-else', samples: new Float32Array(9), sampleRate: 32000, progress: 1 },
      { type: 'tts-chunk', ttsId: msg.ttsId, samples: new Float32Array(3), sampleRate: 32000, progress: 1 },
      { type: 'result', id: msg.id, ok: true, value: { cancelled: false, audioS: 1.5, genMs: 900 } },
    ];
  }
  return null;
};

function manualTimers() {
  const list = [];
  return {
    live: () => list.filter((t) => !t.cleared && !t.fired),
    set: (fn, ms) => { const t = { fn, ms }; list.push(t); return t; },
    clear: (t) => { if (t) t.cleared = true; },
    fireAll() { for (const t of this.live()) { t.fired = true; t.fn(); } },
  };
}

function engine(script, extra = {}) {
  const children = [];
  const fork = vi.fn(() => {
    const c = fakeChild(script);
    children.push(c);
    return c;
  });
  const m = createVoiceEngine({ fork, logger: quiet, workerPath: 'voice-host.js', ...extra });
  return { m, fork, children };
}

const PACK = { id: 'gsv-gove', base: {}, voice: {} };

describe('tengine voice engine', () => {
  it('spawns with the chosen provider and records where the load really ran', async () => {
    const { m, children } = engine(host);
    m.setProvider('webgpu');
    const info = await m.load(PACK);
    expect(children[0].sent[0]).toEqual({ type: 'init', provider: 'webgpu' });
    expect(children[0].sent[1]).toMatchObject({ type: 'load', pack: PACK });
    expect(info.sampleRate).toBe(32000);
    expect(m.status().lastHealth).toMatchObject({ ok: true, provider: 'cpu', fallback: 'no adapter' });
  });

  it('streams only its own chunks and resolves with the totals', async () => {
    const { m } = engine(host);
    const got = [];
    const r = await m.generate({ ttsId: 'u1', text: '你好', pack: PACK }, (c) => got.push(c.samples.length));
    expect(got).toEqual([2, 3]);
    expect(r).toEqual({ cancelled: false, audioS: 1.5, genMs: 900 });
  });

  it('forwards cancel to the host by utterance id', async () => {
    const { m, children } = engine(host);
    await m.load(PACK);
    m.cancel('u2');
    expect(children[0].sent.at(-1)).toEqual({ type: 'cancel', ttsId: 'u2' });
  });

  it('rejects a running utterance when the host dies', async () => {
    const { m } = engine((msg, child) => {
      if (msg.type === 'init') return { type: 'ready' };
      if (msg.type === 'generate') setImmediate(() => child.crash());
      return null;
    });
    await expect(m.generate({ ttsId: 'u3', text: 'hi', pack: PACK }, () => {})).rejects.toMatchObject({ code: 'VOICE_HOST_CRASHED' });
    expect(m.running()).toBe(false);
  });

  it('stopAndWait resolves once the host process has exited', async () => {
    const { m, children } = engine(host);
    await expect(m.stopAndWait(1000)).resolves.toBeUndefined();
    await m.load(PACK);
    const exited = vi.fn();
    children[0].on('exit', exited);
    await m.stopAndWait(1000);
    expect(exited).toHaveBeenCalled();
    expect(m.running()).toBe(false);
  });

  it('shuts the idle host down and respawns on the next utterance', async () => {
    const timers = manualTimers();
    const { m, fork, children } = engine(host, { timers, idleShutdownMs: 1000 });
    await m.generate({ ttsId: 'u4', text: 'hi', pack: PACK }, () => {});
    expect(timers.live()).toHaveLength(1);
    timers.fireAll();
    expect(m.running()).toBe(false);
    expect(children[0].sent.at(-1)).toEqual({ type: 'shutdown' });
    await m.generate({ ttsId: 'u5', text: 'hi', pack: PACK }, () => {});
    expect(fork).toHaveBeenCalledTimes(2);
  });
});
