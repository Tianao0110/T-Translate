// Paragraph ids restart at 0 in every document and a stopped run still has
// requests out, so a late answer has two ways to land wrong: on another
// document's paragraph, or as a second run over paragraphs already sent.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, waitFor, fireEvent, act } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, fallbackOrOpts) =>
      (typeof fallbackOrOpts === 'string' ? fallbackOrOpts : key),
    i18n: { language: 'zh' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const requests = [];
const waiting = [];
vi.mock('../../../src/translation/stack-client.js', () => ({
  default: {
    onChanged: () => () => {},
    detectLanguages: async (texts) => texts.map(() => ({ language: 'en', inTarget: false })),
    translate: vi.fn((text) => new Promise((resolve) => {
      requests.push(text);
      waiting.push(() => resolve({ success: true, text: `T(${text})` }));
    })),
    ocr: { recognize: vi.fn() },
  },
}));

vi.mock('../../../src/ai/ai-action-runner.js', async (importOriginal) => ({
  ...(await importOriginal()),
  runAiAction: vi.fn(),
  getActionCapabilities: async () => ({ text: false, vision: false }),
}));

const DocumentTranslator = (await import('../../../src/components/DocumentTranslator/index.jsx')).default;

const PARAGRAPHS = 6;
const file = (name) => new File(
  [Array.from({ length: PARAGRAPHS }, (_, i) => `This is ${name} paragraph number ${i} with enough words to translate.`).join('\n\n')],
  `${name}.txt`,
  { type: 'text/plain' }
);
const view = (name) => (
  <DocumentTranslator notify={() => {}} sourceLang="en" targetLang="zh" externalFile={file(name)} />
);

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const answerOne = async () => { waiting.shift()?.(); await settle(); };
const answerAll = async () => { for (let i = 0; i < 40 && waiting.length; i++) await answerOne(); };

const button = (container, label) => [...container.querySelectorAll('button')]
  .find((b) => b.textContent.includes(label) || b.title === label);
const click = async (container, label) => {
  await act(async () => { fireEvent.click(button(container, label)); });
  await settle();
};
const START = 'documentTranslator.actions.start';
const STOP = 'documentTranslator.actions.stop';
const shows = (container, text) => waitFor(() => expect(container.textContent).toContain(text), { timeout: 5000 });
const translations = (container) => [...container.querySelectorAll('.segment-translated')].map((el) => el.textContent);

beforeEach(() => {
  window.electron = undefined;
  localStorage.clear();
  requests.length = 0;
  waiting.length = 0;
});
afterEach(cleanup);

describe('document translation runs', () => {
  it('stopping and starting again sends every paragraph once', async () => {
    const { container } = render(view('alpha'));
    await shows(container, 'alpha paragraph');

    await click(container, START);
    const inFlight = requests.length;
    await click(container, STOP);
    await click(container, START);
    expect(waiting.length).toBeLessThanOrEqual(inFlight * 2);
    await answerAll();

    expect(requests).toHaveLength(PARAGRAPHS);
    expect(new Set(requests).size).toBe(PARAGRAPHS);
    expect(translations(container).filter((s) => s.includes('T(This is alpha'))).toHaveLength(PARAGRAPHS);
  });

  it('a stopped run keeps the answers it was waiting for and asks for no more', async () => {
    const { container } = render(view('alpha'));
    await shows(container, 'alpha paragraph');

    await click(container, START);
    const inFlight = requests.length;
    await click(container, STOP);
    await answerAll();

    expect(requests).toHaveLength(inFlight);
    expect(translations(container).filter((s) => s.includes('T(This is alpha'))).toHaveLength(inFlight);
  });

  it('opening another document mid-run ends the run and drops its late answers', async () => {
    const { container, rerender } = render(view('alpha'));
    await shows(container, 'alpha paragraph');
    await click(container, START);
    const inFlight = requests.length;

    await act(async () => { rerender(view('beta')); });
    await shows(container, 'beta paragraph');
    await answerAll();

    expect(requests).toHaveLength(inFlight);
    expect(container.textContent).not.toContain('T(This is alpha');

    await click(container, START);
    await answerAll();
    expect(translations(container).filter((s) => s.includes('T(This is beta'))).toHaveLength(PARAGRAPHS);
  });
});
