// Quitting destroys the windows without an unload, so the main window is asked
// to save first (src/core/quit-flush.js) and gets a moment to answer.
// Consumer: main.js (before-quit).

const { CHANNELS } = require('../shared/channels');

const TIMEOUT_MS = 1000;

function createQuitFlush({ ipcMain, getWindow, logger, timeoutMs = TIMEOUT_MS }) {
  let finished = false;
  let running = null;

  function target() {
    const win = getWindow();
    if (!win || win.isDestroyed() || win.webContents.isCrashed()) return null;
    return win.webContents;
  }

  function ask(contents) {
    return new Promise((resolve) => {
      const finish = (answered) => {
        clearTimeout(timer);
        ipcMain.removeListener(CHANNELS.APP.QUIT_FLUSH_DONE, onDone);
        if (!answered) logger.warn('Main window did not confirm its last save, quitting anyway');
        resolve();
      };
      const onDone = (event) => {
        if (event.sender === contents) finish(true);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      ipcMain.on(CHANNELS.APP.QUIT_FLUSH_DONE, onDone);
      contents.send(CHANNELS.APP.QUIT_FLUSH);
    });
  }

  // True once nothing is left to wait for: the quit may go on.
  function ready() {
    return finished || (!running && !target());
  }

  // Saves once, however often it is called; `then` runs once as well.
  function run(then) {
    if (running) return;
    running = ask(target()).then(() => {
      finished = true;
      then();
    });
  }

  // Windows is shutting down: there is no before-quit and nothing to hold up.
  function hurry() {
    target()?.send(CHANNELS.APP.QUIT_FLUSH);
  }

  return { ready, run, hurry };
}

module.exports = { createQuitFlush };
