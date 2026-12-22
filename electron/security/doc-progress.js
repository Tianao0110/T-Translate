// Resume data of the document panel: one encrypted file per document under
// <userData>/doc-progress, named by a hash so no document name shows on disk.
// ipc/doc-progress.js is the consumer. fs / safeStorage are injected for tests.

const nodeFs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createHistoryVault } = require('./history-vault');

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const EXT = '.enc';

function createDocProgress({ dir, fs = nodeFs, safeStorage, logger = console }) {
  const fileFor = (key) => {
    const name = crypto.createHash('sha256').update(key).digest('hex');
    return createHistoryVault({ filePath: path.join(dir, name + EXT), fs, safeStorage, logger });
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

  return {
    load: (key) => fileFor(key).load(),
    save(key, json) {
      try {
        fs.mkdirSync(dir, { recursive: true });
      } catch (err) {
        return { success: false, reason: err.message };
      }
      return fileFor(key).save(json);
    },
    remove: (key) => fileFor(key).clear(),
    stats() {
      const saved = files().filter(({ file }) => file.endsWith(EXT));
      return { count: saved.length, bytes: saved.reduce((sum, { size }) => sum + size, 0) };
    },
    sweep: (now = Date.now()) => removeAll(files().filter(({ mtimeMs }) => now - mtimeMs > MAX_AGE_MS)),
    clear: () => removeAll(files()),
  };
}

module.exports = { createDocProgress, MAX_AGE_MS };
