// Screenshot OCR flow in the main process: capture every display, open the
// region-selection overlay, crop the chosen region, then hand the image to
// a pinned window (pin mode, pin-windows.js), the main window (main-window
// mode) or the selection window via the silent OCR chain (bubble mode).
// Wired from main.js; the IPC layer and the global shortcut reach it
// through `managers`.

const { screen, globalShortcut } = require('electron');
const { store, runtime, windows } = require('../state');
const { CHANNELS } = require('../shared/channels');
const windowManager = require('../windows/window-manager');
const screenshotModule = require('./screenshot-module');
const { t } = require('../shared/main-i18n');
const pinWindows = require('./pin-windows');
const ocrEngine = require('../ocr/ocr-engine');
const { showSelectionLoading } = require('../selection/controller');
const logger = require('../platform/logger')('Screenshot');

// Brings the main window back after an abandoned screenshot, then clears both flags.
function restoreMainWindow(fromHotkey = runtime.screenshotFromHotkey) {
  if (!fromHotkey && runtime.wasMainWindowVisible && windows.main && !windows.main.isDestroyed()) {
    windows.main.show();
    windows.main.focus();
  }
  runtime.wasMainWindowVisible = false;
  runtime.screenshotFromHotkey = false;
}

async function startScreenshot(fromHotkey = false) {
  if (windows.screenshot) {
    windows.screenshot.close();
    windows.screenshot = null;
  }

  runtime.screenshotFromHotkey = fromHotkey;
  runtime.wasMainWindowVisible = windows.main && windows.main.isVisible();

  logger.info('Starting screenshot, fromHotkey:', fromHotkey);

  if (runtime.wasMainWindowVisible) {
    windows.main.hide();
  }

  await new Promise(resolve => setTimeout(resolve, 300));

  // Union bounding box of every display.
  const displays = screen.getAllDisplays();
  const primaryDisplay = screen.getPrimaryDisplay();

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let maxScaleFactor = 1;

  displays.forEach(display => {
    minX = Math.min(minX, display.bounds.x);
    minY = Math.min(minY, display.bounds.y);
    maxX = Math.max(maxX, display.bounds.x + display.bounds.width);
    maxY = Math.max(maxY, display.bounds.y + display.bounds.height);
    maxScaleFactor = Math.max(maxScaleFactor, display.scaleFactor);
  });

  const totalWidth = maxX - minX;
  const totalHeight = maxY - minY;
  const totalBounds = { minX, minY, maxX, maxY, totalWidth, totalHeight };

  let screenshotData = null;
  try {
    if (screenshotModule.isNodeScreenshotsAvailable()) {
      screenshotData = await screenshotModule.captureWithNodeScreenshots(displays, totalBounds);
    }
    if (!screenshotData) {
      screenshotData = await screenshotModule.captureWithDesktopCapturer(
        displays, primaryDisplay, totalBounds, maxScaleFactor
      );
    }
  } catch (error) {
    logger.error('Screenshot capture error:', error);
    screenshotData = null;
  }

  if (screenshotData) {
    screenshotModule.setScreenshotData(screenshotData);
    runtime.screenshotData = screenshotData;
  } else {
    logger.error('Failed to capture screenshot');
    restoreMainWindow();
    return null;
  }

  // ESC cancels the screenshot selection.
  globalShortcut.register('Escape', () => {
    pinWindows.discardWarm();
    if (windows.screenshot) {
      windows.screenshot.close();
      windows.screenshot = null;
    }
    screenshotModule.clearScreenshotData();
    runtime.screenshotData = null;

    restoreMainWindow();
    globalShortcut.unregister('Escape');
  });

  const screenshotWindow = windowManager.createScreenshotWindow(totalBounds);
  const settings = store.get('settings') || {};
  const outputMode = settings.screenshot?.outputMode || 'pin';
  if (outputMode === 'pin') pinWindows.prewarm();
  // Pins recognize locally first; the other outputs only with the local engine chosen.
  if (outputMode === 'pin' || settings.ocr?.engine === 'rapid-ocr') ocrEngine.warmFor(settings.ocr?.recognitionLanguage);

  screenshotWindow.webContents.on('did-finish-load', () => {
    let showConfirmButtons = true;
    try {
      const settings = store.get('settings');
      if (settings?.screenshot?.showConfirmButtons !== undefined) {
        showConfirmButtons = settings.screenshot.showConfirmButtons;
      }
    } catch {}

    screenshotWindow.webContents.send(CHANNELS.SCREENSHOT.CONFIG, {
      showConfirmButtons,
      labels: {
        tips: t('screenshot.overlayTips'),
        cancel: t('screenshot.overlayCancel'),
        confirm: t('screenshot.overlayConfirm'),
      },
    });
    screenshotWindow.focus();
    screenshotWindow.webContents.focus();
  });

  // Escape stays with a newer overlay if one has taken over.
  screenshotWindow.on('closed', () => {
    if (windows.screenshot && windows.screenshot !== screenshotWindow) return;
    try { globalShortcut.unregister('Escape'); } catch {}
  });

  return screenshotData;
}

async function handleScreenshotSelection(bounds) {
  logger.info('Handling screenshot selection:', bounds);
  const fromHotkey = runtime.screenshotFromHotkey;

  try { globalShortcut.unregister('Escape'); } catch {}

  try {
    if (windows.screenshot) {
      windows.screenshot.close();
      windows.screenshot = null;
    }

    const data = screenshotModule.getScreenshotData() || runtime.screenshotData;
    if (!data) {
      throw new Error('No screenshot data available');
    }

    let dataURL;
    if (data.type === 'node-screenshots') {
      dataURL = screenshotModule.processSelection(bounds);
    } else {
      dataURL = screenshotModule.cropFromDesktopCapturer(data, bounds);
    }

    // Kept for the selection window that shows the result.
    runtime.lastScreenshotBounds = {
      x: bounds.x + bounds.width,
      y: bounds.y + bounds.height,
      centerX: bounds.x + bounds.width / 2,
      centerY: bounds.y + bounds.height / 2,
      timestamp: Date.now(),
    };
    logger.debug('Screenshot position saved:', runtime.lastScreenshotBounds);

    runtime.screenshotData = null;
    screenshotModule.clearScreenshotData();
    runtime.screenshotFromHotkey = false;

    const settings = store.get('settings', {});
    const screenshotSettings = settings.screenshot || {};
    const outputMode = screenshotSettings.outputMode || 'pin';

    if (outputMode === 'pin') {
      if (dataURL) pinWindows.createPin(dataURL, bounds);
    } else if (outputMode === 'main') {
      runtime.wasMainWindowVisible = false;
      if (windows.main) {
        windows.main.show();
        windows.main.focus();
      }
      await new Promise(resolve => setTimeout(resolve, 100));
      if (windows.main && dataURL) {
        windows.main.webContents.send(CHANNELS.SCREENSHOT.CAPTURED, dataURL);
      }
    } else {
      // Bubble mode: the main window processes it in the background.
      logger.info('Screenshot bubble mode: processing in background');

      await showSelectionLoading(bounds);

      // The main window must exist for the silent path, but stay hidden.
      if (!windows.main) {
        windowManager.createMainWindow();
        await new Promise(resolve => setTimeout(resolve, 500));
        if (windows.main && !windows.main.isDestroyed()) {
          windows.main.hide();
        }
      }

      if (windows.main && dataURL) {
        windows.main.webContents.send('screenshot-captured-silent', dataURL);
      }
    }

    return dataURL;
  } catch (error) {
    logger.error('Screenshot selection error:', error);
    pinWindows.discardWarm();

    runtime.screenshotData = null;
    screenshotModule.clearScreenshotData();
    restoreMainWindow(fromHotkey);

    return null;
  }
}

module.exports = { startScreenshot, handleScreenshotSelection };
