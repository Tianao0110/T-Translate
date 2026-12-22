// @vitest-environment node
// Screen capture: whole screens stay raw pixels, only the chosen region is
// encoded. The capture library and Electron are stand-ins; no screen is read.

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';

const require = createRequire(import.meta.url);
const DIR = path.resolve(__dirname, '../../../electron/screenshot');

const encoded = [];
let monitors = [];
let displays = [];
let shot;

function fakeImage(label, width, height, origin = [0, 0]) {
  return {
    width,
    height,
    cropSync: (x, y, w, h) => {
      if (x < 0 || y < 0 || w < 1 || h < 1 || x + w > width || y + h > height) throw new Error('crop out of range');
      return fakeImage(label, w, h, [origin[0] + x, origin[1] + y]);
    },
    toPngSync: () => {
      const region = { label, x: origin[0], y: origin[1], width, height };
      encoded.push(region);
      return Buffer.from(JSON.stringify(region));
    },
  };
}

const fakeMonitor = (id, x, y, width, height) => ({
  id: () => id, x: () => x, y: () => y, width: () => width, height: () => height,
  captureImageSync: vi.fn(() => fakeImage(id, width, height)),
});

const display = (x, y, width, height, scaleFactor = 1, screenX = x, screenY = y) => ({
  bounds: { x, y, width, height },
  scaleFactor,
  screenRect: { x: screenX, y: screenY, width: Math.round(width * scaleFactor), height: Math.round(height * scaleFactor) },
});

const regionOf = (dataUrl) => {
  const prefix = 'data:image/png;base64,';
  expect(dataUrl.startsWith(prefix)).toBe(true);
  return JSON.parse(Buffer.from(dataUrl.slice(prefix.length), 'base64').toString());
};

function stub(name, exports) {
  const file = require.resolve(name, { paths: [DIR] });
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

beforeAll(() => {
  stub('electron', {
    app: { getPath: () => path.join(os.tmpdir(), 'tt-unit-tests'), getVersion: () => '0.0.0', isPackaged: false },
    desktopCapturer: {},
    screen: {
      getAllDisplays: () => displays,
      dipToScreenRect: (_, bounds) => displays.find((d) => d.bounds === bounds).screenRect,
    },
  });
  stub('node-screenshots', { Monitor: { all: () => monitors } });
  shot = require('../../../electron/screenshot/screenshot-module.js');
});

beforeEach(() => {
  encoded.length = 0;
  // 2560x1600 at 150 %, and a 1080p screen to its right.
  displays = [display(0, 0, 1707, 1067, 1.5), display(1707, 0, 1920, 1080, 1, 2560, 0)];
  monitors = [fakeMonitor('main', 0, 0, 2560, 1600), fakeMonitor('side', 2560, 0, 1920, 1080)];
});

async function select(bounds) {
  encoded.length = 0;
  shot.setScreenshotData(await shot.captureWithNodeScreenshots(displays, {}));
  expect(encoded).toEqual([]);
  return regionOf(shot.processSelection(bounds));
}

describe('screenshot selection', () => {
  it('encodes the chosen region only, in physical pixels', async () => {
    const region = await select({ x: 100, y: 200, width: 400, height: 100 });

    expect(region).toEqual({ label: 'main', x: 150, y: 300, width: 600, height: 150 });
    expect(encoded).toHaveLength(1);
  });

  it('takes a region on the second screen from that screen', async () => {
    expect(await select({ x: 1807, y: 50, width: 300, height: 200 }))
      .toEqual({ label: 'side', x: 100, y: 50, width: 300, height: 200 });
  });

  it('keeps a region past the edge inside the image', async () => {
    expect(await select({ x: -10, y: -10, width: 100, height: 100 }))
      .toMatchObject({ label: 'main', x: 0, y: 0 });
    expect(await select({ x: 1600, y: 1000, width: 200, height: 200 }))
      .toEqual({ label: 'main', x: 2400, y: 1500, width: 160, height: 100 });
  });

  it('one screen failing leaves the others usable', async () => {
    monitors[0].captureImageSync.mockImplementation(() => { throw new Error('gone'); });

    expect(await select({ x: 1807, y: 50, width: 300, height: 200 })).toMatchObject({ label: 'side' });
  });
});

describe('floating window region', () => {
  it('captures one screen and encodes the region only', async () => {
    const region = regionOf(await shot.captureRegion({ x: 1807, y: 50, width: 300, height: 200 }));

    expect(region).toEqual({ label: 'side', x: 100, y: 50, width: 300, height: 200 });
    expect(encoded).toHaveLength(1);
    expect(monitors[0].captureImageSync).not.toHaveBeenCalled();
  });

  it('a region with no size still yields one pixel', async () => {
    expect(regionOf(await shot.captureRegion({ x: 10, y: 10, width: 0.2, height: 0.2 })))
      .toMatchObject({ width: 1, height: 1 });
  });

  it('answers null when the capture fails', async () => {
    monitors = [];
    expect(await shot.captureRegion({ x: 0, y: 0, width: 10, height: 10 })).toBeNull();
  });
});
