// IPC for the document panel's encrypted resume data
// (security/doc-progress.js). Main window only; incognito mode saves nothing.

const { ipcMain } = require('electron');
const path = require('path');
const { CHANNELS, PRIVACY_MODES } = require('../shared/channels');
const { createDocProgress } = require('../security/doc-progress');
const { osCrypt } = require('../security/os-crypt');
const logger = require('../platform/logger')('DocProgress');

const DP = CHANNELS.DOC_PROGRESS;
const MAX_KEY_LENGTH = 1024;

function registerDocProgressIPC(ctx) {
  const progress = createDocProgress({
    dir: path.join(ctx.app.getPath('userData'), 'doc-progress'),
    crypt: osCrypt(),
    logger,
  });
  progress.sweep();

  const REFUSED = { success: false, reason: 'refused' };
  const allowed = (event) => {
    const main = ctx.getMainWindow?.();
    if (main && event.sender === main.webContents) return true;
    logger.warn('doc-progress call from non-main window refused');
    return false;
  };
  const isKey = (key) => typeof key === 'string' && key.length > 0 && key.length <= MAX_KEY_LENGTH;

  ipcMain.handle(DP.LOAD, (event, key) => (allowed(event) && isKey(key) ? progress.load(key) : null));

  ipcMain.handle(DP.SAVE, (event, key, json) => {
    if (!allowed(event) || !isKey(key)) return REFUSED;
    if (ctx.store.get('privacyMode') === PRIVACY_MODES.SECURE) return { success: false, reason: 'secure' };
    return progress.save(key, json);
  });

  ipcMain.handle(DP.REMOVE, (event, key) => (allowed(event) && isKey(key) ? progress.remove(key) : REFUSED));

  ipcMain.handle(DP.STATS, (event) => (allowed(event) ? progress.stats() : { count: 0, bytes: 0 }));

  ipcMain.handle(DP.CLEAR, (event) => (allowed(event) ? progress.clear() : REFUSED));

  logger.info('Doc-progress IPC handlers registered');
}

module.exports = registerDocProgressIPC;
