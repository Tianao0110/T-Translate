// GPT-SoVITS voices as T-Engine sees them: owns the voice host process
// (services/voice-host) and turns its event stream back into one call per
// utterance. Pack resolution stays with the caller, which hands in absolute
// paths (see the host's protocol header).

const { createHostManager } = require('../host-manager');
const { createWorkClock } = require('../work-clock');

const CODES = {
  crashed: 'VOICE_HOST_CRASHED',
  unavailable: 'VOICE_HOST_UNAVAILABLE',
  startTimeout: 'VOICE_HOST_TIMEOUT',
  requestTimeout: 'VOICE_TIMEOUT',
  failed: 'VOICE_FAILED',
};

// The host and its voice go after this long without a request.
const IDLE_SHUTDOWN_MS = 3 * 60 * 1000;
// Ceiling for a voice load: models plus the GPU warm-up.
const LOAD_TIMEOUT_MS = 120000;
// Ceiling per utterance: one minute plus half a second per character.
const generateTimeoutMs = (text) => 60000 + 500 * Array.from(text || '').length;

function createVoiceEngine({
  fork, logger, workerPath, now = Date.now, onEvent = () => {}, readyTimeoutMs,
  idleShutdownMs = IDLE_SHUTDOWN_MS, timers = { set: setTimeout, clear: clearTimeout },
}) {
  let provider = 'cpu';
  let lastHealth = null;
  let inFlight = 0;
  let idleTimer = null;
  const work = createWorkClock({ now });
  const listeners = new Map(); // ttsId -> onChunk
  let exitWaiters = [];

  const host = createHostManager({
    name: 'voice',
    serviceName: 't-translate-voice',
    workerPath,
    fork,
    logger,
    now,
    codes: CODES,
    initPayload: () => ({ provider }),
    onMessage: (msg) => {
      if (msg.type !== 'tts-chunk') return;
      const onChunk = listeners.get(msg.ttsId);
      if (onChunk) onChunk({ samples: msg.samples, sampleRate: msg.sampleRate, progress: msg.progress });
    },
    onEvent: (evt) => {
      if (evt.kind === 'exit') {
        const waiters = exitWaiters;
        exitWaiters = [];
        for (const done of waiters) done();
      }
      onEvent(evt);
    },
    ...(readyTimeoutMs ? { readyTimeoutMs } : {}),
  });

  function armIdle() {
    if (idleTimer) timers.clear(idleTimer);
    idleTimer = null;
    if (inFlight > 0 || !idleShutdownMs) return;
    idleTimer = timers.set(() => {
      idleTimer = null;
      if (inFlight > 0 || !host.running()) return;
      logger.info?.(`voice host idle for ${Math.round(idleShutdownMs / 1000)}s, shutting down`);
      host.shutdown();
    }, idleShutdownMs);
    if (typeof idleTimer?.unref === 'function') idleTimer.unref();
  }

  async function tracked(fn) {
    if (idleTimer) timers.clear(idleTimer);
    idleTimer = null;
    inFlight++;
    try {
      return await work.track(fn);
    } finally {
      inFlight--;
      armIdle();
    }
  }

  // Loads the voice and reports where it actually ran: the GPU self-test.
  async function load(pack) {
    return tracked(async () => {
      const t0 = now();
      try {
        const r = await host.request('load', { pack }, { timeoutMs: LOAD_TIMEOUT_MS });
        lastHealth = { ok: true, provider: r?.provider || provider, fallback: r?.fallback || null, loadMs: Math.round(now() - t0), at: now() };
        return r;
      } catch (e) {
        lastHealth = { ok: false, provider, fallback: e.message, code: e.code || null, loadMs: Math.round(now() - t0), at: now() };
        throw e;
      }
    });
  }

  // Streams PCM through onChunk({samples, sampleRate, progress}); resolves
  // with {cancelled, audioS, genMs} once the utterance is finished.
  function generate({ ttsId, text, pack }, onChunk) {
    return tracked(async () => {
      listeners.set(ttsId, onChunk);
      try {
        return await host.request('generate', { ttsId, text, pack }, { timeoutMs: LOAD_TIMEOUT_MS + generateTimeoutMs(text) });
      } finally {
        listeners.delete(ttsId);
      }
    });
  }

  return {
    id: 'voice',
    host,
    load,
    health: load,
    generate,
    cancel(ttsId) {
      host.post({ type: 'cancel', ttsId });
    },
    unload() {
      host.post({ type: 'unload' });
    },
    // 'webgpu' | 'cpu'. A running host drops its voice; the next load uses it.
    setProvider(next) {
      provider = next === 'webgpu' ? 'webgpu' : 'cpu';
      host.post({ type: 'set-provider', provider });
    },
    provider: () => provider,
    shutdown: () => host.shutdown(),
    // Ends the host and resolves once the process is gone (or after
    // timeoutMs), so its pack files can be replaced or removed.
    stopAndWait(timeoutMs) {
      if (!host.running()) return Promise.resolve();
      return new Promise((resolve) => {
        const timer = timers.set(resolve, timeoutMs);
        exitWaiters.push(() => {
          timers.clear(timer);
          resolve();
        });
        host.shutdown();
      });
    },
    running: () => host.running(),
    working: () => work.working(),
    status: () => ({ id: 'voice', provider, lastHealth, host: host.status() }),
  };
}

module.exports = { createVoiceEngine, CODES, IDLE_SHUTDOWN_MS };
