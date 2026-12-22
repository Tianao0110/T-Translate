// Which language code each traditional source is sent. The codes were read off
// the vendors' own lists on 2026-12-21 (links beside each map).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createProvider } from '../../../src/stack/registry.js';
import { configureRuntime } from '../../../src/stack/runtime.js';
import { LANGUAGES } from '../../../src/config/languages.js';

let fetch;
let reply;
beforeEach(() => {
  reply = {};
  fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => reply, text: async () => '' }));
  configureRuntime({ fetch, getLanguage: () => 'zh' });
});

const sent = () => {
  const [url, init] = fetch.mock.calls.at(-1);
  return init.body instanceof URLSearchParams ? init.body : new URL(url).searchParams;
};

describe('DeepL', () => {
  const deepl = () => createProvider('deepl', { apiKey: 'k' });
  const target = async (lang) => {
    await deepl().translate('text', 'auto', lang);
    return sent().get('target_lang');
  };

  it.each([
    ['zh', 'ZH'], ['zh-TW', 'ZH-HANT'], ['en', 'EN-US'], ['pt', 'PT-BR'],
    ['id', 'ID'], ['tr', 'TR'], ['uk', 'UK'], ['sv', 'SV'],
    ['no', 'NB'], ['ku', 'KMR'], ['jw', 'JV'],
  ])('to %s asks for %s', async (lang, code) => {
    expect(await target(lang)).toBe(code);
  });

  it('a source names the language, never the variant', async () => {
    for (const [lang, code] of [['zh-TW', 'ZH'], ['en', 'EN'], ['pt', 'PT']]) {
      await deepl().translate('text', lang, 'de');
      expect(sent().get('source_lang')).toBe(code);
    }
  });

  it('a language DeepL does not have is refused without a request', async () => {
    const result = await deepl().translate('text', 'auto', 'yo');
    expect(result).toMatchObject({ success: false, skipFailureCount: true });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('Baidu', () => {
  const baidu = () => createProvider('baidu-translate', { appId: 'a', secretKey: 's' });

  it.each([
    ['ro', 'rom'], ['sv', 'swe'], ['da', 'dan'], ['fi', 'fin'], ['et', 'est'], ['bg', 'bul'], ['sl', 'slo'],
    ['zh-TW', 'cht'], ['uk', 'ukr'], ['km', 'hkm'], ['jw', 'jav'],
  ])('to %s asks for %s', async (lang, code) => {
    await baidu().translate('text', 'auto', lang);
    expect(sent().get('to')).toBe(code);
  });

  it('no two languages share a code', () => {
    const provider = baidu();
    const codes = LANGUAGES.map(({ code }) => provider._mapLanguageCode(code));
    expect(codes.filter((code, i) => codes.indexOf(code) !== i)).toEqual([]);
  });

  it('a language the account may not use does not count against the source', async () => {
    reply = { error_code: '58001', error_msg: 'INVALID_TO_PARAM' };
    expect(await baidu().translate('text', 'auto', 'uk')).toMatchObject({ success: false, skipFailureCount: true });
    reply = { error_code: '54001', error_msg: 'Invalid Sign' };
    expect(await baidu().translate('text', 'auto', 'en')).toMatchObject({ success: false, skipFailureCount: false });
  });
});

describe('Microsoft', () => {
  it.each([
    ['zh-TW', 'zh-Hant'], ['tl', 'fil'], ['no', 'nb'], ['sr', 'sr-Cyrl'], ['mn', 'mn-Cyrl'],
    ['hmn', 'mww'], ['ku', 'kmr'], ['ckb', 'ku'], ['uk', 'uk'],
  ])('to %s asks for %s', async (lang, code) => {
    reply = [{ translations: [{ text: 'x' }] }];
    await createProvider('microsoft-translator', { apiKey: 'k' }).translate('text', 'auto', lang);
    expect(new URL(fetch.mock.calls.at(-1)[0]).searchParams.get('to')).toBe(code);
  });
});
