// Resume data of the document panel: one encrypted file per document under
// <userData>/doc-progress, named by a hash so no document name shows on disk.
// ipc/doc-progress.js is the consumer. Every call waits for the one before
// it. fs / crypt are injected for tests.

const nodeFs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createHistoryVault } = require('./history-vault');
const { createSerial } = require('../platform/serial');

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const EXT = '.enc';

function createDocProgress({ dir, fs = nodeFs, crypt, logger = console }) {
  const serial = createSerial();
  const fileFor = (key) => {
    const name = crypto.createHash('sha256').update(key).digest('hex');
    return createHistoryVault({ filePath: path.join(dir, name + EXT), fs, crypt, logger });
  };

  // Every file in the folder, quarantined and half-written ones included.
  function files() {
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch {
      return [];
    }
    const found = [];
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        const st = fs.statSync(file);
        if (st.isFile()) found.push({ file, size: st.size, mtimeMs: st.mtimeMs });
      } catch {
        // gone in between
      }
    }
    return found;
  }

  function removeAll(entries) {
    let success = true;
    for (const { file } of entries) {
      try {
        fs.unlinkSync(file);
      } catch (err) {
        if (err.code === 'ENOENT') continue;
        success = false;
        logger.error?.(`doc-progress: remove failed: ${err.message}`);
      }
    }
    return { success };
  }

  async function save(key, json) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (err) {
      return { success: false, reason: err.message };
    }
    return fileFor(key).save(json);
  }

  function stats() {
    const saved = files().filter(({ file }) => file.endsWith(EXT));
    return { count: saved.length, bytes: saved.reduce((sum, { size }) => sum + size, 0) };
  }

  return {
    load: (key) => serial(() => fileFor(key).load()),
    save: (key, json) => serial(() => save(key, json)),
    remove: (key) => serial(() => fileFor(key).clear()),
    stats: () => serial(stats),
    sweep: (now = Date.now()) => serial(() => removeAll(files().filter(({ mtimeMs }) => now - mtimeMs > MAX_AGE_MS))),
    clear: () => serial(() => removeAll(files())),
  };
}

module.exports = { createDocProgress, MAX_AGE_MS };
