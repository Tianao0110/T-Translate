// Encrypted-at-rest vault for the translation-store persist blob (history,
// favorites, statistics) through os-crypt.js; ipc/history-vault.js is the
// consumer. Loads, saves and clears run one at a time. fs / crypt / path are
// injected for tests.

const nodeFs = require('fs');
const nodePath = require('path');
const { TEMPORARY } = require('./os-crypt');
const { createSerial } = require('../platform/serial');

// Read retries while another program holds the file.
const LOAD_ATTEMPTS = 5;
const LOAD_RETRY_MS = 300;

function createHistoryVault({ filePath, fs = nodeFs, path = nodePath, crypt, logger = console }) {
  if (!filePath) throw new Error('history-vault: filePath is required');

  // The file is there but its content never reached the renderer; save() refuses
  // while this is on.
  let unreadable = false;

  const serial = createSerial();

  function fileInfo() {
    try {
      const st = fs.statSync(filePath);
      return { exists: st.isFile(), fileSize: st.size };
    } catch {
      return { exists: false, fileSize: 0 }; // absent — normal before first save
    }
  }

  async function status() {
    const available = await crypt.available();
    return { available, ...fileInfo(), unreadable };
  }

  // The decrypted JSON string, or null; an undecryptable file is quarantined
  // as .corrupt-<ts> rather than overwritten.
  async function loadNow() {
    unreadable = false;
    if (!(await crypt.available())) {
      unreadable = fileInfo().exists;
      return null;
    }
    let buf;
    try {
      buf = fs.readFileSync(filePath);
    } catch (err) {
      if (err.code !== 'ENOENT') {
        unreadable = true;
        logger.error?.(`history-vault: read failed: ${err.message}`);
      }
      return null;
    }
    try {
      return await crypt.decrypt(buf);
    } catch (err) {
      if (err.code === TEMPORARY) {
        unreadable = true;
        logger.error?.(`history-vault: decrypt not possible right now: ${err.message}`);
        return null;
      }
      const quarantine = `${filePath}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(filePath, quarantine);
        logger.error?.(`history-vault: decrypt failed (${err.message}) — quarantined to ${path.basename(quarantine)}`);
      } catch {
        unreadable = true;
        logger.error?.(`history-vault: decrypt failed and quarantine failed (${err.message})`);
      }
      return null;
    }
  }

  const load = () => serial(loadNow);

  // load(), repeated while the file cannot be read.
  async function loadWithRetry({ attempts = LOAD_ATTEMPTS, delayMs = LOAD_RETRY_MS } = {}) {
    let blob = await load();
    for (let i = 1; unreadable && i < attempts; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      blob = await load();
    }
    return blob;
  }

  // Atomic save through a temp sibling.
  async function saveNow(jsonString) {
    if (typeof jsonString !== 'string' || !jsonString) {
      return { success: false, reason: 'empty' };
    }
    if (!(await crypt.available())) return { success: false, reason: 'unavailable' };
    if (unreadable && fileInfo().exists) return { success: false, reason: 'unreadable' };
    try {
      const cipher = await crypt.encrypt(jsonString);
      const tmp = `${filePath}.tmp`;
      fs.writeFileSync(tmp, cipher);
      fs.renameSync(tmp, filePath);
      return { success: true };
    } catch (err) {
      logger.error?.(`history-vault: save failed: ${err.message}`);
      return { success: false, reason: err.message };
    }
  }

  async function clearNow() {
    try {
      fs.unlinkSync(filePath);
      return { success: true };
    } catch (err) {
      if (err.code === 'ENOENT') return { success: true };
      logger.error?.(`history-vault: clear failed: ${err.message}`);
      return { success: false, reason: err.message };
    }
  }

  return {
    status,
    load,
    loadWithRetry,
    save: (jsonString) => serial(() => saveNow(jsonString)),
    clear: () => serial(clearNow),
  };
}

module.exports = { createHistoryVault };
