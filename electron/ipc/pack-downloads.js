// The download and cancel handlers behind the settings pages' pack lists
// (ipc/ocr.js, ipc/audio-engine.js): one running download per pack, progress
// pushed to the main window, refusals answered as { success: false, errorCode }.
// The work itself is packs/model-pack-core.js.

function createPackDownloads({ progressChannel, getMainWindow, logger }) {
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

  return {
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

module.exports = { createPackDownloads };
