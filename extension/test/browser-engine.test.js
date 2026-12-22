// The browser's translator as a fallback, over a stand-in Translator: needing
// a click first, languages told apart, lines kept, and pairs it cannot do.

import { describe, it, expect, vi } from 'vitest';
import { createBrowserEngine } from '../src/page-translate/browser-engine.js';

const EN = 'This is a sentence in English.';
const FR = 'Ceci est une phrase en français.';
const ZH = '这是一句用中文写的比较长的话，已经不用再翻译了，真的不用。';

function fake({ states = {} } = {}) {
  const state = { en: 'downloadable', fr: 'downloadable', ...states };
  const api = {
    availability: vi.fn(async ({ sourceLanguage }) => state[sourceLanguage]),
    create: vi.fn(async ({ sourceLanguage, targetLanguage, monitor }) => {
      monitor?.({ addEventListener: (_n, fn) => fn({ loaded: 0.5 }) });
      state[sourceLanguage] = 'available';
      return { translate: async (x) => `${sourceLanguage}>${targetLanguage}:${x}` };
    }),
  };
  const detect = async (text) => {
    const language = /[\u4e00-\u9fff]/.test(text) ? 'zh' : /[çé]|phrase/.test(text) ? 'fr' : 'en';
    return { isReliable: true, languages: [{ language, percentage: 95 }] };
  };
  return { api, detect };
}
const engineOf = (opts, extra = {}) => {
  const { api, detect } = fake(opts);
  const engine = createBrowserEngine({ api, detect, sample: () => EN, pageLang: () => 'en', ...extra });
  engine.setTarget('zh');
  return { engine, api };
};

describe('browser engine', () => {
  it('asks for a click first, then translates by itself', async () => {
    const { engine, api } = engineOf();
    await expect(engine.translate([EN])).rejects.toMatchObject({ code: 'needs-click' });
    expect(api.create).not.toHaveBeenCalled();
    const progress = [];
    await engine.prepare((x) => progress.push(x));
    expect(progress).toEqual([0.5]);
    expect(await engine.translate([EN])).toEqual([`en>zh:${EN}`]);
    expect(api.create).toHaveBeenCalledTimes(1);
  });

  it('text too short to tell counts as the page’s language', async () => {
    const { engine } = engineOf({ states: { en: 'available' } });
    expect(await engine.translate(['About us'])).toEqual(['en>zh:About us']);
  });

  it('keeps lines apart', async () => {
    const { engine } = engineOf({ states: { en: 'available' } });
    expect(await engine.translate([`${EN}\n\n${EN}`])).toEqual([`en>zh:${EN}\n\nen>zh:${EN}`]);
  });

  it('leaves the target language, and a second language without its pack, as they are', async () => {
    const { engine } = engineOf({ states: { en: 'available' } });
    expect(await engine.translate([EN, ZH, FR])).toEqual([`en>zh:${EN}`, ZH, FR]);
  });

  it('Traditional Chinese goes by the name the browser uses', async () => {
    const { engine } = engineOf({ states: { en: 'available' } });
    engine.setTarget('zh-TW');
    expect(await engine.translate([EN])).toEqual([`en>zh-Hant:${EN}`]);
  });

  it('says so where there is no translator, or not for this pair', async () => {
    const { engine } = engineOf({ states: { en: 'unavailable' } });
    await expect(engine.translate([EN])).rejects.toMatchObject({ code: 'no-engine' });
    const none = createBrowserEngine({ api: undefined });
    await expect(none.translate([EN])).rejects.toMatchObject({ code: 'no-engine' });
  });
});
