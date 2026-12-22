// The panel's Stop button: the request is cancelled in the main process, the
// panel is free at once, and a late answer changes nothing.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, act } from '@testing-library/react';

vi.mock('../../../src/core/logger.js', () => ({
  default: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn() }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => (typeof fallback === 'string' ? fallback : key), i18n: { language: 'zh' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

vi.mock('../../../src/ai/ai-action-runner.js', async (importOriginal) => ({
  ...(await importOriginal()),
  runAiAction: vi.fn(),
  getActionCapabilities: async () => ({ text: false, vision: false }),
}));

// One bridge for the file: stack-client hooks its frame listener only once.
let pushFrame;
let answer;
const aborted = [];
let streams = 0;
window.electron = {
  stack: {
    onStreamChunk: (cb) => { pushFrame = cb; },
    onChanged: () => () => {},
    streamStart: async () => ({ streamId: `st_${++streams}` }),
    translate: vi.fn(() => new Promise((resolve) => { answer = resolve; })),
    abort: vi.fn(async (id) => { aborted.push(id); return { ok: true }; }),
  },
};

const useTranslationStore = (await import('../../../src/stores/translation-store.js')).default;
const TranslationPanel = (await import('../../../src/components/TranslationPanel/index.jsx')).default;

const state = () => useTranslationStore.getState();
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const notify = vi.fn();

async function startTranslating({ stream }) {
  useTranslationStore.setState((draft) => {
    draft.useStreamOutput = stream;
    draft.history = [];
    draft.currentTranslation.sourceText = 'a long text';
    draft.currentTranslation.translatedText = '';
    draft.currentTranslation.status = 'idle';
  });
  const { container } = render(
    <TranslationPanel showNotification={notify} screenshotData={null} onScreenshotProcessed={() => {}} />
  );
  await act(async () => { fireEvent.click(container.querySelector('.translate-btn')); });
  await settle();
  return container;
}

beforeEach(() => {
  aborted.length = 0;
  notify.mockClear();
});
afterEach(cleanup);

describe('Stop button', () => {
  it('stream: keeps what came in, cancels the request, saves nothing', async () => {
    const container = await startTranslating({ stream: true });
    const streamId = `st_${streams}`;
    await act(async () => { pushFrame({ streamId, kind: 'chunk', text: 'half' }); });
    expect(container.querySelector('.translate-btn').textContent).toBe('translation.stop');

    await act(async () => { fireEvent.click(container.querySelector('.translate-btn')); });
    await settle();
    expect(aborted).toEqual([streamId]);
    expect(state().currentTranslation.status).toBe('idle');
    expect(container.querySelector('.translate-btn').textContent).toBe('translation.translate');

    await act(async () => {
      pushFrame({ streamId, kind: 'chunk', text: 'half and more' });
      pushFrame({ streamId, kind: 'done', result: { success: true, text: 'the whole text' } });
    });
    await settle();
    expect(state().currentTranslation.translatedText).toBe('half');
    expect(state().history).toHaveLength(0);
    expect(notify).not.toHaveBeenCalled();
  });

  it('one-shot: cancels by its own request id and drops the late answer', async () => {
    const container = await startTranslating({ stream: false });
    const { requestId } = window.electron.stack.translate.mock.calls.at(-1)[0];

    await act(async () => { fireEvent.click(container.querySelector('.translate-btn')); });
    await settle();
    expect(aborted).toEqual([requestId]);
    expect(state().currentTranslation.status).toBe('idle');

    await act(async () => { answer({ success: true, text: 'late' }); });
    await settle();
    expect(state().currentTranslation.translatedText).toBe('');
    expect(state().history).toHaveLength(0);
    expect(notify).not.toHaveBeenCalled();
  });

  it('the second click of a double click on Translate does not stop it', async () => {
    const container = await startTranslating({ stream: true });
    await act(async () => { fireEvent.click(container.querySelector('.translate-btn'), { detail: 2 }); });
    await settle();
    expect(aborted).toEqual([]);
    expect(state().currentTranslation.status).toBe('translating');
  });

  it('translating again after a stop works', async () => {
    const container = await startTranslating({ stream: true });
    await act(async () => { fireEvent.click(container.querySelector('.translate-btn')); });
    await settle();
    await act(async () => { fireEvent.click(container.querySelector('.translate-btn')); });
    await settle();
    await act(async () => {
      pushFrame({ streamId: `st_${streams}`, kind: 'done', result: { success: true, text: 'second try' } });
    });
    await settle();
    expect(state().currentTranslation.translatedText).toBe('second try');
    expect(state().currentTranslation.status).toBe('success');
  });
});
