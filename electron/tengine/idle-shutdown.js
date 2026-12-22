// Ends an engine's host process after a stretch without requests; the next
// request starts it again (docs/design/ocr.md §2). Every request of the engine
// goes through track().

const IDLE_SHUTDOWN_MS = 3 * 60 * 1000;

function createIdleShutdown({ name, host, work, logger, idleShutdownMs = IDLE_SHUTDOWN_MS, timers = { set: setTimeout, clear: clearTimeout } }) {
  let inFlight = 0;
  let timer = null;

  function disarm() {
    if (timer) timers.clear(timer);
    timer = null;
  }

  function arm() {
    disarm();
    if (inFlight > 0 || !idleShutdownMs) return;
    timer = timers.set(() => {
      timer = null;
      if (inFlight > 0 || !host.running()) return;
      logger.info?.(`${name} host idle for ${Math.round(idleShutdownMs / 1000)}s, shutting down`);
      host.shutdown();
    }, idleShutdownMs);
    if (typeof timer?.unref === 'function') timer.unref();
  }

  // Runs fn as one job on the engine's work clock, with the countdown held.
  async function track(fn) {
    disarm();
    inFlight++;
    try {
      return await work.track(fn);
    } finally {
      inFlight--;
      arm();
    }
  }

  return { arm, track };
}

module.exports = { createIdleShutdown };
