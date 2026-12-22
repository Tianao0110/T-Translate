// Screen capture and crop across monitors: node-screenshots first, Electron's
// desktopCapturer as the fallback. Coordinate spaces and the multi-GPU
// heuristics: docs/design/main-process.md §6.

const { desktopCapturer, screen } = require('electron');
const { pickMonitorForRect } = require('./monitor-match');
const logger = require('../platform/logger')('Screenshot');

let nodeScreenshots = null;
try {
  nodeScreenshots = require('node-screenshots');
} catch (e) {
  logger.warn('node-screenshots not available, using the desktopCapturer fallback:', e.message);
}

let screenshotData = null;

function getScreenshotData() {
  return screenshotData;
}

function setScreenshotData(data) {
  screenshotData = data;
}

function clearScreenshotData() {
  screenshotData = null;
}

// node-screenshots versions differ: properties or methods.
const read = (obj, key) => (typeof obj[key] === 'function' ? obj[key]() : obj[key]);

function listMonitors() {
  return nodeScreenshots.Monitor.all().map((monitor) => ({
    id: read(monitor, 'id'),
    x: read(monitor, 'x'),
    y: read(monitor, 'y'),
    width: read(monitor, 'width'),
    height: read(monitor, 'height'),
    monitor,
  }));
}

// Every monitor's pixels stay raw; only the chosen region is encoded.
async function captureWithNodeScreenshots(displays, totalBounds) {
  if (!nodeScreenshots) return null;

  try {
    const monitors = [];
    for (const { monitor, ...info } of listMonitors()) {
      try {
        monitors.push({ ...info, image: monitor.captureImageSync() });
      } catch (e) {
        logger.error('Failed to capture monitor:', info, e);
      }
    }

    if (monitors.length === 0) {
      logger.error('No monitors captured');
      return null;
    }

    logger.debug('Captured monitors:', monitors.map(({ image, ...info }) => info));
    return { type: 'node-screenshots', monitors, displays, totalBounds };
  } catch (error) {
    logger.error('node-screenshots capture failed:', error);
    return null;
  }
}

async function captureWithDesktopCapturer(displays, primaryDisplay, totalBounds, maxScaleFactor) {
  try {
    const captureWidth = Math.round(totalBounds.totalWidth * maxScaleFactor);
    const captureHeight = Math.round(totalBounds.totalHeight * maxScaleFactor);

    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: captureWidth,
        height: captureHeight,
      },
    });

    // A stitched thumbnail that covers only one monitor is a multi-GPU symptom.
    const firstSource = sources[0];
    const thumbSize = firstSource?.thumbnail?.getSize();

    const expectedArea = totalBounds.totalWidth * totalBounds.totalHeight;
    const actualArea = thumbSize ? thumbSize.width * thumbSize.height : 0;
    const areaRatio = actualArea / expectedArea;

    const expectedAspect = totalBounds.totalWidth / totalBounds.totalHeight;
    const actualAspect = thumbSize ? thumbSize.width / thumbSize.height : 0;
    const aspectDiff = Math.abs(expectedAspect - actualAspect);

    const maybeInvalid = displays.length > 1 && (areaRatio < 0.8 || areaRatio > 1.2 || aspectDiff > 0.5);

    logger.debug('desktopCapturer capture:', { thumbSize, areaRatio, aspectDiff, maybeInvalid });

    return {
      type: 'desktopCapturer',
      sources: sources,
      displays: displays,
      primaryDisplay: primaryDisplay,
      totalBounds: totalBounds,
      maybeInvalid: maybeInvalid
    };
  } catch (error) {
    logger.error('desktopCapturer capture failed:', error);
    return null;
  }
}

// The display holding the center of `bounds`, and the capture monitor showing it.
function locate(bounds, displays, monitors) {
  const centerX = bounds.x + bounds.width / 2;
  const centerY = bounds.y + bounds.height / 2;
  const display = displays.find(({ bounds: d }) => (
    centerX >= d.x && centerX < d.x + d.width && centerY >= d.y && centerY < d.y + d.height
  )) || displays[0];
  const rect = screen.dipToScreenRect(null, display.bounds);
  return { display, monitor: pickMonitorForRect(rect, monitors) || monitors[0] };
}

// Cuts `bounds` (Electron logical coordinates) out of one monitor's image and
// encodes only that part. Never smaller than 1 px.
function cropToDataURL(image, bounds, display) {
  const scale = display.scaleFactor;
  const imgWidth = read(image, 'width');
  const imgHeight = read(image, 'height');
  const x = Math.min(Math.max(0, Math.round((bounds.x - display.bounds.x) * scale)), imgWidth - 1);
  const y = Math.min(Math.max(0, Math.round((bounds.y - display.bounds.y) * scale)), imgHeight - 1);
  const width = Math.max(1, Math.min(Math.round(bounds.width * scale), imgWidth - x));
  const height = Math.max(1, Math.min(Math.round(bounds.height * scale), imgHeight - y));

  logger.debug('Crop:', { x, y, width, height, imgWidth, imgHeight, scale });
  const png = image.cropSync(x, y, width, height).toPngSync();
  return `data:image/png;base64,${png.toString('base64')}`;
}

function cropFromNodeScreenshots(data, bounds) {
  const { display, monitor } = locate(bounds, data.displays, data.monitors);
  return cropToDataURL(monitor.image, bounds, display);
}

function cropFromDesktopCapturer(data, bounds) {
  const { sources, displays, totalBounds, maybeInvalid } = data;

  const fullScreenshot = sources[0].thumbnail;
  const screenshotSize = fullScreenshot.getSize();

  // Multi-GPU recovery: pick the display the thumbnail came from by aspect ratio.
  if (maybeInvalid && displays.length > 1) {
    const thumbAspect = screenshotSize.width / screenshotSize.height;

    let matchedDisplay = null;
    let bestMatch = Infinity;

    for (const display of displays) {
      const displayAspect = (display.bounds.width * display.scaleFactor) / (display.bounds.height * display.scaleFactor);
      const diff = Math.abs(thumbAspect - displayAspect);
      if (diff < bestMatch) {
        bestMatch = diff;
        matchedDisplay = display;
      }
    }

    if (matchedDisplay) {
      const relativeX = bounds.x - matchedDisplay.bounds.x;
      const relativeY = bounds.y - matchedDisplay.bounds.y;

      const scaleX = screenshotSize.width / matchedDisplay.bounds.width;
      const scaleY = screenshotSize.height / matchedDisplay.bounds.height;

      const cropBounds = {
        x: Math.round(relativeX * scaleX),
        y: Math.round(relativeY * scaleY),
        width: Math.round(bounds.width * scaleX),
        height: Math.round(bounds.height * scaleY),
      };

      cropBounds.x = Math.max(0, Math.min(cropBounds.x, screenshotSize.width - 1));
      cropBounds.y = Math.max(0, Math.min(cropBounds.y, screenshotSize.height - 1));
      cropBounds.width = Math.max(1, Math.min(cropBounds.width, screenshotSize.width - cropBounds.x));
      cropBounds.height = Math.max(1, Math.min(cropBounds.height, screenshotSize.height - cropBounds.y));

      logger.debug('Crop (multi-GPU):', cropBounds, matchedDisplay.bounds);

      const croppedImage = fullScreenshot.crop(cropBounds);
      return croppedImage.toDataURL();
    }
  }

  const scaleX = screenshotSize.width / totalBounds.totalWidth;
  const scaleY = screenshotSize.height / totalBounds.totalHeight;

  const relativeX = bounds.x - totalBounds.minX;
  const relativeY = bounds.y - totalBounds.minY;

  const cropBounds = {
    x: Math.round(relativeX * scaleX),
    y: Math.round(relativeY * scaleY),
    width: Math.round(bounds.width * scaleX),
    height: Math.round(bounds.height * scaleY),
  };

  cropBounds.x = Math.max(0, Math.min(cropBounds.x, screenshotSize.width - 1));
  cropBounds.y = Math.max(0, Math.min(cropBounds.y, screenshotSize.height - 1));
  cropBounds.width = Math.max(1, Math.min(cropBounds.width, screenshotSize.width - cropBounds.x));
  cropBounds.height = Math.max(1, Math.min(cropBounds.height, screenshotSize.height - cropBounds.y));

  logger.debug('Crop (desktopCapturer):', cropBounds);

  const croppedImage = fullScreenshot.crop(cropBounds);
  return croppedImage.toDataURL();
}

function processSelection(bounds) {
  if (!screenshotData) {
    throw new Error('没有预先截取的屏幕图像');
  }

  if (screenshotData.type === 'node-screenshots') {
    return cropFromNodeScreenshots(screenshotData, bounds);
  } else {
    return cropFromDesktopCapturer(screenshotData, bounds);
  }
}

function isNodeScreenshotsAvailable() {
  return nodeScreenshots !== null;
}

module.exports = {
  getScreenshotData,
  setScreenshotData,
  clearScreenshotData,
  captureWithNodeScreenshots,
  captureWithDesktopCapturer,
  cropFromDesktopCapturer,
  processSelection,
  isNodeScreenshotsAvailable,

  // On-demand capture of one region, for the floating window's OCR.
  async captureRegion(bounds) {
    if (!nodeScreenshots) {
      logger.error('node-screenshots not available for captureRegion');
      return null;
    }

    try {
      const monitors = listMonitors();
      if (monitors.length === 0) {
        logger.error('No monitors found');
        return null;
      }
      const { display, monitor } = locate(bounds, screen.getAllDisplays(), monitors);
      return cropToDataURL(monitor.monitor.captureImageSync(), bounds, display);
    } catch (error) {
      logger.error('captureRegion failed:', error);
      return null;
    }
  }
};
