// The main window's translation run: the same outcome streamed or in one
// piece (status, version list, history), and nothing from a run that is no
// longer on screen.

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../src/core/logger.js', () => ({
  default: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn() }),
}));

let answer;
const requests = [];
vi.mock('../../../src/translation/stack-client.js', () => ({
  default: {
    translate: async (text, request) => { requests.push(request); return answer(); },
    translateStream: async (text, request, onText) => { requests.push(request); onText('part'); return answer(); },
    abortRequest: vi.fn(),
  },
}));

const store = (await import('../../../src/stores/translation-store.js')).default;
const mainTranslation = (await import('../../../src/translation/main-translation.js')).default;
const current = () => store.getState().currentTranslation;

const ok = (extra) => () => ({ success: true, text: '你好', provider: 'openai', effectivePrivacyMode: 'standard', ...extra });

describe.each([['streamed', true], ['in one piece', false]])('%s', (_name, stream) => {
  beforeEach(() => {
    requests.length = 0;
    store.setState((draft) => {
      draft.useStreamOutput = stream;
      draft.history = [];
      Object.assign(draft.currentTranslation, { id: null, sourceText: 'hello', translatedText: '', status: 'idle', error: null, versions: [], glossaryApplied: null });
    });
  });

  it('shows the text, starts the version list and writes history', async () => {
    answer = ok({ originalText: '您好', glossaryReplacements: [{ from: '您好', to: '你好' }] });
    expect(await mainTranslation.translate({ template: 'precise' })).toEqual({ success: true, translated: '你好' });
    expect(requests[0].template).toBe('precise');
    expect(current()).toMatchObject({ status: 'success', translatedText: '你好', currentVersionId: 'v1' });
    expect(current().versions).toHaveLength(1);
    expect(current().glossaryApplied.originalText).toBe('您好');
    expect(store.getState().history.map((h) => [h.sourceText, h.translatedText, h.source])).toEqual([['hello', '你好', 'main']]);
  });

  it('writes no history in incognito mode', async () => {
    answer = ok({ effectivePrivacyMode: 'secure' });
    await mainTranslation.translate();
    expect(current().translatedText).toBe('你好');
    expect(store.getState().history).toEqual([]);
  });

  it('a failure shows its reason and writes nothing', async () => {
    answer = () => ({ success: false, error: 'key invalid' });
    expect(await mainTranslation.translate()).toEqual({ success: false, error: 'key invalid' });
    expect(current()).toMatchObject({ status: 'error', error: 'key invalid' });
    expect(store.getState().history).toEqual([]);
  });

  it('a run whose text was cleared changes nothing', async () => {
    answer = () => { store.getState().clearCurrent(); return ok()(); };
    await mainTranslation.translate();
    expect(current().translatedText).toBe('');
    expect(store.getState().history).toEqual([]);
  });
});
