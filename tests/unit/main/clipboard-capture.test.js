// @vitest-environment node
// Select-to-translate borrows the clipboard: whatever the user had there must
// be back afterwards, and must never be cleared unless it was read first.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createClipboardIO, hasFileFormat } from '../../../electron/platform/clipboard-io.js';
import { createClipboardCapture } from '../../../electron/selection/clipboard-capture.js';

class ClipboardItem {
  constructor(items) { this.items = items; }
}

// Like Electron's: a read item is a live reader, not a copy.
function fakeClipboard(initial = {}) {
  const c = {
    data: { ...initial },
    clears: 0,
    read: async () => [{
      types: Object.keys(c.data),
      getType: async (type) => {
        if (!(type in c.data)) throw new Error(`no ${type}`);
        return new Blob([c.data[type]], { type });
      },
    }],
    readText: async () => c.data['text/plain'] || '',
    clear: () => { c.clears += 1; c.data = {}; },
    write: async ([item]) => {
      const next = {};
      for (const [type, value] of Object.entries(item.items)) next[type] = typeof value === 'string' ? value : await value.text();
      c.data = next;
    },
  };
  return c;
}

function setup(initial, onCopy = () => {}) {
  const clipboard = fakeClipboard(initial);
  const copy = vi.fn(() => onCopy(clipboard));
  const io = createClipboardIO({ clipboard, ClipboardItem });
  return { clipboard, copy, io, capture: createClipboardCapture({ io, copy }) };
}

const run = async (promise) => {
  await vi.advanceTimersByTimeAsync(3000);
  return promise;
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('clipboard capture', () => {
  const RICH = { 'text/plain': '旧文字', 'text/html': '<b>旧</b>', 'text/rtf': '{\\rtf1 old}', 'image/png': 'PNGBYTES' };

  it('returns the selected text and puts every format back', async () => {
    const { capture, clipboard } = setup(RICH, (c) => { c.data = { 'text/plain': ' selected ' }; });
    expect(await run(capture.captureSelectedText())).toMatchObject({ text: 'selected', formats: ['text/plain'] });
    expect(clipboard.data).toEqual(RICH);
  });

  it('puts an image-only clipboard back when nothing was selected', async () => {
    const { capture, clipboard } = setup({ 'image/png': 'SHOT' });
    expect(await run(capture.detectSelectionViaClipboard())).toEqual({ hasSelection: false, text: '' });
    expect(clipboard.data).toEqual({ 'image/png': 'SHOT' });
  });

  it('leaves an empty clipboard empty', async () => {
    const { capture, clipboard } = setup({}, (c) => { c.data = { 'text/plain': 'x y' }; });
    expect((await run(capture.captureSelectedText())).text).toBe('x y');
    expect(clipboard.data).toEqual({});
  });

  it('does not touch copied files', async () => {
    const files = { 'text/uri-list': 'file:///C:/a.txt', 'electron application/osclipboard;format="FileNameW"': 'a' };
    const { capture, clipboard, copy } = setup(files);
    expect(await run(capture.captureSelectedText())).toMatchObject({ text: null, fileClipboard: true });
    expect(await run(capture.detectSelectionViaClipboard())).toEqual({ hasSelection: null, text: '' });
    expect(copy).not.toHaveBeenCalled();
    expect(clipboard.clears).toBe(0);
    expect(clipboard.data).toEqual(files);
  });

  it.each([
    ['the read fails', (c) => { c.read = async () => { throw new Error('busy'); }; }],
    ['one format fails', (c) => { const read = c.read; c.read = async () => [{ ...(await read())[0], getType: async () => { throw new Error('gone'); } }]; }],
    ['the content comes back empty', (c) => { const read = c.read; c.read = async () => [{ ...(await read())[0], getType: async () => new Blob([]) }]; }],
  ])('gives up without clearing when %s', async (_name, breakIt) => {
    const { capture, clipboard, copy } = setup(RICH);
    breakIt(clipboard);
    expect(await run(capture.captureSelectedText())).toEqual({ text: null, formats: [] });
    expect(copy).not.toHaveBeenCalled();
    expect(clipboard.clears).toBe(0);
    expect(clipboard.data).toEqual(RICH);
  });

  it('restores when the synthetic copy throws', async () => {
    const { capture, clipboard } = setup(RICH, () => { throw new Error('no input'); });
    expect((await run(capture.captureSelectedText())).text).toBeNull();
    expect(clipboard.data).toEqual(RICH);
  });

  it('two captures in a row never mix: the second waits for the restore', async () => {
    let n = 0;
    const { capture, clipboard } = setup({ 'text/plain': 'mine' }, (c) => { n += 1; if (n === 2) c.data = { 'text/plain': 'second' }; });
    const [a, b] = await run(Promise.all([capture.captureSelectedText(), capture.captureSelectedText()]));
    expect([a.text, b.text]).toEqual([null, 'second']);
    expect(clipboard.data).toEqual({ 'text/plain': 'mine' });
  });

  it('reuses a fresh capture until the next gesture', async () => {
    const { capture, copy } = setup({}, (c) => { c.data = { 'text/plain': 'word' }; });
    const first = capture.captureSelectedText();
    await vi.advanceTimersByTimeAsync(60);
    await first;
    expect(await capture.captureSelectedText()).toMatchObject({ text: 'word', fromCache: true });
    capture.invalidateCache();
    const again = capture.captureSelectedText();
    await vi.advanceTimersByTimeAsync(60);
    expect((await again).fromCache).toBeUndefined();
    expect(copy).toHaveBeenCalledTimes(2);
  });

  it('knows a file copy by either name', () => {
    expect(hasFileFormat(['text/uri-list'])).toBe(true);
    expect(hasFileFormat(['electron application/osclipboard;format="FileContents"'])).toBe(true);
    expect(hasFileFormat(['text/plain', 'image/png'])).toBe(false);
  });
});
