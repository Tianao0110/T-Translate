// Clipboard IPC handlers — text r/w + image read.

const { ipcMain, clipboard } = require('electron');
const { CHANNELS } = require('../shared/channels');
const logger = require('../platform/logger')('IPC:Clipboard');

function register() {
  // ===== Text =====

  // handle() version — used by floating window and similar.
  ipcMain.handle(CHANNELS.CLIPBOARD.WRITE_TEXT, (event, text) => {
    try {
      clipboard.writeText(text);
      logger.debug('Write text, length:', text?.length || 0);
      return true;
    } catch (error) {
      logger.error('Write text error:', error.message);
      return false;
    }
  });

  // on() version (legacy channel name).
  ipcMain.on(CHANNELS.CLIPBOARD.WRITE_TEXT_LEGACY, (event, text) => {
    try {
      clipboard.writeText(text);
      logger.debug('Write text (legacy), length:', text?.length || 0);
    } catch (error) {
      logger.error('Write text error:', error.message);
    }
  });

  ipcMain.handle(CHANNELS.CLIPBOARD.READ_TEXT, () => {
    try {
      const text = clipboard.readText();
      logger.debug('Read text, length:', text?.length || 0);
      return text;
    } catch (error) {
      logger.error('Read text error:', error.message);
      return '';
    }
  });

  // Legacy channel name.
  ipcMain.handle(CHANNELS.CLIPBOARD.READ_TEXT_LEGACY, () => {
    try {
      return clipboard.readText();
    } catch (error) {
      logger.error('Read text error:', error.message);
      return '';
    }
  });

  // ===== Internal helpers (not exposed to renderer) =====

  function getAvailableFormats() {
    return clipboard.availableFormats();
  }

  function clearClipboard() {
    clipboard.clear();
  }

  logger.info('Clipboard IPC handlers registered');

  return {
    getAvailableFormats,
    clearClipboard,
  };
}

module.exports = register;
