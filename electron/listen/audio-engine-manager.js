// Listen session and neural voice on top of T-Engine's audio host
// (tengine/engines/audio.js), plus the status relay to the floating window.
// Process ownership, load timers, exit classification and the voice self-test
// are the adapter's; this file keeps session semantics (source, language,
// tier, one-shot restart, TTS-only idle). Rules and pitfalls:
// docs/design/listen.md §1 and §6.

const path = require('path');
const fs = require('fs');
const { app } = require('electron');
const { CHANNELS, PRIVACY_MODES } = require('../shared/channels');
const { locateAsrModels } = require('./asr-models');
const { listVoicePacks, listBasePacks } = require('../tts/tts-models');
const { modelDir, modelDirs } = require('../packs/model-root');
const { dataDir } = require('../platform/data-root');
const { createListenAutosave } = require('./listen-autosave');
const { createListenTranslator } = require('./listen-translator');
const { splitFinal } = require('./final-split');
const tengine = require('../tengine');
const llmManager = require('../llm/llm-manager');
const logger = require('../platform/logger')('AudioEngine');

const STOP_GRACE_MS = 3000;
const SEEK_TIMEOUT_MS = 3000;
const TTS_SPAWN_TIMEOUT_MS = 30000;
const TTS_IDLE_MS = 60000;
const TTS_UNLOAD_WAIT_MS = 5000;
// Session logs kept on disk, oldest pruned first.
const MAX_PROBE_LOGS = 3;
// How long the floating window shows that the high tier has no model.
const HQ_NOTICE_MS = 8000;

let deps = null; // { store, getWindow }
let audio = null; // T-Engine's audio host adapter
let unsubMessages = null;
let unsubEvents = null;
let childState = 'idle'; // ASR session: idle | starting | running | stopping
let restartedOnce = false;
let killTimer = null;
let privacyUnsub = null;
let sessionLanguage = ''; // SenseVoice hint from the host window ('' = auto)
// Which sound the session listens to: whole system, one program's process
// tree, or everything except it.
let sessionSource = { mode: 'system', pid: 0 };
// High tier chosen without a usable speech model: told once when listening starts.
let hqNoticePending = false;
let hqNoticeTimer = null;
let lastStatus = null;

// TTS state. ttsOnly: the process exists for TTS alone (no session ever
// started in it, or the session ended and TTS kept it alive).
let ttsOnly = false;
const ttsRequests = new Map(); // id -> { sender }
let ttsIdleTimer = null;
let ttsUnloadWaiters = [];
let spawnWaiters = []; // TTS callers waiting for a fresh process to say 'ready'
// stopSessionAndWait needs the process gone (pack swap); TTS must not keep it.
let exitRequested = false;
// Mute gate: webContents ids currently playing TTS; on while non-empty.
const ttsPlayingSenders = new Set();
// Translation + transcript of the running session (listen-translator.js);
// the stack call is wired in by the IPC layer once the stack exists.
let translator = null;
let translateStreamHook = null;
let detectLanguageHook = null;
let autosaveStore = null;
// Who the running session reports to: the host window, or a companion sink
// (companion/ — an object with any of status / segment / partial /
// translation / autosaved / level). A window start arriving during a
// companion session stops it and waits here until the worker is gone.
let sessionSink = null;
let sessionOwner = null; // 'window' | 'companion' | null
let pendingStart = null;
// A session's last stop reason rides on its 'stopped' status. Translations
// that settle after a companion session ended (the translator waits for them,
// listen-translator.js) still reach its sink for a moment: ids never repeat,
// so anything up to the session's last final is hers.
let stopReason = null;
let sinkMaxId = -1;
let retired = null; // { sink, maxId, until }
const RETIRED_SINK_MS = 5000;
// asr-seek requests in the order sent, answered in that order by the worker
// (a timed-out one stays until its answer); the translation context breaks
// at the first final from each seek's atS on.
let seekWaiters = [];
let seekBreaks = [];

const SINK_METHODS = {
  [CHANNELS.AUDIO_ENGINE.STATUS]: 'status',
  [CHANNELS.AUDIO_ENGINE.SEGMENT]: 'segment',
  [CHANNELS.AUDIO_ENGINE.PARTIAL]: 'partial',
  [CHANNELS.AUDIO_ENGINE.TRANSLATION]: 'translation',
  [CHANNELS.AUDIO_ENGINE.AUTOSAVED]: 'autosaved',
  [CHANNELS.AUDIO_ENGINE.LEVEL]: 'level',
};

function adapter() {
  return (audio ||= tengine.get().get('audio'));
}

// GPT-SoVITS voices run in T-Engine's voice host, not in the audio worker.
const VOICE_HOST_ENGINES = new Set(['gpt-sovits']);
const voiceHost = () => tengine.get().get('voice');
const voiceRequests = new Map(); // id -> { sender }

function init(d) {
  deps = d;
  const a = adapter();
  // The smoke harness re-inits with other deps; never stack subscriptions.
  if (unsubMessages) unsubMessages();
  if (unsubEvents) unsubEvents();
  unsubMessages = a.subscribe(onWorkerMessage);
  unsubEvents = tengine.get().on(onEngineEvent);
  // The GPU switch persists in the store; the worker reads it at spawn.
  a.setProvider(d.store?.get?.('settings.gpu.enabled') === true ? 'webgpu' : 'cpu');
  autosaveStore = createListenAutosave({ dir: dataDir('listen') });
  translator = createListenTranslator({
    translateStream: (...args) => translateStreamHook(...args),
    detectLanguage: (...args) => (detectLanguageHook ? detectLanguageHook(...args) : null),
    enabled: () => !!translateStreamHook,
    uiLang: () => (deps.store.get('settings.interface.language') === 'en' ? 'en' : 'zh'),
    // Secure mode writes nothing; the user's switch is honoured here.
    autosave: async (content, sourceName) => {
      if (isSecure()) return null;
      if (deps.store.get('settings.listen.autosave', true) === false) return null;
      const filePath = autosaveStore.save(content, sourceName);
      logger.info(`subtitles saved: ${filePath}`);
      return filePath;
    },
    emit: (kind, payload) => sendToWindow(kind === 'translation' ? CHANNELS.AUDIO_ENGINE.TRANSLATION : CHANNELS.AUDIO_ENGINE.AUTOSAVED, payload),
    logger,
  });
}

// The IPC layer owns the translation stack; it hands the main-process
// stream call in once both exist.
function configureTranslation({ translateStream, detectLanguage } = {}) {
  translateStreamHook = typeof translateStream === 'function' ? translateStream : null;
  detectLanguageHook = typeof detectLanguage === 'function' ? detectLanguage : null;
}

function setTargetLang(lang) {
  translator?.setTarget(lang);
}

function listenDir() {
  return autosaveStore ? autosaveStore.dir : dataDir('listen');
}

// The session's transcript is filed when the session ends, however it
// ends; the translator ignores a second call.
function endTranscript(reason) {
  translator?.endSession(reason).catch((e) => logger.warn(`transcript end failed: ${e.message}`));
}

// Where a download lands; reads go through findModels() over every root.
function modelsBaseDir() {
  return modelDir('asr-models');
}

// First root that holds a complete model set wins.
function findModels() {
  for (const dir of modelDirs('asr-models')) {
    const found = locateAsrModels(dir);
    if (found) return found;
  }
  return null;
}

function isAvailable() {
  return findModels() !== null;
}

// The high-accuracy tier needs a speech pack in the model folder; T-Engine's
// speech host runs it on whatever the GPU switch says.
function hqUsable() {
  try {
    return llmManager.asrStatus().usable === true;
  } catch {
    return false; // model manager not initialised
  }
}

function isSecure() {
  return deps.store.get('privacyMode', PRIVACY_MODES.STANDARD) === PRIVACY_MODES.SECURE;
}

function hostWindow() {
  const win = deps.getWindow?.();
  return win && !win.isDestroyed() ? win : null;
}

function sendToWindow(channel, payload) {
  if (channel === CHANNELS.AUDIO_ENGINE.TRANSLATION && retired && payload && payload.id <= retired.maxId) {
    if (Date.now() < retired.until && typeof retired.sink.translation === 'function') retired.sink.translation(payload);
    return;
  }
  if (sessionSink) {
    if (channel === CHANNELS.AUDIO_ENGINE.SEGMENT && payload && payload.id > sinkMaxId) sinkMaxId = payload.id;
    const method = SINK_METHODS[channel];
    if (method && typeof sessionSink[method] === 'function') {
      if (channel === CHANNELS.AUDIO_ENGINE.STATUS) sessionSink.status(payload.state, payload.detail);
      else sessionSink[method](payload);
    }
    return;
  }
  const win = hostWindow();
  if (win) win.webContents.send(channel, payload);
}

// The session is over and its last status delivered: drop the sink, then
// start the session that was waiting for the worker to go.
function finishSession() {
  if (sessionSink) retired = { sink: sessionSink, maxId: sinkMaxId, until: Date.now() + RETIRED_SINK_MS };
  sessionSink = null;
  sessionOwner = null;
  sinkMaxId = -1;
  const next = pendingStart;
  pendingStart = null;
  if (next) startSession(next);
}

function sendStatus(state, detail) {
  logger.debug(`status: ${state}${detail ? ` (${detail})` : ''}`);
  lastStatus = state;
  sendToWindow(CHANNELS.AUDIO_ENGINE.STATUS, { state, detail });
}

// The session's first 'listening', followed by the missing-model notice when
// one is due; the notice gives way to 'listening' unless something replaced it.
function sendListening() {
  sendStatus('listening');
  if (!hqNoticePending) return;
  hqNoticePending = false;
  sendStatus('hint-hq-missing');
  clearTimeout(hqNoticeTimer);
  hqNoticeTimer = setTimeout(() => {
    hqNoticeTimer = null;
    if (lastStatus === 'hint-hq-missing') sendStatus('listening');
  }, HQ_NOTICE_MS);
}

function getInfo() {
  const models = findModels();
  return {
    modelName: models ? models.modelName : null,
    streamingPresent: !!models?.streaming,
    hqPresent: hqUsable(),
    modelsDir: modelsBaseDir(),      // where a new download lands
    activeDir: models?.baseDir || null, // where the live set actually sits
    secureBlocked: false, // kept for the renderer's shape
    running: childState === 'running' || childState === 'starting',
    owner: sessionOwner,
  };
}

// options.owner 'companion' with options.sink: the session reports to the
// sink instead of the host window and files no transcript. Returns
// One start waits at a time; a companion start displaced by a later one is
// told it ended before it began.
function queueStart(next) {
  if (pendingStart?.owner === 'companion' && pendingStart !== next) pendingStart.sink?.status?.('stopped', 'preempted');
  pendingStart = next;
}

// { ok } / { ok, queued } / { ok: false, busy | error }.
function startSession(options = {}) {
  const owner = options.owner === 'companion' && options.sink ? 'companion' : 'window';
  if (childState !== 'idle') {
    // The user's own listen session wins: the companion one is stopped and
    // this start waits for the worker to go.
    if (owner === 'window' && sessionOwner === 'companion') {
      logger.info('preempting the companion session for the window');
      queueStart({ ...options, owner });
      stopSession('preempted');
      return { ok: true, queued: true };
    }
    // The companion reopening right after it closed (a seek): its start
    // waits for the worker to go, like the window's.
    if (owner === 'companion' && sessionOwner === 'companion' && childState === 'stopping') {
      queueStart({ ...options, owner });
      return { ok: true, queued: true };
    }
    logger.warn(`start ignored in state ${childState} (owner ${sessionOwner})`);
    return { ok: false, busy: sessionOwner || 'window' };
  }
  pendingStart = null;
  sessionOwner = owner;
  sessionSink = owner === 'companion' ? options.sink : null;
  sinkMaxId = -1;
  stopReason = null;
  failSeeks('stopped');
  // Each user-initiated session gets its own one-shot crash restart.
  restartedOnce = false;
  sessionLanguage = typeof options.language === 'string' ? options.language : '';
  sessionSource = normalizeSource(options.source);
  const models = findModels();
  if (!models) {
    sendStatus('no-model');
    finishSession();
    return { ok: false, error: 'no-model' };
  }
  // A closing host window force-stops the session (stale firings are no-ops).
  if (owner === 'window') hostWindow()?.once('closed', () => stopSession('window-closed'));
  // A TTS-only process has no ASR paths: a session gets a fresh one.
  if (adapter().running()) discardWorker('listen-start');
  translator?.beginSession({ targetLang: options.targetLang, sourceName: options.source?.name, autosave: owner !== 'companion' });
  spawnWorker(models);

  // A mid-session switch to SECURE keeps the session but closes its log.
  privacyUnsub = deps.store.onDidChange('privacyMode', (mode) => {
    if (mode === PRIVACY_MODES.SECURE && adapter().running()) {
      logger.info('privacy switched to secure — closing the session log');
      try {
        adapter().post({ type: 'log-close' });
      } catch {
        // process gone
      }
    }
  });
  return { ok: true };
}

// Narrows the renderer-supplied source to the shapes the worker accepts;
// 'off' opens no audio client (the caller feeds PCM itself).
function normalizeSource(source) {
  const mode = source && ['system', 'include', 'exclude', 'off'].includes(source.mode) ? source.mode : 'system';
  const pid = Number.isInteger(source?.pid) && source.pid > 0 ? source.pid : 0;
  if (mode === 'off') return { mode: 'off', pid: 0 };
  return mode === 'system' || !pid ? { mode: 'system', pid: 0 } : { mode, pid };
}

function sessionLogPath() {
  const logsDir = dataDir('logs');
  try {
    fs.mkdirSync(logsDir, { recursive: true });
  } catch {
    // appendable dir already exists in every normal run
  }
  // Timestamp-named files sort chronologically: prune the oldest past the cap.
  try {
    const old = fs
      .readdirSync(logsDir)
      .filter((f) => f.startsWith('audio-probe-') && f.endsWith('.jsonl'))
      .sort();
    while (old.length >= MAX_PROBE_LOGS) {
      fs.unlinkSync(path.join(logsDir, old.shift()));
    }
  } catch {
    // pruning is best-effort
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return path.join(logsDir, `audio-probe-${stamp}.jsonl`);
}

// The worker's init message; models = null describes a TTS-only process.
function initPayload(models, remoteHq) {
  return {
    models: {
      asr: models
        ? {
            modelPath: models.modelPath,
            tokensPath: models.tokensPath,
            vadPath: models.vadPath,
            streaming: models.streaming, // optional draft engine
            remoteHq, // finals from the speech host (transcribeForWorker)
            language: sessionLanguage,
          }
        : null,
    },
    // Secure mode writes no session log at all; text only by opt-in.
    logPath: models && !isSecure() ? sessionLogPath() : null,
    logText: !isSecure() && process.env.TT_LISTEN_LOG_TEXT === '1',
    meta: {
      appVersion: app.getVersion(),
      electron: process.versions.electron,
      model: models ? models.modelName : 'tts-only',
      privacyMode: deps.store.get('privacyMode', PRIVACY_MODES.STANDARD),
    },
  };
}

// models = null spawns a TTS-only process; the ASR state machine stays idle.
function spawnWorker(models) {
  ttsOnly = !models;
  exitRequested = false;
  if (models) {
    childState = 'starting';
    sendStatus('loading');
  }
  const highTier = !!models && deps.store.get('settings.listen.tier') === 'high';
  const remoteHq = highTier && hqUsable();
  hqNoticePending = highTier && !remoteHq;
  clearTimeout(hqNoticeTimer);
  if (hqNoticePending) logger.info('high tier chosen but no usable speech model: standard finals this session');
  adapter()
    .spawn({ init: initPayload(models, remoteHq) })
    .catch((e) => logger.error(`worker spawn failed: ${e.message}`));
  // The adapter's load timer turns a silent load into an engine-dead verdict.
  if (models) adapter().startAsr(sessionLanguage);
  // The speech model loads alongside the worker.
  if (remoteHq) llmManager.ensureAsrLoaded().catch((e) => logger.warn(`speech model preload failed: ${e.code || e.message}`));
}

// High-accuracy finals on their way: worker id -> the host request's cancel,
// or null until the request exists; hq-cancel and the end of the worker
// withdraw them.
const hqPending = new Map();

// A high-accuracy final: the worker's segment goes to the speech host and the
// answer back to the worker, which carries on as with its own finals. Audio
// and text pass through in memory; only a failure code is logged.
function transcribeForWorker({ id, samples }) {
  hqPending.set(id, null);
  llmManager
    .transcribe({ pcm: samples })
    .then((g) => {
      if (!hqPending.has(id)) g.cancel();
      else hqPending.set(id, g.cancel);
      return g.promise;
    })
    .then((r) => (r.stop === 'cancel' || r.stop === 'stall' || r.stop === 'error' ? { ok: false, code: r.stop } : { ok: true, text: r.transcript || '' }))
    .catch((e) => ({ ok: false, code: e.code || 'LLM_FAILED' }))
    .then((reply) => {
      const wanted = hqPending.has(id);
      hqPending.delete(id);
      if (!wanted) return;
      if (!reply.ok) logger.warn(`high-accuracy final fell back to the standard engine: ${reply.code}`);
      try {
        if (adapter().running()) adapter().post({ type: 'hq-result', id, ...reply });
      } catch {
        // worker gone; its session is over
      }
    });
}

function cancelHq(id) {
  const cancel = hqPending.get(id);
  hqPending.delete(id);
  if (cancel) cancel();
}

function cancelAllHq() {
  for (const id of [...hqPending.keys()]) cancelHq(id);
}

// Engine-level verdicts from T-Engine; the session policy answers them here.
function onEngineEvent(evt) {
  if (evt.engine !== 'audio') return;
  if (evt.kind === 'exit') onWorkerExit(evt);
  else if (evt.kind === 'timeout' && evt.phase === 'model-load') sendStatus('engine-dead', 'ready-timeout');
}

function onWorkerMessage(msg) {
  if (!msg || !msg.type) return;
  switch (msg.type) {
    case 'ready':
      // init acknowledged; asr-ready is the real gate for sessions.
      drainSpawnWaiters(true);
      break;
    case 'asr-ready':
      childState = 'running';
      logger.info(`worker ready in ${msg.loadMs}ms`);
      // A session started mid-utterance inherits the gate.
      if (ttsPlayingSenders.size > 0) adapter().post({ type: 'tts-gate', on: true });
      // Capture starts only after the models are loaded.
      if (sessionSource.mode === 'off') sendListening();
      else {
        sendStatus('connecting');
        adapter().post({ type: 'capture-start', ...sessionSource });
      }
      break;
    case 'capture-started':
      logger.info(`capture started (${msg.mode})`);
      sendListening();
      break;
    case 'capture-error':
      logger.error(`capture failed: ${msg.message}`);
      sendStatus('capture-error', msg.message);
      stopSession('capture-error');
      break;
    case 'capture-event':
      // The native layer rebuilds the stream itself; this mirrors it into the UI.
      if (msg.kind === 'device-reacquired') sendStatus('listening');
      else if (msg.kind === 'device-lost' || msg.kind === 'reacquire-failed') sendStatus(msg.kind);
      else if (msg.kind === 'source-gone') {
        // The chosen program exited: fall back to whole-system capture in place.
        sessionSource = { mode: 'system', pid: 0 };
        sendStatus('source-gone', msg.detail);
        adapter().post({ type: 'capture-start', ...sessionSource });
      }
      break;
    case 'level':
      sendToWindow(CHANNELS.AUDIO_ENGINE.LEVEL, msg.value);
      break;
    case 'segment':
      if (seekBreaks.length && msg.rec && msg.rec.segStartS >= seekBreaks[0]) {
        while (seekBreaks.length && msg.rec.segStartS >= seekBreaks[0]) seekBreaks.shift();
        translator?.markBreak();
      }
      // Companion finals go out as caption-sized pieces. The translator numbers
      // each; the translation follows on its own channel.
      for (const rec of sessionOwner === 'companion' && msg.rec ? splitFinal(msg.rec, msg.marks) : [msg.rec]) {
        sendToWindow(CHANNELS.AUDIO_ENGINE.SEGMENT, translator ? translator.onSegment(rec) : rec);
      }
      break;
    case 'asr-seeked':
      if (Number.isFinite(msg.atS)) seekBreaks.push(msg.atS);
      answerSeek({ ok: true, atS: msg.atS });
      break;
    case 'asr-seek-failed':
      answerSeek({ ok: false, error: msg.reason || 'failed' });
      break;
    case 'partial':
      sendToWindow(CHANNELS.AUDIO_ENGINE.PARTIAL, msg.text);
      break;
    case 'hq-transcribe':
      transcribeForWorker(msg);
      break;
    case 'hq-cancel':
      cancelHq(msg.id);
      break;
    case 'hint':
      sendStatus(msg.kind ? `hint-${msg.kind}` : 'listening');
      break;
    case 'metrics':
      sendToWindow(CHANNELS.AUDIO_ENGINE.STATUS, { state: 'metrics', detail: msg.rec });
      break;
    case 'asr-stopped':
      // Session flushed: release the recognizer now, then keep the process
      // for TTS or take it down.
      clearTimeout(killTimer);
      endTranscript('stopped');
      if (adapter().running()) {
        try {
          adapter().post({ type: 'unload', what: 'asr' });
          if (keepForTts()) {
            childState = 'idle';
            ttsOnly = true;
            unsubscribePrivacy();
            sendStatus('stopped', stopReason || undefined);
            armTtsIdle();
            finishSession();
            break;
          }
          adapter().expectExit();
          adapter().post({ type: 'shutdown' });
        } catch {
          killWorker();
        }
      }
      break;
    case 'tts-ready':
      logger.info(`voice ${msg.packId} loaded in ${msg.loadMs}ms (${msg.numSpeakers} speakers, ${msg.sampleRate} Hz, ${adapter().provider()})`);
      break;
    case 'tts-unloaded':
      drainTtsUnloadWaiters();
      break;
    case 'tts-chunk':
      sendTts(msg.id, { id: msg.id, samples: msg.samples, sampleRate: msg.sampleRate, progress: msg.progress });
      break;
    case 'tts-done':
      sendTts(msg.id, { id: msg.id, done: true, cancelled: !!msg.cancelled });
      ttsRequests.delete(msg.id);
      armTtsIdle();
      break;
    case 'tts-error':
      if (msg.id) {
        logger.warn(`tts ${msg.id} failed: ${msg.message}`);
        sendTts(msg.id, { id: msg.id, error: msg.message });
        ttsRequests.delete(msg.id);
        armTtsIdle();
      } else {
        // A load failure (no request id); the adapter already told the awaiter.
        logger.error(`voice ${msg.packId || '?'} load failed: ${msg.message}`);
      }
      break;
    case 'fatal':
      logger.error(`worker fatal: ${msg.message}`);
      break;
    default:
      break;
  }
}

function onWorkerExit({ code, everReady }) {
  clearTimeout(killTimer);
  clearTimeout(ttsIdleTimer);
  failSeeks('stopped');
  const wasStopping = childState === 'stopping';
  const wasTtsOnly = ttsOnly;
  childState = 'idle';
  ttsOnly = false;
  exitRequested = false;
  failTtsRequests('engine-exited');
  cancelAllHq();
  drainTtsUnloadWaiters();
  drainSpawnWaiters(false);
  unsubscribePrivacy();
  logger.info(`worker exited (code ${code}, stopping=${wasStopping}, ttsOnly=${wasTtsOnly})`);
  drainExitWaiters();

  // No session was running in it: nothing to report.
  if (wasTtsOnly) return;

  endTranscript(wasStopping ? 'stopped' : 'engine-exited');
  if (wasStopping) {
    sendStatus('stopped', stopReason || undefined);
    finishSession();
    return;
  }
  // Died before ever going ready: the models did not load, no retry.
  if (!everReady) {
    logger.error('worker died during model load — not retrying');
    sendStatus('model-load-failed');
    finishSession();
    return;
  }
  // Unexpected death mid-session: one automatic restart, then give up.
  if (!restartedOnce && (sessionSink || hostWindow())) {
    restartedOnce = true;
    sendStatus('engine-restarting');
    const models = findModels();
    if (models) {
      spawnWorker(models);
      return;
    }
  }
  sendStatus('engine-dead');
  finishSession();
}

// Inject PCM the host already has (smoke / bench replaying a wav).
function feedPcm(samples) {
  if (childState !== 'running' || !adapter().running()) return;
  adapter().post({ type: 'pcm', samples });
}

// The running session starts over from a new media position without
// reloading: { ok, atS } with atS the worker's session seconds at the cut,
// or { ok: false, error: 'not-ready' | 'timeout' | 'stopped' | <worker's reason> }.
function seekSession() {
  if (childState !== 'running' || !adapter().running()) return Promise.resolve({ ok: false, error: 'not-ready' });
  return new Promise((resolve) => {
    const w = { done: false, timer: null };
    w.settle = (r) => {
      if (w.done) return;
      w.done = true;
      clearTimeout(w.timer);
      resolve(r);
    };
    w.timer = setTimeout(() => w.settle({ ok: false, error: 'timeout' }), SEEK_TIMEOUT_MS);
    seekWaiters.push(w);
    try {
      adapter().post({ type: 'asr-seek' });
    } catch {
      seekWaiters = seekWaiters.filter((x) => x !== w);
      w.settle({ ok: false, error: 'not-ready' });
    }
  });
}

function answerSeek(r) {
  const w = seekWaiters.shift();
  if (w) w.settle(r);
}

function failSeeks(error) {
  const waiters = seekWaiters;
  seekWaiters = [];
  seekBreaks = [];
  for (const w of waiters) w.settle({ ok: false, error });
}

// Pack install / removal waits here until the worker is really gone.
let exitWaiters = [];

function drainExitWaiters() {
  const waiters = exitWaiters;
  exitWaiters = [];
  for (const done of waiters) done();
}

// Stops and resolves only once the worker process has exited (pack swaps
// need the model files closed).
function stopSessionAndWait(reason, timeoutMs = STOP_GRACE_MS + 2000) {
  if (!adapter().running()) {
    stopSession(reason);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      logger.warn('worker did not exit in time — killing before pack swap');
      killWorker();
      resolve();
    }, timeoutMs);
    exitWaiters.push(() => {
      clearTimeout(timer);
      resolve();
    });
    exitRequested = true;
    if (childState === 'idle') {
      // TTS-only process: nothing to flush, just take it down.
      shutdownWorker();
      return;
    }
    stopSession(reason);
  });
}

// from 'window': the floating window's own stop, which must not end a
// companion session it never started.
function stopSession(reason, { from = null } = {}) {
  if (from === 'window' && sessionOwner === 'companion') return;
  stopReason = reason;
  unsubscribePrivacy();
  if (!adapter().running()) {
    childState = 'idle';
    return;
  }
  // 'idle' with a live child is a TTS-only process: no session to stop.
  if (childState === 'stopping' || childState === 'idle') return;
  logger.info(`stopping session (${reason})`);
  childState = 'stopping';
  failSeeks('stopped');
  try {
    adapter().stopAsr();
    adapter().post({ type: 'asr-stop' });
  } catch {
    killWorker();
    return;
  }
  killTimer = setTimeout(() => {
    logger.warn('worker stop grace expired — killing');
    killWorker();
  }, STOP_GRACE_MS);
}

function shutdownWorker() {
  if (!adapter().running()) return;
  try {
    adapter().post({ type: 'unload', what: 'tts' });
    adapter().expectExit();
    adapter().post({ type: 'shutdown' });
  } catch {
    killWorker();
    return;
  }
  killTimer = setTimeout(() => {
    logger.warn('worker shutdown grace expired — killing');
    killWorker();
  }, STOP_GRACE_MS);
}

function killWorker() {
  clearTimeout(killTimer);
  adapter().kill();
}

// Drops a TTS-only process without onWorkerExit's session bookkeeping.
function discardWorker(reason) {
  if (!adapter().running()) return;
  logger.info(`discarding tts-only worker (${reason})`);
  clearTimeout(ttsIdleTimer);
  ttsOnly = false;
  failTtsRequests('engine-replaced');
  drainTtsUnloadWaiters();
  drainSpawnWaiters(false);
  adapter().discard(reason);
}

function unsubscribePrivacy() {
  if (privacyUnsub) {
    privacyUnsub();
    privacyUnsub = null;
  }
}

// ===== TTS =====

function keepForTts() {
  return !exitRequested && (!!adapter().ttsLoadedPack() || ttsRequests.size > 0);
}

function voicePacks() {
  return listVoicePacks(modelDirs('tts-models'));
}

function packSummary(pack) {
  return {
    id: pack.id,
    version: pack.version,
    model: pack.model,
    engine: pack.engine,
    sampleRate: pack.sampleRate,
    languages: pack.languages,
    voiceGroups: pack.voiceGroups,
    featured: pack.featured,
    preferMixed: pack.preferMixed,
  };
}

function getTtsStatus() {
  const packs = voicePacks();
  return {
    available: packs.length > 0,
    packs: packs.map(packSummary),
    loaded: adapter().ttsLoadedPack(),
    packsDir: modelDir('tts-models'),
    provider: adapter().provider(),
    providerNote: adapter().providerNote(),
  };
}

// Flat voice list for the picker: one entry per speaker id, numbered within
// its language+gender group. Names are the renderer's job (i18n).
function getTtsVoices() {
  const voices = [];
  for (const pack of voicePacks()) {
    const counters = new Map();
    for (const group of pack.voiceGroups) {
      const from = Number.isInteger(group.from) ? group.from : 0;
      const to = Number.isInteger(group.to) ? group.to : from;
      for (let sid = from; sid <= to; sid++) {
        const key = `${group.lang}:${group.gender}`;
        const n = (counters.get(key) || 0) + 1;
        counters.set(key, n);
        voices.push({
          id: `${pack.id}:${sid}`,
          packId: pack.id,
          engine: pack.engine,
          label: typeof group.label === 'string' ? group.label : '',
          // Whether the speed setting reaches this voice.
          speed: !VOICE_HOST_ENGINES.has(pack.engine),
          sid,
          lang: group.lang || pack.languages[0] || '',
          gender: group.gender || '',
          n,
          featured: pack.featured.includes(sid),
          preferMixed: pack.preferMixed,
          languages: pack.languages,
        });
      }
    }
  }
  return voices;
}

function ensureTtsWorker() {
  if (adapter().running()) return Promise.resolve(true);
  spawnWorker(null);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('tts-worker-timeout')), TTS_SPAWN_TIMEOUT_MS);
    spawnWaiters.push((ok) => {
      clearTimeout(timer);
      if (ok) resolve(true);
      else reject(new Error('tts-worker-died'));
    });
  });
}

function drainSpawnWaiters(ok) {
  const waiters = spawnWaiters;
  spawnWaiters = [];
  for (const done of waiters) done(ok);
}

function sendTts(id, payload) {
  const req = ttsRequests.get(id) || voiceRequests.get(id);
  if (!req) return;
  try {
    if (!req.sender.isDestroyed()) req.sender.send(CHANNELS.AUDIO_ENGINE.TTS_CHUNK, payload);
  } catch {
    // window went away mid-utterance
  }
}

function failTtsRequests(message) {
  for (const id of [...ttsRequests.keys()]) {
    sendTts(id, { id, error: message });
  }
  ttsRequests.clear();
}

// Synthesizes one utterance; audio streams to `sender` on TTS_CHUNK as
// {id, samples, sampleRate} then {id, done}. Resolves once queued in the worker.
async function ttsGenerate({ id, text, packId, sid, speed }, sender) {
  const pack = voicePacks().find((p) => p.id === packId);
  if (!pack) return { success: false, error: 'pack-not-installed' };
  if (!sender || sender.isDestroyed()) return { success: false, error: 'no-sender' };
  if (VOICE_HOST_ENGINES.has(pack.engine)) return voiceGenerate({ id, text, pack }, sender);

  clearTimeout(ttsIdleTimer);
  ttsRequests.set(id, { sender });
  try {
    await ensureTtsWorker();
  } catch (e) {
    ttsRequests.delete(id);
    return { success: false, error: e.message };
  }
  try {
    adapter().post({
      type: 'tts-generate',
      id,
      text,
      sid,
      speed,
      pack: ttsPackPayload(pack),
    });
  } catch (e) {
    ttsRequests.delete(id);
    return { success: false, error: e.message };
  }
  return { success: true };
}

// What the worker needs to load a voice, plus one warm-up line per language.
function ttsPackPayload(pack) {
  const warmup = [];
  for (const lang of pack.languages || []) {
    const group = (pack.voiceGroups || []).find((g) => g.lang === lang);
    const text = lang === 'zh' ? '好。' : 'Hi.';
    warmup.push({ sid: group && Number.isInteger(group.from) ? group.from : 0, text });
  }
  return { id: pack.id, engine: pack.engine, paths: pack.paths, speedScale: pack.speedScale, warmup };
}

// What the voice host needs: the base pack's shared models and the voice's own files.
function voicePackPayload(pack) {
  const { bert, g2pw, frontend } = pack.base.paths;
  const { enc, fsdec, sdec, vits, ref, spec, sv, refBert } = pack.paths;
  const voice = { enc, fsdec, sdec, vits, ref, spec, sv, ...(refBert ? { refBert } : {}) };
  return { id: pack.id, base: { ids: pack.base.ids, bert, g2pw, frontend }, voice };
}

// Same TTS_CHUNK stream as the worker path; resolves once the request is handed over.
function voiceGenerate({ id, text, pack }, sender) {
  voiceRequests.set(id, { sender });
  voiceHost()
    .generate({ ttsId: id, text, pack: voicePackPayload(pack) }, (c) => sendTts(id, { id, ...c }))
    .then((r) => sendTts(id, { id, done: true, cancelled: !!r?.cancelled }))
    .catch((e) => {
      logger.warn(`tts ${id} failed in the voice host: ${e.message}`);
      sendTts(id, { id, error: e.message });
    })
    .finally(() => voiceRequests.delete(id));
  return { success: true };
}

function ttsCancel(id) {
  if (voiceRequests.has(id)) {
    voiceHost().cancel(id);
    return;
  }
  if (!adapter().running() || !ttsRequests.has(id)) return;
  try {
    adapter().post({ type: 'tts-cancel', id });
  } catch {
    // process gone — exit handler fails the request
  }
}

// Mute gate, keyed by the reporting webContents so windows do not unmute each other.
function setTtsPlaying(senderId, on) {
  const before = ttsPlayingSenders.size > 0;
  if (on) ttsPlayingSenders.add(senderId);
  else ttsPlayingSenders.delete(senderId);
  const after = ttsPlayingSenders.size > 0;
  if (before === after) return;
  logger.debug(`tts gate ${after ? 'on' : 'off'}`);
  if (adapter().running() && childState === 'running') {
    try {
      adapter().post({ type: 'tts-gate', on: after });
    } catch {
      // process gone
    }
  }
  sendToWindow(CHANNELS.AUDIO_ENGINE.TTS_GATE, { on: after });
}

function armTtsIdle() {
  clearTimeout(ttsIdleTimer);
  if (!adapter().running() || !adapter().ttsLoadedPack() || ttsRequests.size > 0) return;
  ttsIdleTimer = setTimeout(onTtsIdle, TTS_IDLE_MS);
}

function onTtsIdle() {
  ttsIdleTimer = null;
  if (!adapter().running() || ttsRequests.size > 0) return;
  // Inside a listen session the voice rides along; on screen, keep it warm.
  if (childState !== 'idle') return;
  const win = hostWindow();
  if (win && win.isVisible()) {
    armTtsIdle();
    return;
  }
  logger.info('tts idle — unloading voice and exiting');
  shutdownWorker();
}

// Releases the voice pack files before a pack swap / removal: a TTS-only
// process exits, inside a session only the voice is unloaded and acked.
// A voice-host pack (or its base) takes the whole voice host down.
function unloadTtsAndWait(packId) {
  const voiceHostPack = listBasePacks(modelDirs('tts-models')).has(packId)
    || voicePacks().some((p) => p.id === packId && VOICE_HOST_ENGINES.has(p.engine));
  if (voiceHostPack) return voiceHost().stopAndWait(TTS_UNLOAD_WAIT_MS);
  if (!adapter().running() || (!adapter().ttsLoadedPack() && ttsRequests.size === 0)) return Promise.resolve();
  logger.info(`releasing voice before pack swap (${packId})`);
  clearTimeout(ttsIdleTimer);
  if (childState === 'idle') {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        killWorker();
        resolve();
      }, TTS_UNLOAD_WAIT_MS);
      exitWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
      exitRequested = true;
      shutdownWorker();
    });
  }
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, TTS_UNLOAD_WAIT_MS);
    ttsUnloadWaiters.push(() => {
      clearTimeout(timer);
      resolve();
    });
    try {
      adapter().post({ type: 'unload', what: 'tts' });
    } catch {
      drainTtsUnloadWaiters();
    }
  });
}

function drainTtsUnloadWaiters() {
  const waiters = ttsUnloadWaiters;
  ttsUnloadWaiters = [];
  for (const done of waiters) done();
}

// 'cpu' | 'webgpu'; the worker rebuilds the voice on the next request.
function setTtsProvider(provider) {
  adapter().setProvider(provider);
}

// Loads a voice on the current provider and reports the adapter's verdict;
// the GPU switch turns on only without a fallback note.
async function ttsSelfTest() {
  const packs = voicePacks().filter((p) => !VOICE_HOST_ENGINES.has(p.engine));
  if (!packs.length) return { ok: false, provider: adapter().provider(), fallback: null, error: 'no-pack' };
  const pack = packs.find((p) => p.engine === 'kokoro') || packs[0];
  clearTimeout(ttsIdleTimer);
  try {
    await ensureTtsWorker();
    return await adapter().health({ pack: ttsPackPayload(pack) });
  } catch (e) {
    return { ok: false, provider: adapter().provider(), fallback: adapter().providerNote(), error: e.message, packId: pack.id };
  } finally {
    armTtsIdle();
  }
}

// The voice host's GPU self-test: loads the first GPT-SoVITS voice on the
// current provider; with none installed it reports pending.
async function voiceSelfTest() {
  const pack = voicePacks().find((p) => VOICE_HOST_ENGINES.has(p.engine));
  if (!pack) return { ok: true, provider: 'cpu', fallback: null, pending: true };
  const host = voiceHost();
  try {
    const r = await host.load(voicePackPayload(pack));
    return { ok: r.provider === host.provider() && !r.fallback, provider: r.provider, fallback: r.fallback || null };
  } catch (e) {
    return { ok: false, provider: 'cpu', fallback: e.message };
  }
}

module.exports = {
  init,
  configureTranslation,
  setTargetLang,
  listenDir,
  isAvailable,
  getInfo,
  startSession,
  stopSession,
  stopSessionAndWait,
  currentOwner: () => sessionOwner,
  feedPcm,
  seekSession,
  getTtsStatus,
  getTtsVoices,
  ttsGenerate,
  ttsCancel,
  setTtsPlaying,
  setTtsProvider,
  ttsSelfTest,
  voiceSelfTest,
  unloadTtsAndWait,
};
