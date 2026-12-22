// Encrypted-at-rest vault for the translation-store persist blob (history,
// favorites, statistics), DPAPI via safeStorage; ipc/history-vault.js is the
// consumer. fs / safeStorage / path are injected for tests.

const nodeFs = require('fs');
const nodePath = require('path');

// Read retries while another program holds the file.
const LOAD_ATTEMPTS = 5;
const LOAD_RETRY_MS = 300;

function createHistoryVault({ filePath, fs = nodeFs, path = nodePath, safeStorage, logger = console }) {
  if (!filePath) throw new Error('history-vault: filePath is required');

  // The file is there but its content never reached the renderer; save() refuses
  // while this is on.
  let unreadable = false;

  function available() {
    try {
      return !!safeStorage && safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  }

  function status() {
    let exists = false;
    let fileSize = 0;
    try {
      const st = fs.statSync(filePath);
      exists = st.isFile();
      fileSize = st.size;
    } catch {
      // absent — normal before first save
    }
    return { available: available(), exists, fileSize, unreadable };
  }

  // The decrypted JSON string, or null; an undecryptable file is quarantined
  // as .corrupt-<ts> rather than overwritten.
  function load() {
    unreadable = false;
    if (!available()) return null;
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
      return safeStorage.decryptString(buf);
    } catch (err) {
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

  // load(), repeated while the file cannot be read.
  async function loadWithRetry({ attempts = LOAD_ATTEMPTS, delayMs = LOAD_RETRY_MS } = {}) {
    let blob = load();
    for (let i = 1; unreadable && i < attempts; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      blob = load();
    }
    return blob;
  }

  // Atomic save through a temp sibling.
  function save(jsonString) {
    if (typeof jsonString !== 'string' || !jsonString) {
      return { success: false, reason: 'empty' };
    }
    if (!available()) return { success: false, reason: 'unavailable' };
    if (unreadable && status().exists) return { success: false, reason: 'unreadable' };
    try {
      const cipher = safeStorage.encryptString(jsonString);
      const tmp = `${filePath}.tmp`;
      fs.writeFileSync(tmp, cipher);
      fs.renameSync(tmp, filePath);
      return { success: true };
    } catch (err) {
      logger.error?.(`history-vault: save failed: ${err.message}`);
      return { success: false, reason: err.message };
    }
  }

  function clear() {
    try {
      fs.unlinkSync(filePath);
      return { success: true };
    } catch (err) {
      if (err.code === 'ENOENT') return { success: true };
      logger.error?.(`history-vault: clear failed: ${err.message}`);
      return { success: false, reason: err.message };
    }
  }

  return { status, load, loadWithRetry, save, clear };
}

module.exports = { createHistoryVault };
