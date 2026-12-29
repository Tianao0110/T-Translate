// Fades a frameless window out, then closes it. Windows animates none of the
// app's transparent windows by itself. Consumers: windows/window-manager.js and
// ipc/floating-window.js.

const STEPS = 7;
const STEP_MS = 18;

const fading = new WeakSet();

function fadeOutAndClose(win) {
  if (win.isDestroyed() || fading.has(win)) return;
  fading.add(win);
  let left = STEPS;
  const timer = setInterval(() => {
    if (win.isDestroyed()) {
      clearInterval(timer);
      return;
    }
    left -= 1;
    if (left > 0) {
      win.setOpacity(left / STEPS);
      return;
    }
    clearInterval(timer);
    win.close();
  }, STEP_MS);
}

module.exports = { fadeOutAndClose };
