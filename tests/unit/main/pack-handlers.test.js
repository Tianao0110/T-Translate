// @vitest-environment node
// The settings pages' pack handlers: download, cancel, list and remove.

import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { createPackHandlers } = require('../../../electron/ipc/pack-handlers.js');

function setup() {
  const send = vi.fn();
  const logger = { info: vi.fn(), error: vi.fn() };
  const downloads = createPackHandlers({
    progressChannel: 'progress',
    getMainWindow: () => ({ isDestroyed: () => false, webContents: { send } }),
    logger,
  });
  // Runs until cancelled or finished by the test.
  const manager = {
    downloadPack: vi.fn((packId, onProgress, { signal }) => new Promise((resolve, reject) => {
      onProgress(10, 'downloading');
      manager.finish = resolve;
      signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { code: 'DOWNLOAD_CANCELLED' })));
    })),
  };
  return { downloads, manager, send, logger };
}

describe('pack downloads', () => {
  it('cancel ends the running download and clears its progress', async () => {
    const { downloads, manager, send, logger } = setup();
    const result = downloads.start(manager, 'korean');

    expect(downloads.cancel('korean')).toBe(true);

    await expect(result).resolves.toMatchObject({ success: false, errorCode: 'DOWNLOAD_CANCELLED' });
    expect(send).toHaveBeenNthCalledWith(1, 'progress', { packId: 'korean', progress: 10, phase: 'downloading' });
    expect(send).toHaveBeenLastCalledWith('progress', { packId: 'korean', progress: -1, phase: 'error' });
    expect(logger.error).not.toHaveBeenCalled();
    expect(downloads.cancel('korean')).toBe(false);
  });

  it('cancel touches only the pack it names', async () => {
    const { downloads, manager } = setup();
    const result = downloads.start(manager, 'korean');

    expect(downloads.cancel('tamil')).toBe(false);
    manager.finish({ success: true });

    await expect(result).resolves.toEqual({ success: true });
  });

  it('a second request joins the running download; a later one starts anew', async () => {
    const { downloads, manager } = setup();
    const first = downloads.start(manager, 'korean');
    const second = downloads.start(manager, 'korean');
    manager.finish({ success: true });

    expect(await Promise.all([first, second])).toEqual([{ success: true }, { success: true }]);
    expect(manager.downloadPack).toHaveBeenCalledTimes(1);

    downloads.start(manager, 'korean');
    expect(manager.downloadPack).toHaveBeenCalledTimes(2);
  });

  it('a refusal comes back with its code', async () => {
    const { downloads } = setup();
    const manager = { downloadPack: async () => { throw Object.assign(new Error('offline-mode'), { code: 'OFFLINE_BLOCKED' }); } };

    await expect(downloads.start(manager, 'korean')).resolves.toEqual({
      success: false, error: 'offline-mode', errorCode: 'OFFLINE_BLOCKED',
    });
  });

  it('list and remove answer a refusal with its code', async () => {
    const { downloads } = setup();
    const blocked = Object.assign(new Error('offline'), { code: 'OFFLINE_BLOCKED' });
    const packManager = { listPacks: async (options) => ({ packs: [], options }), removePack: async () => { throw blocked; } };
    expect(await downloads.list(packManager)).toEqual({ success: true, packs: [], options: {} });
    expect(await downloads.remove(packManager, 'korean')).toEqual({ success: false, error: 'offline', errorCode: 'OFFLINE_BLOCKED' });
  });
});
