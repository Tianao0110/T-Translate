// Text utilities: language detection, same-language rule, output cleaning.

import { mainLanguage } from '../stack/language-detect.js';

// The language most of the text is in; 'en' when it has no letters.
export function detectLanguage(text) {
  if (!text) return 'auto';
  return mainLanguage(text) || 'en';
}

// What to do when the text already reads as the target language (`inTarget`
// from stack-client detectLanguage: true, false, or null when unsure), per
// settings.translation.sameLanguageBehavior: 'original' shows the source
// untranslated, only when sure; 'swap' translates back into the configured
// source language (zh<->en when the source is "auto") unless sure the text
// is not in the target language. Either way, unsure text gets translated.
export function resolveSameLanguageTarget(inTarget, targetLang, behavior = 'original', sourceLang = 'auto') {
  const same = behavior === 'swap' ? inTarget !== false : inTarget === true;
  if (!targetLang || !same) {
    return { targetLang, passthrough: false };
  }
  if (behavior === 'swap') {
    const swapTo = (sourceLang && sourceLang !== 'auto' && sourceLang !== targetLang)
      ? sourceLang
      : (targetLang === 'zh' ? 'en' : 'zh');
    return { targetLang: swapTo, passthrough: false };
  }
  return { targetLang, passthrough: true };
}

const LABEL = /^\s*(?:翻译|译文|Translation)[：:]\s*/i;
const NOTE = /\s*[（(]\s*(?:注|译注|译者注|注释|说明|note|translator'?s note)\s*[：:][^（）()]*[）)]\s*$/i;
const QUOTE_PAIRS = { '"': '"', "'": "'", '“': '”', '‘': '’', '「': '」', '『': '』', '【': '】' };

function isQuoted(text) {
  const close = QUOTE_PAIRS[text[0]];
  if (!close || text.length < 3 || !text.endsWith(close)) return false;
  const inner = text.slice(1, -1);
  return !inner.includes(text[0]) && !inner.includes(close);
}

// Strips what a model adds around a translation (a label, wrapping quotes, a
// closing note), each only when the source has none of its own. Output equal
// to the source comes back empty.
export function cleanTranslationOutput(text, source = '') {
  if (!text) return '';
  const from = source.trim();

  let cleaned = text.trim();
  if (!LABEL.test(from)) cleaned = cleaned.replace(LABEL, '');
  if (!/[（(]/.test(from)) cleaned = cleaned.replace(NOTE, '');
  if (isQuoted(cleaned) && !isQuoted(from)) cleaned = cleaned.slice(1, -1).trim();

  return cleaned === source ? '' : cleaned;
}

export function shouldTranslateText(text) {
  if (!text || text.length < 2) return false;

  const clean = text.trim();

  // Pure digits/punctuation/symbols — nothing to translate
  if (/^[\d\s\p{P}\p{S}]+$/u.test(clean)) return false;

  // Two letters or fewer of English is noise.
  if (clean.length < 3 && /^[a-z]+$/i.test(clean)) return false;

  // Already a translation marker ("译: ...")
  if (/^译[：:]/.test(clean)) return false;

  return true;
}
