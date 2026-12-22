// Auto-refresh over an unchanged frame: skipped once it is translated, tried
// again after a failure, and left alone after the third one.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../../src/translation/stack-client.js', () => ({
  default: {
    ocr: { recognize: vi.fn() },
    detectLanguage: vi.fn(async () => ({ language: 'en', inTarget: false })),
    translate: vi.fn(),
  },
}));

import stack from '../../../src/translation/stack-client.js';
import pipeline from '../../../src/floating/pipeline.js';
import useSessionStore from '../../../src/stores/session.js';
import useConfigStore from '../../../src/stores/config.js';

const frame = (text) => `data:image/png;base64,${btoa(text)}`;
const ok = { success: true, text: '你好，世界', provider: 'fake' };
const failed = { success: false, error: 'offline' };
const read = (text) => ({ success: true, text, blocks: [], rawBlocks: [] });

let screen;
const tick = () => pipeline.runFromCapture({ x: 0, y: 0, width: 300, height: 100, keepDedup: true });
const manual = () => pipeline.runFromCapture({ x: 0, y: 0, width: 300, height: 100, keepDedup: false });

beforeEach(() => {
  screen = frame('first frame');
  window.electron = {
    floatingWindow: {
      captureRegion: vi.fn(async () => ({ success: true, imageData: screen, scaleFactor: 1 })),
      addToHistory: vi.fn(),
    },
  };
  useConfigStore.setState({ targetLanguage: 'zh', floatingDisplayMode: 'unified', understandMode: false });
  stack.ocr.recognize.mockReset().mockResolvedValue(read('Hello world, this is a test.'));
  stack.translate.mockReset().mockResolvedValue(ok);
  pipeline.resetCache();
});

afterEach(() => {
  delete window.electron;
});

describe('auto-refresh retries', () => {
  it('skips an unchanged frame that was translated', async () => {
    for (let i = 0; i < 4; i += 1) await tick();
    expect(stack.ocr.recognize).toHaveBeenCalledTimes(1);
    expect(stack.translate).toHaveBeenCalledTimes(1);
  });

  it('translates the unchanged frame once the failure has passed', async () => {
    stack.translate.mockResolvedValueOnce(failed);
    await tick();
    expect(useSessionStore.getState().status).toBe('error');

    await tick();
    expect(useSessionStore.getState().translatedText).toBe('你好，世界');
    await tick();
    expect(stack.translate).toHaveBeenCalledTimes(2);
  });

  it('retries a failed recognition too', async () => {
    stack.ocr.recognize.mockResolvedValueOnce({ success: false, error: 'busy' });
    await tick();
    await tick();
    expect(stack.ocr.recognize).toHaveBeenCalledTimes(2);
    expect(useSessionStore.getState().translatedText).toBe('你好，世界');
  });

  it('stops after three failures until the content changes', async () => {
    stack.translate.mockResolvedValue(failed);
    for (let i = 0; i < 8; i += 1) await tick();
    expect(stack.translate).toHaveBeenCalledTimes(3);

    screen = frame('second frame');
    stack.ocr.recognize.mockResolvedValue(read('Another line of text to translate.'));
    await tick();
    expect(stack.translate).toHaveBeenCalledTimes(4);
  });

  it('counts the same text once even when the picture flickers', async () => {
    stack.translate.mockResolvedValue(failed);
    for (let i = 0; i < 8; i += 1) {
      screen = frame(`flicker ${i}`);
      await tick();
    }
    expect(stack.translate).toHaveBeenCalledTimes(3);
  });

  it('a manual capture starts the count over', async () => {
    stack.translate.mockResolvedValue(failed);
    for (let i = 0; i < 4; i += 1) await tick();
    await manual();
    await tick();
    expect(stack.translate).toHaveBeenCalledTimes(5);
  });

  it('retries when one pane of a scattered layout failed', async () => {
    useConfigStore.setState({ floatingDisplayMode: 'scattered' });
    const block = (text, y) => ({ text, bbox: { x: 10, y, width: 80, height: 16 } });
    const blocks = [block('Open the settings page', 10), block('Close this window now', 70)];
    stack.ocr.recognize.mockResolvedValue({ success: true, text: 'x', blocks, rawBlocks: blocks });
    stack.translate.mockResolvedValueOnce(failed);

    await tick();
    const first = stack.translate.mock.calls.length;
    await tick();
    expect(stack.translate.mock.calls.length).toBe(first * 2);
    expect(useSessionStore.getState().childPanes.every((p) => p.status === 'done')).toBe(true);
    await tick();
    expect(stack.translate.mock.calls.length).toBe(first * 2);
  });
});
