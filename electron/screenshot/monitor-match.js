// Picks the capture monitor behind a display's physical screen rectangle, for
// screenshot-module.js. Pure; all values in physical pixels.

function pickMonitorForRect(rect, monitors) {
  let best = null;
  let bestArea = 0;
  for (const monitor of monitors) {
    const width = Math.min(rect.x + rect.width, monitor.x + monitor.width) - Math.max(rect.x, monitor.x);
    const height = Math.min(rect.y + rect.height, monitor.y + monitor.height) - Math.max(rect.y, monitor.y);
    const area = Math.max(0, width) * Math.max(0, height);
    if (area > bestArea) {
      best = monitor;
      bestArea = area;
    }
  }
  return best;
}

module.exports = { pickMonitorForRect };
