// The handlers behind the settings pages' pack lists (ipc/ocr.js,
// ipc/audio-engine.js): list, download, cancel, remove. One running download
// per pack, progress pushed to the main window, refusals answered as
// { success: false, errorCode }. The work itself is packs/model-pack-core.js.

function createPackHandlers({ progressChannel, getMainWindow, logger }) {
  const active = new Map(); // packId -> { controller, promise }

  function report(packId, progress, phase) {
    const mainWindow = getMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(progressChannel, { packId, progress, phase });
    }
  }

  async function run(packManager, packId, signal) {
    try {
      return await packManager.downloadPack(packId, (progress, phase) => report(packId, progress, phase), { signal });
    } catch (error) {
      if (error.code === 'DOWNLOAD_CANCELLED') logger.info(`Pack download cancelled (${packId})`);
      else logger.error(`Pack download failed (${packId}):`, error);
      report(packId, -1, 'error');
      return { success: false, error: error.message, errorCode: error.code };
    } finally {
      active.delete(packId);
    }
  }

  // Any refusal or failure as the answer the settings page expects.
  async function answer(what, fn) {
    try {
      return await fn();
    } catch (error) {
      logger.error(`${what} failed:`, error);
      return { success: false, error: error.message, errorCode: error.code };
    }
  }

  return {
    list: (packManager, options = {}) =>
      answer('Pack list', async () => ({ success: true, ...(await packManager.listPacks(options)) })),

    remove: (packManager, packId) => answer(`Pack remove (${packId})`, () => packManager.removePack(packId)),

    // A second request for a pack already downloading joins the first.
    start(packManager, packId) {
      const running = active.get(packId);
      if (running) return running.promise;
      const controller = new AbortController();
      const entry = { controller, promise: null };
      active.set(packId, entry);
      entry.promise = run(packManager, packId, controller.signal);
      return entry.promise;
    },

    cancel(packId) {
      const running = active.get(packId);
      running?.controller.abort();
      return !!running;
    },
  };
}

module.exports = { createPackHandlers };
