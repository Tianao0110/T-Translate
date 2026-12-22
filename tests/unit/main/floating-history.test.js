// @vitest-environment node
// The floating window's recent-history list: the main process asks the main
// window over a message and hands on its reply. Also its settings, which come
// from the persisted store alone.

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { EventEmitter } from 'events';
import os from 'os';
import path from 'path';

const require = createRequire(import.meta.url);
const IPC = path.resolve(__dirname, '../../../electron/ipc');

const handlers = new Map();
let CHANNELS;
let settings;
let webContents;
let answer;

const getHistory = (...args) => handlers.get(CHANNELS.FLOATING_WINDOW.GET_HISTORY)({}, ...args);
const reply = (payload) => webContents.ipc.emit(CHANNELS.DATA.RECENT_HISTORY_REPLY, {}, payload);

beforeAll(() => {
  const file = require.resolve('electron', { paths: [IPC] });
  require.cache[file] = {
    id: file,
    filename: file,
    loaded: true,
    exports: {
      app: { getPath: () => path.join(os.tmpdir(), 'tt-unit-tests'), getVersion: () => '0.0.0', isPackaged: false },
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn), on: () => {} },
      BrowserWindow: {},
      screen: {},
    },
  };
  ({ CHANNELS } = require('../../../electron/shared/channels'));
  require('../../../electron/ipc/floating-window.js')({
    getMainWindow: () => ({ isDestroyed: () => false, webContents }),
    getFloatingWindow: () => null,
    getSelectionWindow: () => null,
    store: { get: (key, fallback) => (key === 'settings' ? settings : fallback), set: () => {} },
  });
});

beforeEach(() => {
  settings = {};
  answer = ({ requestId, limit }) => reply({ requestId, items: Array.from({ length: limit }, (_, id) => ({ id })) });
  webContents = {
    ipc: new EventEmitter(),
    send: vi.fn((channel, request) => queueMicrotask(() => answer(request))),
  };
});

afterEach(() => vi.useRealTimers());

describe('floating window recent history', () => {
  it('asks the main window and returns its reply', async () => {
    expect(await getHistory(3)).toEqual([{ id: 0 }, { id: 1 }, { id: 2 }]);
    expect(webContents.send).toHaveBeenCalledWith(CHANNELS.DATA.RECENT_HISTORY, { requestId: expect.any(Number), limit: 3 });
    expect(webContents.ipc.listenerCount(CHANNELS.DATA.RECENT_HISTORY_REPLY)).toBe(0);
  });

  it('honours the limit within 1..100, 20 by default', async () => {
    expect(await getHistory()).toHaveLength(20);
    expect(await getHistory(5000)).toHaveLength(100);
    expect(await getHistory(-4)).toHaveLength(1);
    expect(await getHistory(2.9)).toHaveLength(2);
    expect(await getHistory('1); evil(')).toHaveLength(20);
  });

  it('two requests at once each get their own reply', async () => {
    const requests = [];
    answer = (request) => requests.push(request);
    const pending = Promise.all([getHistory(1), getHistory(2)]);
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    reply({ requestId: requests[1].requestId, items: ['second'] });
    reply({ requestId: requests[0].requestId, items: ['first'] });

    expect(await pending).toEqual([['first'], ['second']]);
  });

  it('a window that never answers yields an empty list', async () => {
    vi.useFakeTimers();
    answer = () => {};
    const pending = getHistory();
    await vi.advanceTimersByTimeAsync(2000);

    expect(await pending).toEqual([]);
    expect(webContents.ipc.listenerCount(CHANNELS.DATA.RECENT_HISTORY_REPLY)).toBe(0);
  });
});

describe('floating window settings', () => {
  const getSettings = () => handlers.get(CHANNELS.FLOATING_WINDOW.GET_SETTINGS)({});

  it('carries the persisted language pair', async () => {
    settings = { translation: { sourceLanguage: 'ja', targetLanguage: 'en' } };
    expect(await getSettings()).toMatchObject({ sourceLanguage: 'ja', targetLanguage: 'en' });
  });

  it('falls back to auto and Chinese', async () => {
    expect(await getSettings()).toMatchObject({ sourceLanguage: 'auto', targetLanguage: 'zh' });
  });
});
