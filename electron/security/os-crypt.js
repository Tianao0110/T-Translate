// The only door to Electron's safeStorage (DPAPI on Windows), async API only.
// Consumers: secure-vault.js, history-vault.js, doc-progress.js and
// ipc/secure-storage.js. Why available() runs a round trip:
// docs/design/main-process.md §7.

const PROBE = 't-translate-probe';

// err.code of a decrypt that may work later: the data itself is fine.
const TEMPORARY = 'CRYPT_TEMPORARY';

function createOsCrypt({ safeStorage }) {
  let checked = null;

  async function probe() {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) return false;
    const cipher = await safeStorage.encryptStringAsync(PROBE);
    if (cipher.includes(PROBE)) return false;
    return (await safeStorage.decryptStringAsync(cipher)).result === PROBE;
  }

  // Resolves to a boolean, never rejects; only a pass is remembered.
  function available() {
    checked ??= probe()
      .catch(() => false)
      .then((ok) => {
        if (!ok) checked = null;
        return ok;
      });
    return checked;
  }

  async function encrypt(text) {
    return safeStorage.encryptStringAsync(text);
  }

  async function decrypt(buffer) {
    try {
      return (await safeStorage.decryptStringAsync(buffer)).result;
    } catch (err) {
      if (/temporarily unavailable/i.test(err?.message || '')) err.code = TEMPORARY;
      throw err;
    }
  }

  return { available, encrypt, decrypt };
}

let shared = null;

// The process-wide instance on Electron's own safeStorage.
function osCrypt() {
  shared ??= createOsCrypt({ safeStorage: require('electron').safeStorage });
  return shared;
}

module.exports = { createOsCrypt, osCrypt, TEMPORARY };
