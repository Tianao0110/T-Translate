// The result card hides itself after triggerTimeout, but not while it reads
// the translation aloud; the countdown starts over when the reading ends.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, cleanup, fireEvent } from '@testing-library/react';
import React from 'react';

const tts = vi.hoisted(() => ({ report: null, stop: vi.fn() }));
let directCb = null;
let hide;

vi.mock('../../../src/translation/stack-client.js', () => ({
  default: {
    init: () => Promise.resolve(),
    onChanged: () => () => {},
    getVisionCapability: () => Promise.resolve({ available: false }),
    getChatCapability: () => Promise.resolve({ available: false }),
    detectLanguage: () => Promise.resolve({ language: 'en', inTarget: false }),
    translate: () => Promise.resolve({ success: true, text: 'TRANSLATED' }),
    abortRequest: () => {},
  },
}));

vi.mock('../../../src/tts/index.js', () => ({
  default: {
    init: () => Promise.resolve(),
    stop: tts.stop,
    speak: () => Promise.resolve(),
    onStatusChange: (cb) => { tts.report = cb; },
  },
  TTS_STATUS: { IDLE: 'idle', SPEAKING: 'speaking', PAUSED: 'paused', ERROR: 'error' },
}));

vi.mock('../../../src/core/logger.js', () => ({
  default: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_key, fallback) => fallback || _key, i18n: { language: 'zh' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const SelectionTranslator = (await import('../../../src/components/SelectionTranslator/index.jsx')).default;

const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const report = (status) => act(() => tts.report(status));

// A finished card, with the mouse on it.
async function openCard() {
  const { container } = render(<SelectionTranslator />);
  act(() => {
    directCb({
      text: 'first words',
      theme: 'light',
      settings: { triggerTimeout: 4000, minChars: 2, maxChars: 500 },
      translation: { sourceLanguage: 'auto', targetLanguage: 'zh' },
    });
  });
  await wait(100);
  const card = container.querySelector('.sel-card');
  expect(card.textContent).toContain('TRANSLATED');
  fireEvent.mouseEnter(card);
  return card;
}

beforeEach(() => {
  vi.useFakeTimers();
  directCb = null;
  hide = vi.fn();
  tts.stop.mockClear();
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
        hide: (...a) => hide(...a),
      },
    },
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('selection card auto-hide', () => {
  it('hides after the timeout once the mouse has left', async () => {
    const card = await openCard();
    fireEvent.mouseLeave(card);
    await wait(3900);
    expect(hide).not.toHaveBeenCalled();
    await wait(200);
    expect(hide).toHaveBeenCalledTimes(1);
  });

  it.each(['idle', 'error'])('stays while reading, then counts the whole timeout (ends with %s)', async (end) => {
    const card = await openCard();
    report('speaking');
    tts.stop.mockClear();
    fireEvent.mouseLeave(card);
    await wait(30000);
    expect(hide).not.toHaveBeenCalled();
    expect(tts.stop).not.toHaveBeenCalled();

    report(end);
    await wait(3900);
    expect(hide).not.toHaveBeenCalled();
    await wait(200);
    expect(hide).toHaveBeenCalledTimes(1);
  });

  it('stays after the reading while the mouse is on the card', async () => {
    await openCard();
    report('speaking');
    report('idle');
    await wait(30000);
    expect(hide).not.toHaveBeenCalled();
  });
});
