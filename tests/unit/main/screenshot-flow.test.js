// Screenshot flow (electron/screenshot/flow.js) with the real window manager:
// the main window returns after a failed screenshot, and an overlay that
// closes late leaves the newer one alone.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'module';
import path from 'path';

const require = createRequire(import.meta.url);
const ELECTRON_DIR = path.resolve(__dirname, '../../../electron');

function fakeModule(file, exports) {
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
const fake = (rel, exports) => fakeModule(require.resolve(path.join(ELECTRON_DIR, rel)), exports);

const overlays = [];
class FakeOverlay {
  constructor() {
    this.handlers = {};
    this.webContents = { on: vi.fn(), send: vi.fn(), focus: vi.fn(), setWindowOpenHandler: vi.fn() };
    overlays.push(this);
  }
  on(event, fn) { (this.handlers[event] ||= []).push(fn); }
  // close() is asynchronous in Electron: 'closed' fires only when the test says so.
  close() {}
  emitClosed() { (this.handlers.closed || []).forEach((fn) => fn()); }
  setBounds() {}
  loadFile() {}
  setAlwaysOnTop() {}
  focus() {}
}

const shortcuts = new Map();
const globalShortcut = {
  register: (key, fn) => { shortcuts.set(key, fn); },
  unregister: (key) => { shortcuts.delete(key); },
};
const display = { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 };
const screen = { getAllDisplays: () => [display], getPrimaryDisplay: () => display };

const windows = { main: null, screenshot: null };
const runtime = {};
const capture = {
  isNodeScreenshotsAvailable: () => true,
  captureWithNodeScreenshots: vi.fn(),
  captureWithDesktopCapturer: vi.fn(),
  setScreenshotData: vi.fn(),
  getScreenshotData: vi.fn(),
  clearScreenshotData: vi.fn(),
  processSelection: vi.fn(),
};

fakeModule(require.resolve('electron'), { screen, globalShortcut, BrowserWindow: FakeOverlay, shell: {} });
fake('state', { store: { get: () => ({}) }, runtime, windows });
fake('shared/paths', { preloads: {}, pages: { screenshot: {} } });
fake('screenshot/screenshot-module', capture);
fake('screenshot/pin-windows', { prewarm: vi.fn(), discardWarm: vi.fn(), createPin: vi.fn() });
fake('shared/main-i18n', { t: (key) => key });
fake('ocr/ocr-engine', { warmFor: vi.fn() });
fake('selection/controller', { showSelectionLoading: vi.fn() });
fake('platform/logger', () => ({ info() {}, debug() {}, warn() {}, error() {} }));

const windowManager = require(path.join(ELECTRON_DIR, 'windows/window-manager.js'));
windowManager.init({ store: {}, runtime, windows, isDev: false, logger: {} });
const { startScreenshot, handleScreenshotSelection } = require(path.join(ELECTRON_DIR, 'screenshot/flow.js'));

let main;

// Runs startScreenshot past its 300 ms wait.
async function start(fromHotkey) {
  const result = startScreenshot(fromHotkey);
  result.catch(() => {});
  await vi.advanceTimersByTimeAsync(300);
  return result;
}

beforeEach(() => {
  vi.useFakeTimers();
  overlays.length = 0;
  shortcuts.clear();
  main = { isVisible: () => true, isDestroyed: () => false, hide: vi.fn(), show: vi.fn(), focus: vi.fn() };
  Object.assign(windows, { main, screenshot: null });
  Object.assign(runtime, { screenshotData: null, wasMainWindowVisible: false, screenshotFromHotkey: false });
  capture.captureWithNodeScreenshots.mockReset().mockResolvedValue({ type: 'node-screenshots' });
  capture.captureWithDesktopCapturer.mockReset().mockResolvedValue(null);
  capture.getScreenshotData.mockReset().mockReturnValue({ type: 'node-screenshots' });
  capture.processSelection.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

const failures = {
  'returns nothing': () => capture.captureWithNodeScreenshots.mockResolvedValue(null),
  throws: () => capture.captureWithNodeScreenshots.mockRejectedValue(new Error('capture failed')),
};

describe.each(Object.entries(failures))('capture %s', (name, fail) => {
  beforeEach(() => { fail(); });

  it('shows the main window again when started from the UI', async () => {
    await expect(start(false)).resolves.toBeNull();
    expect(main.hide).toHaveBeenCalled();
    expect(main.show).toHaveBeenCalled();
    expect(main.focus).toHaveBeenCalled();
    expect(runtime.wasMainWindowVisible).toBe(false);
    expect(runtime.screenshotFromHotkey).toBe(false);
    expect(overlays).toHaveLength(0);
  });

  it('leaves the main window hidden when started from the hotkey', async () => {
    await expect(start(true)).resolves.toBeNull();
    expect(main.show).not.toHaveBeenCalled();
    expect(runtime.screenshotFromHotkey).toBe(false);
  });
});

describe('cropping throws', () => {
  beforeEach(() => {
    capture.processSelection.mockImplementation(() => { throw new Error('crop failed'); });
  });

  const select = async (fromHotkey) => {
    await start(fromHotkey);
    return handleScreenshotSelection({ x: 0, y: 0, width: 10, height: 10 });
  };

  it('shows the main window again when started from the UI', async () => {
    await expect(select(false)).resolves.toBeNull();
    expect(main.show).toHaveBeenCalled();
    expect(main.focus).toHaveBeenCalled();
    expect(runtime.wasMainWindowVisible).toBe(false);
  });

  it('leaves the main window hidden when started from the hotkey', async () => {
    await expect(select(true)).resolves.toBeNull();
    expect(main.show).not.toHaveBeenCalled();
    expect(runtime.screenshotFromHotkey).toBe(false);
  });
});

describe('overlay closing', () => {
  it('a late close of the old overlay leaves the new one in place', async () => {
    await start(true);
    await start(true);
    const [first, second] = overlays;
    first.emitClosed();
    expect(windows.screenshot).toBe(second);
    expect(shortcuts.has('Escape')).toBe(true);
  });

  it('an overlay closing by itself releases Escape', async () => {
    await start(true);
    expect(shortcuts.has('Escape')).toBe(true);
    overlays[0].emitClosed();
    expect(windows.screenshot).toBeNull();
    expect(shortcuts.has('Escape')).toBe(false);
  });
});
