// GPU acceleration switch: one persisted flag (settings.gpu.enabled) the
// main process applies to every GPU-capable engine in tengine/registry.js.
// Enabling runs each engine's self-test; the switch sticks when at least one
// engine made it, and the settings page shows each engine's real backend.
// Which engines take the GPU and why: docs/T-ENGINE.md §10.

const { ipcMain } = require('electron');
const { CHANNELS } = require('../shared/channels');
const tengine = require('../tengine');
const logger = require('../platform/logger')('IPC:GPU');
const ocrEngine = require('../ocr/ocr-engine');
const audioEngine = require('../listen/audio-engine-manager');
const llmManager = require('../llm/llm-manager');
const { gpuOffer } = require('../policy/gpu-offer');

const { PROVIDER: GPU_PROVIDER, ENGINES: GPU_ENGINES } = tengine;
const KEY = 'settings.gpu.enabled';

// How each GPU-capable engine is driven. Keyed by the table's ids so the
// table stays plain data.
const DRIVERS = {
  ocr: {
    setProvider: (p) => tengine.get().setProvider('ocr', p),
    selfTest: async () => {
      // ocr-engine resolves the base pack's model paths; the health call
      // itself is the engine adapter's.
      const s = await ocrEngine.hostStatus();
      return { ok: s.ok && s.provider === GPU_PROVIDER && !s.fallback, provider: s.provider, fallback: s.fallback || null };
    },
  },
  tts: {
    setProvider: (p) => tengine.get().setProvider('tts', p),
    // The manager picks the voice pack and brings the process up; the load,
    // the wait and the fallback verdict are the audio adapter's.
    selfTest: async () => {
      const s = await audioEngine.ttsSelfTest();
      return { ok: s.ok, provider: s.provider, fallback: s.fallback || s.error || null };
    },
  },
  voice: {
    setProvider: (p) => tengine.get().setProvider('voice', p),
    // The manager picks the first GPT-SoVITS voice and loads it; with none
    // installed it reports pending.
    selfTest: () => audioEngine.voiceSelfTest(),
  },
  llm: {
    setProvider: (p) => tengine.get().setProvider('llm', p),
    // The manager picks the default pack and loads it on the GPU for a
    // timed generation; with no model installed it reports pending.
    selfTest: () => llmManager.selfTest(),
  },
  'llm-vision': {
    setProvider: (p) => tengine.get().setProvider('llm-vision', p),
    // Same shape for the vision pack: the fixed image on the GPU, timed.
    selfTest: () => llmManager.visionSelfTest(),
  },
  'llm-asr': {
    setProvider: (p) => tengine.get().setProvider('llm-asr', p),
    // Before the others and on its own, unloaded again unless a listen
    // session holds it, so the three models never share VRAM here
    // (docs/T-ENGINE.md §6).
    solo: true,
    // And for the speech pack: the fixed sentence on the GPU, read back.
    selfTest: async () => {
      const held = !!llmManager.asrStatus().resident;
      const r = await llmManager.asrSelfTest();
      if (!held) await llmManager.unloadAsr('self-test');
      return r;
    },
  },
};

function register(ctx) {
  const { store } = ctx;
  // Last self-test per engine, for the page's live backend column.
  const last = {}; // id -> { ok, provider, fallback, at }

  const enabled = () => store.get(KEY, false) === true;

  function applyProvider(provider) {
    for (const engine of GPU_ENGINES) {
      if (engine.gpu && DRIVERS[engine.id]) DRIVERS[engine.id].setProvider(provider);
    }
  }

  applyProvider(enabled() ? GPU_PROVIDER : 'cpu');

  function snapshot() {
    return {
      enabled: enabled(),
      supported: process.platform === 'win32',
      provider: GPU_PROVIDER,
      engines: GPU_ENGINES.map((e) => ({
        id: e.id,
        shownAs: e.shownAs || e.id,
        gpu: e.gpu,
        backend: e.backend || GPU_PROVIDER,
        reason: e.reason || null,
        // Live state: a self-test result when there is one, else what the
        // switch implies. Engines that never take the GPU are always cpu.
        state: e.gpu ? (last[e.id] || { provider: enabled() ? GPU_PROVIDER : 'cpu', fallback: null, pending: enabled() }) : { provider: 'cpu' },
      })),
    };
  }

  // Any value under the key is the user's own answer, a failed try included.
  ipcMain.handle(CHANNELS.GPU.STATUS, async () => ({
    ...snapshot(),
    offer: gpuOffer({ decided: store.get(KEY) !== undefined, llm: llmManager.status() }),
  }));

  ipcMain.handle(CHANNELS.GPU.SET_ENABLED, async (_event, on) => {
    if (!on) {
      store.set(KEY, false);
      applyProvider('cpu');
      for (const e of GPU_ENGINES) if (e.gpu) last[e.id] = { ok: true, provider: 'cpu', fallback: null, at: Date.now() };
      logger.info('GPU acceleration off');
      return { success: true, ...snapshot() };
    }

    applyProvider(GPU_PROVIDER);
    const capable = GPU_ENGINES.filter((e) => e.gpu && DRIVERS[e.id]);
    const selfTest = async (e) => {
      try {
        const r = await DRIVERS[e.id].selfTest();
        return { id: e.id, ...r };
      } catch (err) {
        return { id: e.id, ok: false, provider: 'cpu', fallback: err.message };
      }
    };
    // Solo drivers one at a time first, then the rest together.
    const results = [];
    for (const e of capable.filter((x) => DRIVERS[x.id].solo)) results.push(await selfTest(e));
    results.push(...(await Promise.all(capable.filter((x) => !DRIVERS[x.id].solo).map(selfTest))));
    let any = false;
    for (const r of results) {
      last[r.id] = { ...r, at: Date.now() };
      if (r.ok) any = true;
      else {
        // That engine runs on the CPU from here; the others are unaffected.
        DRIVERS[r.id].setProvider('cpu');
        logger.warn(`GPU self-test failed for ${r.id}, staying on CPU: ${r.fallback}`);
      }
    }
    store.set(KEY, any);
    logger.info(any ? `GPU acceleration on (${results.filter((r) => r.ok).map((r) => r.id).join(', ')})` : 'GPU acceleration unavailable on every engine');
    return { success: any, ...snapshot() };
  });

  logger.info('GPU IPC handlers registered');
}

module.exports = register;
