// Secure storage IPC: API keys through security/os-crypt.js (DPAPI), with
// the access audit, anomaly detection and privacy-mode gate of
// security/secure-vault.js and security/secure-audit.js. No plaintext
// fallback.

const { ipcMain } = require('electron');
const { CHANNELS } = require('../shared/channels');
const { isDecryptAllowed, createSecureVault } = require('../security/secure-vault');
const { osCrypt } = require('../security/os-crypt');
const { createSerial } = require('../platform/serial');
const logger = require('../platform/logger')('IPC:SecureStorage');

function register(ctx) {
  const { store } = ctx;
  const crypt = osCrypt();
  const vault = createSecureVault({ store, crypt });
  // Writes and deletes of keys land in the order they were asked for.
  const serial = createSerial();

  ipcMain.handle(CHANNELS.SECURE_STORAGE.ENCRYPT, (event, key, value) => serial(async () => {
    try {
      if (!(await crypt.available())) {
        logger.error('Encryption not available - refusing plaintext storage');
        return {
          success: false,
          encrypted: false,
          error: 'System encryption (DPAPI) is not available. Cannot securely store API keys.',
        };
      }

      const encrypted = await crypt.encrypt(value);
      store.set(`__encrypted_${key}`, encrypted.toString('base64'));
      logger.debug('Encrypted and stored:', key);
      return { success: true, encrypted: true };
    } catch (error) {
      logger.error('Encrypt failed:', error);
      return { success: false, error: error.message };
    }
  }));

  // options.context: recognized bulk contexts (BULK_CONTEXTS) are logged for
  // the audit trail but never counted toward the burst alarm.
  ipcMain.handle(CHANNELS.SECURE_STORAGE.DECRYPT, (event, key, options = {}) =>
    serial(() => vault.decrypt(key, options?.context || 'unknown')));

  ipcMain.handle(CHANNELS.SECURE_STORAGE.DELETE, (event, key) => serial(async () => {
    try {
      store.delete(`__encrypted_${key}`);
      logger.debug('Deleted:', key);
      return { success: true };
    } catch (error) {
      logger.error('Delete failed:', error);
      return { success: false, error: error.message };
    }
  }));

  ipcMain.handle(CHANNELS.SECURE_STORAGE.IS_AVAILABLE, () => crypt.available());

  // No access-log query channel; the audit trail is not for UI consumption.

  logger.info('SecureStorage IPC handlers registered (with audit & privacy guard)');
}

module.exports = register;
// Re-exported for main-side consumers (floating-window.js), same offline gate.
module.exports.isDecryptAllowed = isDecryptAllowed;
