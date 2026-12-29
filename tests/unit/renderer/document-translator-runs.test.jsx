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
// Texts the translation source refuses.
let refuses = () => false;
// How many texts the source says it answers side by side.
let lanes = 0;
vi.mock('../../../src/translation/stack-client.js', () => ({
  default: {
    onChanged: () => () => {},
    detectLanguages: async (texts) => texts.map(() => ({ language: 'en', inTarget: false })),
    translate: vi.fn((text) => new Promise((resolve) => {
      requests.push(text);
      waiting.push(() => resolve(refuses(text)
        ? { success: false, error: 'refused' }
        : { success: true, text: `T(${text})`, ...(lanes ? { lanes } : {}) }));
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
const notify = vi.fn();
const view = (name) => (
  <DocumentTranslator notify={notify} sourceLang="en" targetLang="zh" externalFile={file(name)} />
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
  refuses = () => false;
  lanes = 0;
  notify.mockClear();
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

describe('how many paragraphs are out at once', () => {
  const run = async () => {
    const { container } = render(view('alpha'));
    await shows(container, 'alpha paragraph');
    await click(container, START);
    const counts = [waiting.length];
    await answerOne();
    counts.push(waiting.length);
    await answerAll();
    expect(translations(container)).toHaveLength(PARAGRAPHS);
    return counts;
  };

  it('stays at the setting for a source that says nothing', async () => {
    expect(await run()).toEqual([2, 2]);
  });

  it('goes up to four once the source says it takes four', async () => {
    lanes = 4;
    expect(await run()).toEqual([2, 4]);
  });

  it('one at a time stays one at a time', async () => {
    lanes = 4;
    localStorage.setItem('settings', JSON.stringify({ document: { concurrency: 1 } }));
    expect(await run()).toEqual([1, 1]);
  });
});

describe('what the end of a run says', () => {
  const said = () => notify.mock.calls.map(([message]) => message);
  const DONE = 'documentTranslator.notify.translationComplete';
  const DONE_FAILED = 'documentTranslator.notify.translationCompleteFailed';

  it('names a run with failed paragraphs as such', async () => {
    refuses = (text) => text.includes('number 2');
    const { container } = render(view('alpha'));
    await shows(container, 'alpha paragraph');
    await click(container, START);
    await answerAll();

    expect(notify).toHaveBeenCalledWith(DONE_FAILED, 'warning');
    expect(said()).not.toContain(DONE);
  });

  it('a run without failures is simply complete', async () => {
    const { container } = render(view('alpha'));
    await shows(container, 'alpha paragraph');
    await click(container, START);
    await answerAll();

    expect(notify).toHaveBeenCalledWith(DONE, 'success');
    expect(said()).not.toContain(DONE_FAILED);
  });
});

describe('Word export', () => {
  it('hands the save dialog a real .docx', async () => {
    const saveFile = vi.fn(async () => ({ success: true }));
    window.electron = { dialog: { saveFile } };
    const { container } = render(view('alpha'));
    await shows(container, 'alpha paragraph');
    await click(container, 'documentTranslator.actions.export');
    await click(container, 'documentTranslator.export.bilingualWord');
    await waitFor(() => expect(saveFile).toHaveBeenCalled());

    const { defaultPath, filters, data } = saveFile.mock.calls[0][0];
    expect(defaultPath).toMatch(/\.docx$/);
    expect(filters[0].extensions).toEqual(['docx']);
    expect(String.fromCharCode(...data.slice(0, 2))).toBe('PK');
  });
});

describe('saved progress', () => {
  const NOT_SAVED = 'documentTranslator.notify.progressNotSaved';
  const bridge = (save) => {
    const files = new Map();
    window.electron = {
      docProgress: {
        load: async (key) => files.get(key) ?? null,
        save: vi.fn(async (key, json) => (save ? save() : (files.set(key, json), { success: true }))),
        remove: async (key) => { files.delete(key); },
      },
    };
    return { files, api: window.electron.docProgress };
  };

  it('goes to the main process and comes back when the file is reopened', async () => {
    const { files } = bridge();
    const alpha = file('alpha');
    const open = (f) => <DocumentTranslator notify={notify} sourceLang="en" targetLang="zh" externalFile={f} />;
    const first = render(open(alpha));
    await shows(first.container, 'alpha paragraph');
    await click(first.container, START);
    await answerAll();
    expect(files.size).toBe(1);
    expect(Object.keys(localStorage).filter((k) => k.startsWith('dt_progress_'))).toEqual([]);
    first.unmount();

    const { container } = render(open(alpha));
    await shows(container, 'documentTranslator.restore.found');
    await click(container, 'documentTranslator.restore.restore');
    expect(translations(container).filter((s) => s.includes('T(This is alpha'))).toHaveLength(PARAGRAPHS);
  });

  it('says once that it cannot be saved', async () => {
    const { api } = bridge(() => ({ success: false, reason: 'ENOSPC' }));
    const { container } = render(view('alpha'));
    await shows(container, 'alpha paragraph');
    await click(container, START);
    await answerAll();

    expect(api.save.mock.calls.length).toBeGreaterThan(1);
    expect(notify.mock.calls.filter(([message]) => message === NOT_SAVED)).toHaveLength(1);
  });
});
