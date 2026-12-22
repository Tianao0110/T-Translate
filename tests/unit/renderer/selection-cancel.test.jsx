// A new selection cancels the request behind the previous card, and nothing
// more is sent for the old text.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import React from 'react';

const stack = vi.hoisted(() => ({
  translate: vi.fn(),
  chatCompletion: vi.fn(),
  abortRequest: vi.fn(),
  getChatCapability: vi.fn(),
}));
let directCb = null;

vi.mock('../../../src/translation/stack-client.js', () => ({
  default: {
    init: () => Promise.resolve(),
    onChanged: () => () => {},
    getVisionCapability: () => Promise.resolve({ available: false }),
    detectLanguage: (_text, targetLang) => Promise.resolve({ language: 'en', inTarget: targetLang === 'en' }),
    getChatCapability: (...a) => stack.getChatCapability(...a),
    translate: (...a) => stack.translate(...a),
    chatCompletion: (...a) => stack.chatCompletion(...a),
    abortRequest: (...a) => stack.abortRequest(...a),
  },
}));

vi.mock('../../../src/tts/index.js', () => ({
  default: { init: vi.fn(() => Promise.resolve()), stop: vi.fn(), speak: vi.fn(), onStatusChange: vi.fn() },
  TTS_STATUS: { IDLE: 'idle', SPEAKING: 'speaking', STOPPED: 'stopped' },
}));

vi.mock('../../../src/core/logger.js', () => ({
  default: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_key, fallback) => fallback || _key, i18n: { language: 'zh' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const SelectionTranslator = (await import('../../../src/components/SelectionTranslator/index.jsx')).default;

const tick = (ms) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

async function select(text) {
  act(() => {
    directCb({
      text,
      theme: 'light',
      settings: { triggerTimeout: 0, minChars: 2, maxChars: 500, autoExplain: true },
      translation: { sourceLanguage: 'auto', targetLanguage: 'zh' },
    });
  });
  await tick(30);
}

beforeEach(() => {
  directCb = null;
  stack.translate.mockReset().mockResolvedValue({ success: true, text: 'TRANSLATED' });
  stack.chatCompletion.mockReset();
  stack.abortRequest.mockReset();
  stack.getChatCapability.mockReset().mockResolvedValue({ available: false });
  global.window = Object.assign(global.window || {}, {
    electron: {
      selection: {
        onShowTrigger: () => () => {},
        onShowResult: () => () => {},
        onShowDirect: (cb) => { directCb = cb; return () => {}; },
        addToHistory: vi.fn(),
        notifyDestroyed: () => {},
        getWindowId: () => Promise.resolve(0),
        applyShowSource: () => {},
      },
    },
  });
});

afterEach(() => {
  cleanup();
});

describe('selection card: one request per session', () => {
  it('a new selection cancels the request still running, once', async () => {
    let answerFirst;
    stack.translate.mockImplementationOnce(() => new Promise((r) => { answerFirst = r; }));
    const { container } = render(<SelectionTranslator />);

    await select('first words');
    const { requestId } = stack.translate.mock.calls[0][2];
    expect(requestId).toBeTruthy();
    expect(stack.abortRequest).not.toHaveBeenCalled();

    await select('second words');
    expect(stack.abortRequest.mock.calls).toEqual([[requestId]]);
    expect(stack.translate.mock.calls.map((c) => c[0])).toEqual(['first words', 'second words']);

    answerFirst({ success: false, cancelled: true, error: '已取消' });
    await tick(20);
    expect(container.textContent).toContain('TRANSLATED');

    // Both are finished: nothing left to cancel.
    await select('third words');
    expect(stack.abortRequest).toHaveBeenCalledTimes(1);
  });

  it('a retry waiting for its turn is dropped with its session', async () => {
    stack.translate.mockResolvedValueOnce({ success: false, error: 'net::ERR_CONNECTION_RESET (openai)', provider: 'openai' });
    render(<SelectionTranslator />);
    await select('first words');
    await select('second words');
    await tick(1100);
    expect(stack.translate.mock.calls.map((c) => c[0])).toEqual(['first words', 'second words']);
  });

  it('a network failure is retried once, a wrong key is not and says so', async () => {
    stack.translate.mockResolvedValueOnce({ success: false, error: 'net::ERR_CONNECTION_RESET (openai)', provider: 'openai' });
    const { container } = render(<SelectionTranslator />);
    await select('first words');
    await tick(1100);
    expect(stack.translate).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('TRANSLATED');

    stack.translate.mockReset().mockResolvedValue({ success: false, error: 'Incorrect API key provided (openai)', provider: 'openai' });
    await select('second words');
    await tick(1100);
    expect(stack.translate).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('OpenAI API Key');
  });

  it('an explanation is cancelled too, and the old text is not translated instead', async () => {
    let answerChat;
    stack.getChatCapability.mockResolvedValue({ available: true, providerId: 'openai', providerName: 'OpenAI' });
    stack.chatCompletion.mockImplementationOnce(() => new Promise((r) => { answerChat = r; }));
    render(<SelectionTranslator />);
    await tick(20);

    await select('const total = items.reduce((sum, i) => sum + i.price, 0);');
    const { requestId } = stack.chatCompletion.mock.calls[0][2];
    await select('second words');
    expect(stack.abortRequest.mock.calls).toEqual([[requestId]]);

    answerChat({ success: false, error: 'aborted' });
    await tick(20);
    expect(stack.translate.mock.calls.map((c) => c[0])).toEqual(['second words']);
  });
});
