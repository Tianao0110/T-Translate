// @vitest-environment node
// Document resume data on disk: encrypted, named by hash, gone after a week,
// and never written in incognito mode whatever the window asks.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { makeFakeCrypt } from '../../mocks/crypt.js';

const require = createRequire(import.meta.url);
const Module = require('module');
const { createDocProgress, MAX_AGE_MS } = require('../../../electron/security/doc-progress.js');

const crypt = makeFakeCrypt();
const quiet = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn(), debug: vi.fn() };
const KEY = 'Salary letter.pdf_1024_1700000000000';
const JSON_TEXT = JSON.stringify({ v: 2, segs: [{ id: 0, t: '译文内容', h: 'x' }] });

let root;
let dir;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-docprog-'));
  dir = path.join(root, 'doc-progress');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('doc progress files', () => {
  const make = () => createDocProgress({ dir, crypt, logger: quiet });

  it('round-trips without showing the document name or its text on disk', async () => {
    const progress = make();
    expect(await progress.load(KEY)).toBeNull();
    expect(await progress.save(KEY, JSON_TEXT)).toEqual({ success: true });

    const [name, ...others] = fs.readdirSync(dir);
    expect(others).toEqual([]);
    expect(name).toMatch(/^[0-9a-f]{64}\.enc$/);
    expect(fs.readFileSync(path.join(dir, name), 'utf8')).not.toContain('译文内容');
    expect(await progress.load(KEY)).toBe(JSON_TEXT);
    expect(await progress.load('another file')).toBeNull();
    expect(await progress.stats()).toEqual({ count: 1, bytes: fs.statSync(path.join(dir, name)).size });
  });

  it('remove takes one document, clear takes them all', async () => {
    const progress = make();
    await progress.save('a', '1');
    await progress.save('b', '2');
    await progress.remove('a');
    expect(await progress.load('a')).toBeNull();
    expect(await progress.load('b')).toBe('2');
    await progress.clear();
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('sweep drops what is over a week old, quarantined files included', async () => {
    const progress = make();
    await progress.save('old', '1');
    await progress.save('new', '2');
    const old = fs.readdirSync(dir).map((f) => path.join(dir, f))
      .find((f) => fs.readFileSync(f, 'utf8') === `ENC:${Buffer.from('1').toString('base64')}`);
    const corrupt = path.join(dir, 'x.enc.corrupt-1');
    fs.writeFileSync(corrupt, 'junk');
    const past = (Date.now() - MAX_AGE_MS - 60000) / 1000;
    fs.utimesSync(old, past, past);
    fs.utimesSync(corrupt, past, past);

    await progress.sweep();
    expect(await progress.load('old')).toBeNull();
    expect(await progress.load('new')).toBe('2');
    expect(fs.existsSync(corrupt)).toBe(false);
  });

  it('a save asked for before a clear does not come back after it', async () => {
    const progress = make();
    await Promise.all([progress.save('a', '1'), progress.clear()]);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('works before the folder exists', async () => {
    const progress = make();
    expect(await progress.stats()).toEqual({ count: 0, bytes: 0 });
    expect(await progress.sweep()).toEqual({ success: true });
    expect(await progress.clear()).toEqual({ success: true });
  });
});

describe('doc progress IPC', () => {
  const mainContents = { id: 1 };
  const overlayContents = { id: 2 };

  function register(privacyMode) {
    const handlers = {};
    const load = Module._load;
    Module._load = function (request, ...rest) {
      if (request === 'electron') return { ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } } };
      if (request === '../security/os-crypt') return { osCrypt: () => crypt };
      if (request === '../platform/logger') return () => quiet;
      return load.call(this, request, ...rest);
    };
    try {
      const file = require.resolve('../../../electron/ipc/doc-progress.js');
      delete require.cache[file];
      require(file)({
        app: { getPath: () => root },
        store: { get: () => privacyMode },
        getMainWindow: () => ({ webContents: mainContents }),
      });
    } finally {
      Module._load = load;
    }
    return (channel, sender, ...args) => handlers[`doc-progress:${channel}`]({ sender }, ...args);
  }

  it('serves the main window only', async () => {
    const call = register('standard');
    expect(await call('save', mainContents, KEY, JSON_TEXT)).toEqual({ success: true });
    expect(await call('load', overlayContents, KEY)).toBeNull();
    expect(await call('clear', overlayContents)).toMatchObject({ success: false });
    expect(await call('load', mainContents, KEY)).toBe(JSON_TEXT);
  });

  it('incognito mode writes nothing even when asked to', async () => {
    const call = register('secure');
    expect(await call('save', mainContents, KEY, JSON_TEXT)).toEqual({ success: false, reason: 'secure' });
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('refuses a key that is not a short string', async () => {
    const call = register('standard');
    expect(await call('save', mainContents, { a: 1 }, JSON_TEXT)).toMatchObject({ success: false });
    expect(await call('save', mainContents, 'x'.repeat(2000), JSON_TEXT)).toMatchObject({ success: false });
    expect(await call('load', mainContents, undefined)).toBeNull();
  });
});
