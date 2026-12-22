// @vitest-environment node
// The floating window's recent-history list is read from the main window's
// live store; the renderer-supplied limit never reaches the script as text.

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { createRequire } from 'module';
import path from 'path';

const require = createRequire(import.meta.url);
const IPC = path.resolve(__dirname, '../../../electron/ipc');

const handlers = new Map();
const scripts = [];
let state;
let register;
let CHANNELS;

const fakeWindow = { __TRANSLATION_STORE__: { getState: () => state } };
const mainWindow = {
  isDestroyed: () => false,
  webContents: {
    executeJavaScript: async (script) => {
      scripts.push(script);
      const run = new Function('window', 'localStorage', 'return ' + script.trim());
      return run(fakeWindow, { getItem: () => null });
    },
  },
};

const entry = (n, extra) => ({
  id: `h${n}`,
  sourceText: `source ${n}`,
  translatedText: `translated ${n}`,
  timestamp: 1000 + n,
  sourceLanguage: 'en',
  targetLanguage: 'zh',
  ...extra,
});

const getHistory = (...args) => handlers.get(CHANNELS.FLOATING_WINDOW.GET_HISTORY)({}, ...args);

beforeAll(() => {
  const file = require.resolve('electron', { paths: [IPC] });
  require.cache[file] = {
    id: file,
    filename: file,
    loaded: true,
    exports: {
      app: { getPath: () => path.join(IPC, 'no-such-dir'), getVersion: () => '0.0.0', isPackaged: false },
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn), on: () => {} },
      BrowserWindow: {},
      screen: {},
    },
  };
  ({ CHANNELS } = require('../../../electron/shared/channels'));
  register = require('../../../electron/ipc/floating-window.js');
  const ctx = {
    getMainWindow: () => mainWindow,
    getFloatingWindow: () => null,
    getSelectionWindow: () => null,
    store: { get: (k, d) => d, set: () => {} },
  };
  (register.register || register)(ctx);
});

beforeEach(() => {
  scripts.length = 0;
  state = { history: Array.from({ length: 120 }, (_, i) => entry(i)), _savedHistory: null };
});

describe('floating window recent history', () => {
  it('returns the entries of the live store', async () => {
    state.history = [entry(1), entry(2, { kind: 'understand' })];

    expect(await getHistory()).toEqual([
      { id: 'h1', source: 'source 1', translated: 'translated 1', timestamp: 1001, sourceLang: 'en', targetLang: 'zh', kind: undefined },
      { id: 'h2', source: 'source 2', translated: 'translated 2', timestamp: 1002, sourceLang: 'en', targetLang: 'zh', kind: 'understand' },
    ]);
  });

  it('honours the limit within 1..100, 20 by default', async () => {
    expect(await getHistory(3)).toHaveLength(3);
    expect(await getHistory()).toHaveLength(20);
    expect(await getHistory(5000)).toHaveLength(100);
    expect(await getHistory(-4)).toHaveLength(1);
    expect(await getHistory(2.9)).toHaveLength(2);
  });

  it('keeps a non-numeric limit out of the script', async () => {
    expect(await getHistory('1); evil(')).toHaveLength(20);
    expect(scripts[0]).not.toContain('evil');
  });

  it('never returns the history stashed by incognito mode', async () => {
    state = { history: [], _savedHistory: [entry(9)] };

    expect(await getHistory()).toEqual([]);
    expect(scripts[0]).not.toContain('_savedHistory');
  });
});
