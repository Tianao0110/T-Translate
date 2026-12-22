// @vitest-environment node
// controller.js over fakes: the timers one card leaves behind never close the
// next one in the shared window, and a throwing mouse handler does not cost
// the hook.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from 'vitest';
import { createRequire } from 'module';
import { EventEmitter } from 'events';
import path from 'path';

const require = createRequire(import.meta.url);
const SELECTION = path.resolve(__dirname, '../../../electron/selection');

function fakeModule(id, exports) {
  const file = require.resolve(id, { paths: [SELECTION] });
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

const store = { get: (_key, fallback) => fallback, set: vi.fn(), onDidChange: () => () => {} };
const runtime = {};
const windows = {};
const hook = Object.assign(new EventEmitter(), { start: vi.fn(), stop: vi.fn() });
const windowManager = {
  // One shared window, as the real one: reused until it is closed or frozen.
  createSelectionWindow: () => {
    if (!windows.selection || windows.selection.isDestroyed() || windows.selection._isFrozen) {
      windows.selection = makeWindow();
    }
    return windows.selection;
  },
  isPointInSelectionWindows: vi.fn(() => false),
};

function makeWindow() {
  let destroyed = false;
  return {
    isDestroyed: () => destroyed,
    close: vi.fn(() => { destroyed = true; }),
    show: vi.fn(),
    hide: vi.fn(),
    setBounds: vi.fn(),
    isVisible: () => true,
    getBounds: () => ({ x: 0, y: 0, width: 40, height: 40 }),
    webContents: { send: vi.fn(), isLoading: () => false, once: vi.fn() },
  };
}

let controller;

beforeAll(() => {
  // One clock for the whole file: the gesture state machine keeps the first one it sees.
  vi.useFakeTimers();
  const display = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  fakeModule('electron', { screen: { getDisplayNearestPoint: () => display, getCursorScreenPoint: () => ({ x: 500, y: 500 }) } });
  fakeModule('../state', { store, runtime, windows });
  fakeModule('../shared/main-i18n', { t: (key) => key });
  fakeModule('../platform/native-helper', {
    isCapsLockOn: () => false,
    hasTextSelection: () => ({ hasSelection: true, method: 'fake' }),
    getForegroundWindowSnapshot: () => null,
    getForegroundClassName: () => '',
  });
  fakeModule('../ipc/selection', { fetchSelectedText: async () => 'text' });
  fakeModule('../windows/window-manager', windowManager);
  fakeModule('../screenshot/pin-windows', { isPointInPins: () => false });
  fakeModule('../windows/tray-manager', { updateTrayMenu: vi.fn() });
  fakeModule('./clipboard-capture', { invalidateCache: vi.fn(), detectSelectionViaClipboard: async () => ({ hasSelection: false }) });
  fakeModule('../platform/logger', () => ({ debug() {}, info() {}, warn() {}, error() {}, success() {} }));
  fakeModule('uiohook-napi', { uIOhook: hook });
  controller = require(path.join(SELECTION, 'controller.js'));
});

beforeEach(() => {
  vi.advanceTimersByTime(5000);
  windows.selection = null;
  hook.stop.mockClear();
  Object.assign(runtime, { selectionEnabled: false, selectionHook: null, screenshotSelectionWindow: null });
  controller.toggleSelectionTranslate();
});

afterEach(() => {
  if (runtime.selectionEnabled) controller.toggleSelectionTranslate();
  vi.clearAllTimers();
});

afterAll(() => vi.useRealTimers());

// A drag in a straight line, sampled the way the real hook delivers it. Each
// one starts on its own row, so it never reads as a multi-click.
let row = 100;
async function dragSelect() {
  const { screen } = require(require.resolve('electron', { paths: [SELECTION] }));
  let x = 500;
  row += 60;
  const y = row;
  screen.getCursorScreenPoint = () => ({ x, y });
  hook.emit('mousedown', { button: 1 });
  for (let i = 0; i < 6; i += 1) {
    await vi.advanceTimersByTimeAsync(30);
    x += 30;
    hook.emit('mousemove', {});
  }
  hook.emit('mouseup', { button: 1 });
  await vi.advanceTimersByTimeAsync(100);
}

const area = { x: 10, y: 10, width: 100, height: 50 };
const shownTriggers = () => (windows.selection?.webContents.send.mock.calls || []).filter(([channel]) => /trigger/.test(channel)).length;

describe('timers left behind by an earlier card', () => {
  it('the error card closes after 4 s when nothing else happens', async () => {
    await controller.showSelectionLoading(area);
    const win = windows.selection;
    controller.hideSelectionLoading('failed');

    await vi.advanceTimersByTimeAsync(4100);
    expect(win.close).toHaveBeenCalledTimes(1);
  });

  it('a selection made while the error shows keeps its own card', async () => {
    await controller.showSelectionLoading(area);
    controller.hideSelectionLoading('failed');
    await vi.advanceTimersByTimeAsync(1000);
    await dragSelect();
    expect(shownTriggers()).toBe(1);

    await vi.advanceTimersByTimeAsync(10000);
    expect(windows.selection.close).not.toHaveBeenCalled();
  });

  it('the loading timeout does not take over a newer card', async () => {
    await controller.showSelectionLoading(area);
    await vi.advanceTimersByTimeAsync(1000);
    await dragSelect();
    expect(shownTriggers()).toBe(1);

    await vi.advanceTimersByTimeAsync(30000);
    expect(windows.selection.close).not.toHaveBeenCalled();
  });

  it('a pinned error card stays', async () => {
    await controller.showSelectionLoading(area);
    const win = windows.selection;
    controller.hideSelectionLoading('failed');
    win._isFrozen = true;

    await vi.advanceTimersByTimeAsync(10000);
    expect(win.close).not.toHaveBeenCalled();
  });
});

describe('mouse hook', () => {
  it('survives a handler that throws and takes the next selection', async () => {
    windowManager.isPointInSelectionWindows.mockImplementationOnce(() => { throw new Error('native call failed'); });
    expect(() => hook.emit('mousedown', { button: 1 })).not.toThrow();
    expect(hook.stop).not.toHaveBeenCalled();

    await dragSelect();
    expect(shownTriggers()).toBe(1);
  });
});
