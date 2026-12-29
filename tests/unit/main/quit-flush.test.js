// @vitest-environment node
// Before quitting, the main window gets one chance to save: answered, silent,
// crashed or gone, the app must still quit, and only once.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { createQuitFlush } from '../../../electron/platform/quit-flush.js';

const DONE = 'app:quit-flush-done';

function setup({ window = true, crashed = false } = {}) {
  const ipcMain = new EventEmitter();
  const contents = { send: vi.fn(), isCrashed: () => crashed };
  const win = window ? { isDestroyed: () => false, webContents: contents } : null;
  const logger = { warn: vi.fn() };
  return { ipcMain, contents, logger, flush: createQuitFlush({ ipcMain, getWindow: () => win, logger }) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('quit flush', () => {
  it('holds the quit until the main window has saved', async () => {
    const { flush, contents, ipcMain } = setup();
    const quit = vi.fn();
    expect(flush.ready()).toBe(false);
    flush.run(quit);
    flush.run(quit);
    expect(contents.send).toHaveBeenCalledTimes(1);
    expect(flush.ready()).toBe(false);

    ipcMain.emit(DONE, { sender: {} }); // another window does not count
    await vi.advanceTimersByTimeAsync(10);
    expect(quit).not.toHaveBeenCalled();

    ipcMain.emit(DONE, { sender: contents });
    await vi.advanceTimersByTimeAsync(0);
    expect(quit).toHaveBeenCalledTimes(1);
    expect(flush.ready()).toBe(true);
    expect(ipcMain.listenerCount(DONE)).toBe(0);
  });

  it('quits anyway when the window never answers', async () => {
    const { flush, logger } = setup();
    const quit = vi.fn();
    flush.run(quit);
    await vi.advanceTimersByTimeAsync(1000);
    expect(quit).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('has nothing to wait for without a window or with a crashed one', () => {
    expect(setup({ window: false }).flush.ready()).toBe(true);
    expect(setup({ crashed: true }).flush.ready()).toBe(true);
  });
});
