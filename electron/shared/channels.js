// IPC channel constants — kills magic strings.

const CHANNELS = {
  SYSTEM: {
    MINIMIZE: 'minimize-window',
    MAXIMIZE: 'maximize-window',
    CLOSE: 'close-window',
    SHOW: 'show-window',
    OPEN_EXTERNAL: 'open-external',
    GET_PLATFORM: 'get-platform',
  },
  DIALOG: {
    OPEN: 'show-open-dialog',
    SAVE_FILE: 'save-file',   // dialog + write in one round trip
  },
  DOCUMENT: {
    // "Open with T-Translate" hand-off: renderer pulls the pending file, main
    // pushes a ready ping on second-instance.
    TAKE_PENDING_OPEN: 'document:take-pending-open',
    OPEN_FILE_READY: 'document:open-file-ready',
  },
  STORE: {
    GET: 'store-get',
    SET: 'store-set',
    DELETE: 'store-delete',
  },
  APP: {
    GET_VERSION: 'get-app-version',
    GET_PLATFORM: 'get-platform',
    CHECK_UPDATE: 'app:check-update',
    DOWNLOAD_UPDATE: 'app:download-update',
    INSTALL_UPDATE: 'app:install-update',
    SET_AUTO_LAUNCH: 'app:set-auto-launch',
    GET_AUTO_LAUNCH: 'app:get-auto-launch',
    GET_DATA_STATS: 'app:get-data-stats',
    DOWNLOAD_PROGRESS: 'update:download-progress',
    // Main asks the main window to save before quitting; it answers when done.
    QUIT_FLUSH: 'app:quit-flush',
    QUIT_FLUSH_DONE: 'app:quit-flush-done',
  },
  LOGS: {
    OPEN_DIRECTORY: 'logs:open-directory',
    // Fire-and-forget renderer log lines into the on-disk log.
    WRITE: 'logs:write',
  },
  PRIVACY: {
    SET_MODE: 'privacy:setMode',
    GET_MODE: 'privacy:getMode',
  },
  SHORTCUTS: {
    UPDATE: 'shortcuts:update',
    PAUSE: 'shortcuts:pause',
    RESUME: 'shortcuts:resume',
  },
  SCREENSHOT: {
    CAPTURE: 'capture-screen',
    SELECTION: 'screenshot-selection',
    CANCEL: 'screenshot-cancel',
    CAPTURED: 'screenshot-captured',
    CAPTURED_SILENT: 'screenshot-captured-silent', // Silent mode — no main window pop.
    CONFIG: 'screenshot-config',
    OCR_COMPLETE: 'screenshot:ocr-complete',       // OCR done — forward text to selection window for translation.
  },
  // Pinned screenshots (screenshot/pin-windows.js); main finds the pin by event.sender.
  PIN: {
    GET_INIT: 'pin:get-init', // renderer → main: { image, theme, targetLanguage, sameLanguageBehavior, ocrEngine } | null while prewarmed
    INIT: 'pin:init',         // main → prewarmed renderer: the same payload once it becomes a pin
    READY: 'pin:ready',       // renderer → main: image painted, show the window
    MOVE: 'pin:move',         // renderer → main: manual drag stream (x, y)
    SET_BOUNDS: 'pin:set-bounds', // renderer → main: zoom (x, y, width, height)
    DOCK: 'pin:dock',         // renderer → main: thumbnail { width, height } → its bounds
    UNDOCK: 'pin:undock',     // renderer → main: leaving the edge
    FRAME: 'pin:frame',       // renderer → main: one animation frame (x, y, width, height)
    SLOT: 'pin:slot',         // main → docked renderer: its new thumbnail bounds after a restack
    PEEK: 'pin:peek',         // renderer → main: (on, { width, height }) → preview or thumbnail bounds
    CLOSE: 'pin:close',       // renderer → main: { copy: 'image' | 'view' | null, rect }
    ADD_TO_HISTORY: 'pin:add-to-history', // forward a translation into the main window's history
  },
  FLOATING_WINDOW: {
    CLOSE: 'floating-window:close',
    GET_BOUNDS: 'floating-window:get-bounds',
    SET_POSITION: 'floating-window:set-position', // manual title-bar drag stream

    CAPTURE_REGION: 'floating-window:capture-region',
    SET_PASS_THROUGH: 'floating-window:set-pass-through',
    SET_OPACITY: 'floating-window:set-opacity',
    GET_SETTINGS: 'floating-window:get-settings',
    NOTIFY_SETTINGS_CHANGED: 'floating-window:notify-settings-changed',
    TRIGGER_CAPTURE: 'floating-window:trigger-capture', // global-hotkey re-capture (no focus steal)
    OPEN_MAIN_SETTINGS: 'floating-window:open-main-settings',
    GET_HISTORY: 'floating-window:get-history',
    ADD_TO_HISTORY: 'floating-window:add-to-history', // forward a translation into the main window's history
    ATTACH_AI_RESULT: 'floating-window:attach-ai-result',
    SETTINGS_CHANGED: 'floating-window:settings-changed',
    // Child pane standalone windows
    CREATE_CHILD_WINDOW: 'floating-window:create-child-window',
    CLOSE_ALL_CHILD_WINDOWS: 'floating-window:close-all-child-windows',
    // Sent by a child pane about itself
    CHILD_PANE_CLOSE: 'child-pane:close',
    CHILD_PANE_RESIZE: 'child-pane:resize',
  },
  SELECTION: {
    TOGGLE: 'selection:toggle',
    HIDE: 'selection:hide',
    GET_ENABLED: 'selection:get-enabled',
    GET_TEXT: 'selection:get-text',
    SET_BOUNDS: 'selection:set-bounds',
    START_DRAG: 'selection:start-drag',
    ADD_TO_HISTORY: 'selection:add-to-history',
    ATTACH_AI_RESULT: 'selection:attach-ai-result',
    SHOW_TRIGGER: 'selection:show-trigger',
    SHOW_RESULT: 'selection:show-result',     // Direct result display (screenshot chain).
    SHOW_DIRECT: 'selection:show-direct',     // Sticky-direct path (skip trigger icon).
    SETTINGS_CHANGED: 'selection:settings-changed', // Provider/settings save → reload translation stack.
    STATE_CHANGED: 'selection-state-changed',
    // Multi-window support
    FREEZE: 'selection:freeze',
    CLOSE_FROZEN: 'selection:close-frozen',
  },
  CLIPBOARD: {
    WRITE_TEXT: 'clipboard:write-text',
    READ_TEXT: 'clipboard:read-text',
  },
  OCR: {
    CHECK_WINDOWS_OCR: 'ocr:check-windows-ocr',
    CHECK_INSTALLED: 'ocr:check-installed',
    PACKS_LIST: 'ocr:packs-list',
    PACKS_DOWNLOAD: 'ocr:packs-download',
    PACKS_CANCEL: 'ocr:packs-cancel',
    PACKS_REMOVE: 'ocr:packs-remove',
    DOWNLOAD_PROGRESS: 'ocr:download-progress',
    HEALTH_CHECK: 'ocr:health-check',
    SET_MODEL_TIER: 'ocr:set-model-tier',
    LAYOUT_STATUS: 'ocr:layout-status',
    LAYOUT: 'ocr:layout',
  },
  MODELS: {
    STORAGE_INFO: 'models:storage-info',
    MIGRATE: 'models:migrate',
    MIGRATE_PROGRESS: 'models:migrate-progress',
    OPEN_FOLDER: 'models:open-folder',
    CLEAN_LEGACY: 'models:clean-legacy',
  },
  // GPU acceleration switch: one setting, applied by ipc/gpu.js to every
  // engine that can take it.
  GPU: {
    STATUS: 'gpu:status',
    SET_ENABLED: 'gpu:set-enabled',
  },
  // T-Engine (electron/tengine): engine layer status snapshot + event stream.
  TENGINE: {
    STATUS: 'tengine:status',   // renderer → main: {provider, engines[{id, host, runtime, gpu, provider, lastHealth, host:{running,…}}]}
    EVENT: 'tengine:event',     // main → renderer: {engine, host, kind, at, …} per host lifecycle event
  },
  // Built-in model: the model folder and the developer door. No text crosses here.
  LLM: {
    STATUS: 'llm:status',             // renderer → main: {dir, packs, resident, provider, runtime, …}
    RESCAN: 'llm:rescan',             // renderer → main: rescan the folder, returns status
    OPEN_DIR: 'llm:open-dir',         // renderer → main: open the model folder in Explorer
    UNLOAD: 'llm:unload',             // renderer → main: drop the resident model
    SELF_TEST: 'llm:self-test',       // renderer → main: load the selected pack on the current backend, time a short generation
    PROBE: 'llm:probe',               // renderer → main: (file) five-step probe of an unlisted file (developer door)
    TRIAL_REPORT: 'llm:trial-report', // renderer → main: (file) trial-log summary
  },
  DATA: {
    ADD_TO_HISTORY: 'add-to-history',
    ATTACH_AI_RESULT: 'attach-ai-result', // rides on an existing history entry, never its own
    RECENT_HISTORY: 'recent-history', // main → main window: { requestId, limit }
    RECENT_HISTORY_REPLY: 'recent-history:reply', // main window → main: { requestId, items }
  },
  THEME: {
    GET: 'theme:get',
    SET: 'theme:set',
    CHANGED: 'theme:changed',
    SYNC: 'theme:sync',
  },
  SECURE_STORAGE: {
    ENCRYPT: 'secure-storage:encrypt',
    DECRYPT: 'secure-storage:decrypt',
    DELETE: 'secure-storage:delete',
    IS_AVAILABLE: 'secure-storage:isAvailable',
  },
  // Encrypted-at-rest vault for the translation-store persist blob (history /
  // favorites / statistics). Main window only; DPAPI via safeStorage.
  HISTORY_VAULT: {
    STATUS: 'history-vault:status',
    LOAD: 'history-vault:load',
    SAVE: 'history-vault:save',
    CLEAR: 'history-vault:clear',
  },
  // Encrypted resume data of the document panel, keyed by file. Main window only.
  DOC_PROGRESS: {
    LOAD: 'doc-progress:load',
    SAVE: 'doc-progress:save',
    REMOVE: 'doc-progress:remove',
    STATS: 'doc-progress:stats',
    CLEAR: 'doc-progress:clear',
  },
  // Main-process translation stack (facade in ipc/translation-stack.js).
  // privacyMode/useCache never cross this boundary — the facade injects them.
  STACK: {
    TRANSLATE: 'stack:translate',
    STREAM_START: 'stack:translate-stream-start',
    STREAM_CHUNK: 'stack:stream-chunk',           // main → renderer push frames
    ABORT: 'stack:abort',
    CHAT: 'stack:chat',
    CHAT_CAPABILITY: 'stack:chat-capability',     // can any allowed provider chat()?
    TEST_PROVIDER: 'stack:test-provider',
    TEST_PROVIDER_CONFIG: 'stack:test-provider-config',
    PROVIDERS_STATUS: 'stack:providers-status',
    READINESS: 'stack:readiness',                 // can anything translate right now?
    CURRENT_PROVIDER: 'stack:current-provider',
    RELOAD: 'stack:reload',
    CLEAR_CACHE: 'stack:clear-cache',
    CACHE_STATS: 'stack:cache-stats',
    CHANGED: 'stack:changed',                     // main → renderer: stack reloaded
    SET_GLOSSARY: 'stack:set-glossary',           // main window → main: the glossary every window translates with
    DETECT_LANGUAGE: 'stack:detect-language',     // {texts, targetLang} → [{language, inTarget}], local only
    // Completion for the main window's source box: Windows predictor and the built-in model, never a network provider.
    COMPOSE: 'stack:compose',                     // {text} → {success, suffix}; a newer call cancels the running one
    COMPOSE_WARM: 'stack:compose-warm',           // start the predictor (and the model) ahead of typing → {ok}
    OCR_RECOGNIZE: 'stack:ocr-recognize',         // allowedEngines injected main-side
    OCR_RESET_VISION: 'stack:ocr-reset-vision',
    VISION_CHAT: 'stack:vision-chat',             // path B: prompt + capture to a vision model
    VISION_CAPABILITY: 'stack:vision-capability', // may path B run under the live privacy mode?
    // External TTS endpoint (OpenAI-compatible /v1/audio/speech). Offline
    // mode refuses all three main-side; the key stays in the vault.
    TTS_CAPABILITY: 'stack:tts-capability',       // configured + allowed under the live privacy mode?
    TTS_SPEAK: 'stack:tts-speak',                 // {requestId, text, voice, speed} → {success, audio}
    TTS_TEST: 'stack:tts-test',                   // settings page: synthesize a sample with a draft config
  },
  // Listen-translate (audio engine), hosted by the floating window's listen
  // mode; disabled until an ASR base pack sits under <models>/asr-models.
  AUDIO_ENGINE: {
    GET_INFO: 'audio-engine:get-info',   // renderer → main: model/privacy/state snapshot
    START: 'audio-engine:start',         // renderer → main: spawn ASR worker; payload {language, source}
    STOP: 'audio-engine:stop',           // renderer → main: stop worker
    SOURCES: 'audio-engine:sources',     // renderer → main: audio sources + capability probe
    STATUS: 'audio-engine:status',       // main → renderer: {state, detail}
    LEVEL: 'audio-engine:level',         // main → renderer: 0..1 capture level, ~12/s
    // Capture is native in the worker; the renderer never produces PCM.
    SEGMENT: 'audio-engine:segment',     // main → renderer: recognized (final) segment record
    PARTIAL: 'audio-engine:partial',     // main → renderer: open-segment provisional text ('' clears)
    SET_TARGET: 'audio-engine:set-target',   // renderer → main: translation target for the running session ('' = none)
    TRANSLATION: 'audio-engine:translation', // main → renderer: {id, text, done} per final ('pending' first, then the text so far, then done)
    AUTOSAVED: 'audio-engine:autosaved',     // main → renderer: {filePath, lines, reason} once the session's subtitles are filed
    OPEN_LISTEN_DIR: 'audio-engine:open-listen-dir', // renderer → main: open the subtitle folder in Explorer
    // Model packs (settings page owns the only download entry point)
    PACKS_LIST: 'audio-engine:packs-list',
    PACKS_DOWNLOAD: 'audio-engine:packs-download',
    PACKS_CANCEL: 'audio-engine:packs-cancel', // ASR and voice packs
    PACKS_REMOVE: 'audio-engine:packs-remove',
    DOWNLOAD_PROGRESS: 'audio-engine:download-progress', // shared by ASR and voice packs (payload carries packId)
    // Neural TTS: voice packs under tts-models, synthesis in the same worker.
    // Audio streams back one sentence at a time.
    TTS_STATUS: 'audio-engine:tts-status',     // renderer → main: {available, packs, loaded}
    TTS_VOICES: 'audio-engine:tts-voices',     // renderer → main: installed voices (packId:sid)
    TTS_GENERATE: 'audio-engine:tts-generate', // renderer → main: {id, text, packId, sid, speed}
    TTS_CANCEL: 'audio-engine:tts-cancel',     // renderer → main: {id}
    TTS_CHUNK: 'audio-engine:tts-chunk',       // main → requesting window: {id, samples, sampleRate} | {id, done} | {id, error}
    TTS_PACKS_LIST: 'audio-engine:tts-packs-list',
    TTS_PACKS_DOWNLOAD: 'audio-engine:tts-packs-download',
    TTS_PACKS_REMOVE: 'audio-engine:tts-packs-remove',
    // Mute gate: while any window plays TTS the worker drops captured audio so
    // the app's own voice is never transcribed back into the subtitles.
    TTS_PLAYING: 'audio-engine:tts-playing',   // renderer → main: {on}
    TTS_GATE: 'audio-engine:tts-gate',         // main → floating window: {on} (mirrors the gate for the UI)
  },
  // T-Caption's local channel (electron/companion/); the settings page only
  // reads its status and opens the pairing window.
  COMPANION: {
    GET_STATUS: 'companion:get-status',             // renderer → main: {enabled, running, port, pairingOpen, session}
    OPEN_PAIRING: 'companion:open-pairing',         // renderer → main: open the one-time pairing window
    REGENERATE_TOKEN: 'companion:regenerate-token', // renderer → main: new token, paired clients must pair again
    STATUS: 'companion:status',                     // main → main window: same shape as GET_STATUS, on every change
    OPEN_EXTENSION_FOLDER: 'companion:open-extension-folder', // renderer → main: {ok, path} | {ok: false, error: 'missing', path}
  },
};

const PRIVACY_MODES = {
  STANDARD: 'standard',
  OFFLINE: 'offline',
  SECURE: 'secure',
};

module.exports = { CHANNELS, PRIVACY_MODES };

// Add `default` export for Vite ESM consumers.
module.exports.default = module.exports;
