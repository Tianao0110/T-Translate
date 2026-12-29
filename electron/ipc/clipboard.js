// Clipboard IPC handlers: text in and out.

const { ipcMain, clipboard } = require('electron');
const { CHANNELS } = require('../shared/channels');
const logger = require('../platform/logger')('IPC:Clipboard');

function register() {
  ipcMain.handle(CHANNELS.CLIPBOARD.WRITE_TEXT, async (event, text) => {
    try {
      await clipboard.writeText(text);
      logger.debug('Write text, length:', text?.length || 0);
      return true;
    } catch (error) {
      logger.error('Write text error:', error.message);
      return false;
    }
  });

  ipcMain.handle(CHANNELS.CLIPBOARD.READ_TEXT, async () => {
    try {
      const text = await clipboard.readText();
      logger.debug('Read text, length:', text?.length || 0);
      return text;
    } catch (error) {
      logger.error('Read text error:', error.message);
      return '';
    }
  });

  logger.info('Clipboard IPC handlers registered');
}

module.exports = register;
