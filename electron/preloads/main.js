// Main-window preload: the `electron` API via contextBridge. Needs
// `sandbox: false` (windows/window-manager.js) for the fs helpers.

const { contextBridge, ipcRenderer } = require("electron");
const { stackBridge } = require("./stack-bridge");
const fs = require("fs").promises;

// Receive allow-list for the generic ipc.on / ipcRenderer.on bridges below.
const validChannels = {
  receive: [
    "add-to-history",
    "attach-ai-result",
    "screenshot-captured",
    "screenshot-captured-silent",
    "selection-state-changed",
    "theme:changed",
    "maximize-change",
    "shortcut-conflict",
    "navigate",
    "security-alert",
  ],
};

const electronAPI = {
  app: {
    getVersion: () => ipcRenderer.invoke("get-app-version"),
    getPlatform: () => ipcRenderer.invoke("get-platform"),
    checkUpdate: () => ipcRenderer.invoke("app:check-update"),
    downloadUpdate: (info) => ipcRenderer.invoke("app:download-update", info),
    installUpdate: (info) => ipcRenderer.invoke("app:install-update", info),
    setAutoLaunch: (enabled) => ipcRenderer.invoke("app:set-auto-launch", enabled),
    getAutoLaunch: () => ipcRenderer.invoke("app:get-auto-launch"),
    getDataStats: () => ipcRenderer.invoke("app:get-data-stats"),
    onDownloadProgress: (callback) => {
      const handler = (event, progress) => callback(progress);
      ipcRenderer.on("update:download-progress", handler);
      return () => ipcRenderer.removeListener("update:download-progress", handler);
    },
    // The app is quitting: `callback` saves, main waits for its promise.
    onQuitFlush: (callback) => {
      ipcRenderer.on("app:quit-flush", async () => {
        try {
          await callback();
        } finally {
          ipcRenderer.send("app:quit-flush-done");
        }
      });
    },
  },
  window: {
    minimize: () => ipcRenderer.send("minimize-window"),
    maximize: () => ipcRenderer.send("maximize-window"),
    close: () => ipcRenderer.send("close-window"),
    show: () => ipcRenderer.send("show-window"),
    isMaximized: () => ipcRenderer.invoke("is-maximized"),
    onMaximizeChange: (callback) => {
      const handler = (event, maximized) => callback(maximized);
      ipcRenderer.on("maximize-change", handler);
    },
    offMaximizeChange: () => {
      ipcRenderer.removeAllListeners("maximize-change");
    },
  },
  dialog: {
    showOpenDialog: (opts) => ipcRenderer.invoke("show-open-dialog", opts),
    saveFile: (opts) => ipcRenderer.invoke("save-file", opts),
  },
  historyVault: {
    status: () => ipcRenderer.invoke("history-vault:status"),
    load: () => ipcRenderer.invoke("history-vault:load"),
    save: (jsonString) => ipcRenderer.invoke("history-vault:save", jsonString),
    clear: () => ipcRenderer.invoke("history-vault:clear"),
  },
  docProgress: {
    load: (key) => ipcRenderer.invoke("doc-progress:load", key),
    save: (key, json) => ipcRenderer.invoke("doc-progress:save", key, json),
    remove: (key) => ipcRenderer.invoke("doc-progress:remove", key),
    stats: () => ipcRenderer.invoke("doc-progress:stats"),
    clear: () => ipcRenderer.invoke("doc-progress:clear"),
  },
  // The floating window's recent-history list, answered from this window's
  // live store: `callback(limit)` returns the items.
  recentHistory: {
    onRequest: (callback) => {
      const handler = (event, { requestId, limit }) => {
        ipcRenderer.send("recent-history:reply", { requestId, items: callback(limit) });
      };
      ipcRenderer.on("recent-history", handler);
      return () => ipcRenderer.removeListener("recent-history", handler);
    },
  },
  document: {
    // "Open with T-Translate": pull the pending context-menu file (one-shot),
    // and get pinged when a running instance receives a new one.
    takePendingOpen: () => ipcRenderer.invoke("document:take-pending-open"),
    onOpenFileReady: (callback) => {
      const handler = () => callback();
      ipcRenderer.on("document:open-file-ready", handler);
      return () => ipcRenderer.removeListener("document:open-file-ready", handler);
    },
  },
  clipboard: {
    readText: () => ipcRenderer.invoke("clipboard:read-text"),
    writeText: (text) => ipcRenderer.invoke("clipboard:write-text", text),
  },
  // Reads one JSON file; no other file access.
  fs: {
    readJSON: async (filePath) => {
      try {
        const data = await fs.readFile(filePath, "utf8");
        return { success: true, data: JSON.parse(data) };
      } catch (e) {
        return { success: false, error: e.message };
      }
    },
  },
  shell: {
    openExternal: (url) => ipcRenderer.send("open-external", url),
  },
  logs: {
    openDirectory: () => ipcRenderer.invoke("logs:open-directory"),
    // One-way: logging never makes the caller await.
    write: (payload) => ipcRenderer.send("logs:write", payload),
  },
  store: {
    get: (key) => ipcRenderer.invoke("store-get", key),
    set: (key, val) => ipcRenderer.invoke("store-set", key, val),
    delete: (key) => ipcRenderer.invoke("store-delete", key),
  },
  // Encrypted storage for API keys etc.
  secureStorage: {
    encrypt: (key, value) => ipcRenderer.invoke("secure-storage:encrypt", key, value),
    decrypt: (key, options) => ipcRenderer.invoke("secure-storage:decrypt", key, options),
    delete: (key) => ipcRenderer.invoke("secure-storage:delete", key),
    isAvailable: () => ipcRenderer.invoke("secure-storage:isAvailable"),
  },
  // Main-process translation stack (translation/stack-client.js is the consumer).
  stack: stackBridge(ipcRenderer),
  floatingWindow: {
    notifySettingsChanged: () => ipcRenderer.invoke("floating-window:notify-settings-changed"),
  },
  selection: {
    toggle: () => ipcRenderer.invoke("selection:toggle"),
    getEnabled: () => ipcRenderer.invoke("selection:get-enabled"),
  },
  theme: {
    get: () => ipcRenderer.invoke("theme:get"),
    set: (theme) => ipcRenderer.invoke("theme:set", theme),
    sync: () => ipcRenderer.invoke("theme:sync"),
    onChanged: (callback) => {
      const handler = (event, theme) => callback(theme);
      ipcRenderer.on("theme:changed", handler);
      return () => ipcRenderer.removeListener("theme:changed", handler);
    },
  },
  shortcuts: {
    update: (action, shortcut) => ipcRenderer.invoke("shortcuts:update", action, shortcut),
    pause: (action) => ipcRenderer.invoke("shortcuts:pause", action),
    resume: (action) => ipcRenderer.invoke("shortcuts:resume", action),
  },
  privacy: {
    setMode: (mode) => ipcRenderer.invoke("privacy:setMode", mode),
    getMode: () => ipcRenderer.invoke("privacy:getMode"),
  },
  ocr: {
    // Recognition itself goes through stack.ocrRecognize (main-process stack);
    // only detection and pack management stay on the ocr:* channels.
    checkWindowsOCR: () => ipcRenderer.invoke("ocr:check-windows-ocr"),

    // Engine management
    checkInstalled: () => ipcRenderer.invoke("ocr:check-installed"),
    healthCheck: (engineId, options) => ipcRenderer.invoke("ocr:health-check", engineId, options),

    // Model packs (download/refresh/uninstall in settings)
    listPacks: (options) => ipcRenderer.invoke("ocr:packs-list", options),
    downloadPack: (packId) => ipcRenderer.invoke("ocr:packs-download", packId),
    cancelPack: (packId) => ipcRenderer.invoke("ocr:packs-cancel", packId),
    removePack: (packId) => ipcRenderer.invoke("ocr:packs-remove", packId),
    setModelTier: (tier) => ipcRenderer.invoke("ocr:set-model-tier", tier),

    // PDF layout analysis for the document panel (GPU only).
    layoutStatus: () => ipcRenderer.invoke("ocr:layout-status"),
    analyzeLayout: (image) => ipcRenderer.invoke("ocr:layout", image),
    onPackProgress: (callback) => {
      const handler = (event, data) => callback(data);
      ipcRenderer.on("ocr:download-progress", handler);
      return () => ipcRenderer.removeListener("ocr:download-progress", handler);
    },
  },
  // Storage: where data and packs live, the one-time move of packs out of
  // the old userData, and clearing that old folder once it is empty.
  models: {
    storageInfo: () => ipcRenderer.invoke("models:storage-info"),
    migrate: () => ipcRenderer.invoke("models:migrate"),
    openFolder: (which) => ipcRenderer.invoke("models:open-folder", which),
    cleanLegacy: () => ipcRenderer.invoke("models:clean-legacy"),
    onMigrateProgress: (callback) => {
      const handler = (event, data) => callback(data);
      ipcRenderer.on("models:migrate-progress", handler);
      return () => ipcRenderer.removeListener("models:migrate-progress", handler);
    },
  },
  // GPU acceleration: one switch, the main process decides which engines
  // take it and self-tests before it sticks.
  gpu: {
    status: () => ipcRenderer.invoke("gpu:status"),
    setEnabled: (enabled) => ipcRenderer.invoke("gpu:set-enabled", enabled),
  },
  // Built-in model: the model folder's state and the developer door. Text
  // never crosses here — translation goes through the stack bridge.
  llm: {
    status: () => ipcRenderer.invoke("llm:status"),
    rescan: () => ipcRenderer.invoke("llm:rescan"),
    openDir: () => ipcRenderer.invoke("llm:open-dir"),
    unload: () => ipcRenderer.invoke("llm:unload"),
    selfTest: () => ipcRenderer.invoke("llm:self-test"),
    probe: (file) => ipcRenderer.invoke("llm:probe", file),
    trialReport: (file) => ipcRenderer.invoke("llm:trial-report", file),
  },
  // T-Engine: engine status snapshot + lifecycle events (numbers only).
  tengine: {
    status: () => ipcRenderer.invoke("tengine:status"),
    onEvent: (callback) => {
      const handler = (event, data) => callback(data);
      ipcRenderer.on("tengine:event", handler);
      return () => ipcRenderer.removeListener("tengine:event", handler);
    },
  },
  // Listen-mode model packs. Pack management only: capture and session
  // control belong to the floating window's preload, not this one.
  audioPacks: {
    // Read-only status (which model is live, is the draft engine present).
    getInfo: () => ipcRenderer.invoke("audio-engine:get-info"),
    listPacks: (options) => ipcRenderer.invoke("audio-engine:packs-list", options),
    downloadPack: (packId) => ipcRenderer.invoke("audio-engine:packs-download", packId),
    cancelPack: (packId) => ipcRenderer.invoke("audio-engine:packs-cancel", packId),
    removePack: (packId) => ipcRenderer.invoke("audio-engine:packs-remove", packId),
    onPackProgress: (callback) => {
      const handler = (event, data) => callback(data);
      ipcRenderer.on("audio-engine:download-progress", handler);
      return () => ipcRenderer.removeListener("audio-engine:download-progress", handler);
    },
  },
  // Neural voice packs (tts-models). Same progress channel as audioPacks —
  // the payload's packId tells the two lists apart.
  ttsPacks: {
    listPacks: (options) => ipcRenderer.invoke("audio-engine:tts-packs-list", options),
    downloadPack: (packId) => ipcRenderer.invoke("audio-engine:tts-packs-download", packId),
    cancelPack: (packId) => ipcRenderer.invoke("audio-engine:packs-cancel", packId),
    removePack: (packId) => ipcRenderer.invoke("audio-engine:tts-packs-remove", packId),
    onPackProgress: (callback) => {
      const handler = (event, data) => callback(data);
      ipcRenderer.on("audio-engine:download-progress", handler);
      return () => ipcRenderer.removeListener("audio-engine:download-progress", handler);
    },
  },
  // Neural TTS — the only audio-engine surface this window gets. Synthesis
  // runs in the audio worker; PCM streams back one sentence at a time and
  // plays through WebAudio here (tts/neural.js).
  audioEngine: {
    ttsStatus: () => ipcRenderer.invoke("audio-engine:tts-status"),
    ttsVoices: () => ipcRenderer.invoke("audio-engine:tts-voices"),
    ttsGenerate: (req) => ipcRenderer.invoke("audio-engine:tts-generate", req),
    ttsCancel: (req) => ipcRenderer.send("audio-engine:tts-cancel", req),
    onTtsChunk: (callback) => {
      const handler = (event, data) => callback(data);
      ipcRenderer.on("audio-engine:tts-chunk", handler);
      return () => ipcRenderer.removeListener("audio-engine:tts-chunk", handler);
    },
    // Any engine's playback (system voices included) mutes listen-mode capture.
    setTtsPlaying: (on) => ipcRenderer.send("audio-engine:tts-playing", { on: !!on }),
  },
  // T-Caption's local channel: status, the one-time pairing window, a new
  // token. The switch itself is settings.companion.enabled in the store.
  companion: {
    getStatus: () => ipcRenderer.invoke("companion:get-status"),
    openPairing: () => ipcRenderer.invoke("companion:open-pairing"),
    regenerateToken: () => ipcRenderer.invoke("companion:regenerate-token"),
    openExtensionFolder: () => ipcRenderer.invoke("companion:open-extension-folder"),
    onStatus: (callback) => {
      const handler = (event, data) => callback(data);
      ipcRenderer.on("companion:status", handler);
      return () => ipcRenderer.removeListener("companion:status", handler);
    },
  },
  screenshot: {
    capture: () => ipcRenderer.invoke("capture-screen"),
    onCaptured: (callback) => {
      const handler = (event, data) => callback(data);
      ipcRenderer.on("screenshot-captured", handler);
      return () => ipcRenderer.removeListener("screenshot-captured", handler);
    },
    // Silent-mode capture — completes without showing main window (background processing).
    onCapturedSilent: (callback) => {
      const handler = (event, data) => callback(data);
      ipcRenderer.on("screenshot-captured-silent", handler);
      return () => ipcRenderer.removeListener("screenshot-captured-silent", handler);
    },
    // Main window calls this after background OCR finishes.
    notifyOcrComplete: (data) => {
      ipcRenderer.send("screenshot:ocr-complete", data);
    },
  },
  // Generic IPC with allow-list check.
  ipc: {
    on: (channel, func) => {
      if (validChannels.receive.includes(channel)) {
        const subscription = (_event, ...args) => func(...args);
        ipcRenderer.on(channel, subscription);
        return () => ipcRenderer.removeListener(channel, subscription);
      }
    },
  },
  // Direct ipcRenderer for floating-window-style use cases.
  ipcRenderer: {
    on: (channel, func) => {
      if (validChannels.receive.includes(channel)) {
        ipcRenderer.on(channel, func);
      }
    },
    removeListener: (channel, func) => {
      ipcRenderer.removeListener(channel, func);
    },
  },
};

// Expose API with dedup — hot-reload can re-execute preload.
try {
  if (!window.electron) {
    contextBridge.exposeInMainWorld("electron", electronAPI);
    console.log("[Preload] electron API exposed");
  }
} catch (error) {
  // Ignore "API already exposed" — only that specific error is benign.
  if (!error.message?.includes("bind an API on top of")) {
    console.error("Failed to expose electron API:", error);
  }
}

try {
  if (!window.nodeAPI) {
    contextBridge.exposeInMainWorld("nodeAPI", {
      process: {
        platform: process.platform,
        env: { NODE_ENV: process.env.NODE_ENV },
      },
    });
  }
} catch {
  // Same dedup-error tolerance.
}
