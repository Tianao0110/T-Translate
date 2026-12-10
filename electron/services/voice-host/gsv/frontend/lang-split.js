'use strict';
// Splits text into Chinese / English segments for TTS modes "zh" / "en", as
// GPT-SoVITS does: TextPreprocessor.get_phones_and_bert (front half) ->
// LangSegmenter.getTexts -> split_lang 2.1.0 LangSplitter. A rule detector
// stands in for fast_langdetect; no budoux phrase split.

// Python str.isdigit / str.isspace code point ranges (Python 3.12).
const PY_ISDIGIT = [[48, 57], [178, 179], [185, 185], [1632, 1641], [1776, 1785], [1984, 1993], [2406, 2415], [2534, 2543], [2662, 2671], [2790, 2799], [2918, 2927], [3046, 3055], [3174, 3183], [3302, 3311], [3430, 3439], [3558, 3567], [3664, 3673], [3792, 3801], [3872, 3881], [4160, 4169], [4240, 4249], [4969, 4977], [6112, 6121], [6160, 6169], [6470, 6479], [6608, 6618], [6784, 6793], [6800, 6809], [6992, 7001], [7088, 7097], [7232, 7241], [7248, 7257], [8304, 8304], [8308, 8313], [8320, 8329], [9312, 9320], [9332, 9340], [9352, 9360], [9450, 9450], [9461, 9469], [9471, 9471], [10102, 10110], [10112, 10120], [10122, 10130], [42528, 42537], [43216, 43225], [43264, 43273], [43472, 43481], [43504, 43513], [43600, 43609], [44016, 44025], [65296, 65305], [66720, 66729], [68160, 68163], [68912, 68921], [69216, 69224], [69714, 69722], [69734, 69743], [69872, 69881], [69942, 69951], [70096, 70105], [70384, 70393], [70736, 70745], [70864, 70873], [71248, 71257], [71360, 71369], [71472, 71481], [71904, 71913], [72016, 72025], [72784, 72793], [73040, 73049], [73120, 73129], [73552, 73561], [92768, 92777], [92864, 92873], [93008, 93017], [120782, 120831], [123200, 123209], [123632, 123641], [124144, 124153], [125264, 125273], [127232, 127242], [130032, 130041]];
const PY_ISSPACE = [[9, 13], [28, 32], [133, 133], [160, 160], [5760, 5760], [8192, 8202], [8232, 8233], [8239, 8239], [8287, 8287], [12288, 12288]];
// split_lang.split.utils.PUNCTUATION as a set.
const PUNCT = new Set(Array.from('!"#$%&\'()*+,-.:;<=>?@[\\]^_`{|}~·—‘’“”…、。〈〉《》「」『』【】〜！（），：；？￥'));

const CJK_RANGES = [[0x4E00, 0x9FFF], [0x3400, 0x4DB5], [0x20000, 0x2A6DD], [0x2A700, 0x2B73F], [0x2B740, 0x2B81F],
  [0x2B820, 0x2CEAF], [0x2CEB0, 0x2EBEF], [0x30000, 0x3134A], [0x31350, 0x323AF], [0x2EBF0, 0x2EE5D]];

const inRanges = (cp, ranges) => ranges.some(([a, b]) => cp >= a && cp <= b);
const isDigit = (ch) => inRanges(ch.codePointAt(0), PY_ISDIGIT);
const isSpace = (ch) => inRanges(ch.codePointAt(0), PY_ISSPACE);
const cpLen = (s) => { let n = 0; for (const _ of s) n++; return n; };
const firstChar = (s) => String.fromCodePoint(s.codePointAt(0));
const lastChar = (s) => { const a = Array.from(s); return a[a.length - 1]; };

function pyStrip(s) {
  const a = Array.from(s);
  let i = 0;
  let j = a.length;
  while (i < j && isSpace(a[i])) i++;
  while (j > i && isSpace(a[j - 1])) j--;
  return a.slice(i, j).join('');
}

const RE_ZH_JA = /[一-鿿぀-ヿ々]/;
const RE_HANGUL = /[가-힯]/;
const RE_KANA = /[぀-ヿ々]/;
const hasKana = (s) => RE_KANA.test(s);

// ---- detector -------------------------------------------------------------------------------
const EN_SYMBOLS = new Set(Array.from('→←✓©±'));
const RE_EMOJI = /[\u{1F000}-\u{1FAFF}]/u;
const RE_NONASCII_LETTER = /[\u{80}-\u{10FFFF}]/u;
const RE_LETTER = /\p{L}/u;
const isNeutral = (c) => {
  const o = c.codePointAt(0);
  return PUNCT.has(c) || isDigit(c) || (o >= 0x2000 && o <= 0x206F) || (o >= 0x3000 && o <= 0x303F) || (o >= 0xFF00 && o <= 0xFFEF);
};

// Deterministic stand-in for fast_langdetect top-1 (returns a raw label; "other" maps to "x").
function RULE_DETECT(text) {
  if (RE_KANA.test(text)) return 'ja';
  if (/[一-鿿]/.test(text)) return 'zh';
  if (RE_HANGUL.test(text)) return 'ko';
  const core = Array.from(text).filter((c) => !isSpace(c));
  if (core.some((c) => RE_LETTER.test(c) && RE_NONASCII_LETTER.test(c)) || core.some((c) => c === '°' || c === '℃')) return 'other';
  if (core.some((c) => /[A-Za-z]/.test(c))) return 'en';
  if (core.some((c) => EN_SYMBOLS.has(c)) && core.every((c) => EN_SYMBOLS.has(c) || isNeutral(c))) return 'en';
  if (core.some((c) => RE_EMOJI.test(c)) && core.every((c) => RE_EMOJI.test(c) || isNeutral(c))) return 'zh';
  return 'other';
}

const DEFAULT_DETECTOR = {
  detect: RULE_DETECT,
  // possible_detection_list: top-k raw labels of text with newlines removed and stripped.
  multi: (text) => [RULE_DETECT(pyStrip(text.replace(/\n/g, '')))],
};

// ---- split_lang ---------------------------------------------------------------------------------
const ZH_JA_LANG_MAP = { zh: 'zh', yue: 'zh', wuu: 'zh', 'zh-cn': 'zh', 'zh-tw': 'x', ja: 'ja' };
const SEGMENTER_LANG_MAP = { zh: 'zh', yue: 'zh', wuu: 'zh', 'zh-cn': 'zh', 'zh-tw': 'x', ko: 'ko', ja: 'ja', en: 'en' };
const mapLang = (map, l) => (Object.prototype.hasOwnProperty.call(map, l) ? map[l] : 'x');
const sub = (lang, text) => ({ lang, text, length: cpLen(text) });

function preSplit(text) {
  const chars = Array.from(pyStrip(text));
  const sections = [];
  let cur = 'others';
  let buf = [];
  const add = (type) => {
    if (buf.length) {
      sections.push({ type, text: buf.join(''), subs: [] });
      buf = [];
    }
  };
  chars.forEach((ch, i) => {
    if (RE_ZH_JA.test(ch)) {
      if (cur !== 'zh_ja') { add(cur); cur = 'zh_ja'; }
    } else if (RE_HANGUL.test(ch)) {
      if (cur !== 'ko') { add(cur); cur = 'ko'; }
    } else if (isDigit(ch)) {
      if (cur !== 'digit') { add(cur); cur = 'digit'; }
    } else if (PUNCT.has(ch)) {
      if (!(ch === "'" && i > 0 && !isSpace(chars[i - 1]))) { add(cur); cur = 'punctuation'; }
    } else if (isSpace(ch)) {
      if (ch === '\n' || ch === '\r') { add(cur); cur = 'newline'; }
    } else if (cur !== 'others') {
      add(cur);
      cur = 'others';
    }
    buf.push(ch);
  });
  add(cur);
  return sections;
}

function parseWithoutZhJa(text) {
  const words = [];
  let existSpace = false;
  let chars = [];
  for (const ch of text) {
    if (!isSpace(ch)) {
      if (existSpace) {
        words.push(chars.join(''));
        chars = [];
        existSpace = false;
      }
      chars.push(ch);
    } else {
      existSpace = true;
      chars.push(ch);
    }
  }
  if (chars.length) words.push(chars.join(''));
  return words;
}

function mergeSubstrings(subs) {
  const out = [];
  let lang = '';
  for (const b of subs) {
    if (b.lang !== lang) out.push(b);
    else {
      out[out.length - 1].text += b.text;
      out[out.length - 1].length += b.length;
    }
    lang = b.lang;
  }
  return out;
}

function nearestLang(subs, index, searchLeft) {
  for (let i = 1; i < subs.length; i++) {
    const j = searchLeft ? index - i : index + i;
    if (j >= 0 && j < subs.length && subs[j].lang !== 'x' && subs[j].lang !== 'digit') return subs[j].lang;
  }
  return subs[index].lang;
}

function makeSmartMerge(det) {
  const isMergeMiddle = (left, middle, right) => {
    const noKana = !hasKana(middle.text);
    const possible = det.multi(middle.text).includes(left.lang) && noKana;
    const isX = middle.lang === 'x';
    const short = middle.length <= 4 && left.length + right.length >= 6 && noKana;
    return possible || isX || short;
  };
  const isCurShortAndNearLong = (cur, near) => {
    const bothNoKana = !hasKana(cur.text) && !hasKana(near.text);
    const nearLongZh = near.length > cur.length && near.length >= 6 && near.lang === 'zh';
    const possible = det.multi(cur.text).includes(near.lang) && bothNoKana;
    return (nearLongZh && bothNoKana) || possible;
  };
  const mergeMiddle = (subs) => {
    if (subs.length <= 2) return subs;
    for (let i = 0; i < subs.length - 2; i++) {
      const [l, m, r] = [subs[i], subs[i + 1], subs[i + 2]];
      if (l.lang === r.lang && l.lang !== 'x' && l.lang !== 'newline' && isMergeMiddle(l, m, r)) subs[i + 1].lang = l.lang;
    }
    return subs;
  };
  const mergeSide = (subs) => {
    const n = subs.length;
    let isX = subs[0].lang === 'x';
    let shortLong = false;
    let possible = false;
    if (n >= 2) {
      shortLong = isCurShortAndNearLong(subs[0], subs[1]);
      possible = det.multi(subs[0].text).includes(subs[1].lang) && subs[1].length <= 5;
    }
    if (isX || shortLong || possible) subs[0].lang = nearestLang(subs, 0, false);
    isX = subs[n - 1].lang === 'x';
    shortLong = false;
    possible = false;
    if (n >= 2) {
      shortLong = isCurShortAndNearLong(subs[n - 1], subs[n - 2]);
      possible = det.multi(subs[n - 1].text).includes(subs[n - 2].lang) && subs[n - 2].length <= 5;
    }
    if (isX || shortLong || possible) subs[n - 1].lang = nearestLang(subs, n - 1, true);
    return subs;
  };
  const fillUnknown = (subs) => {
    subs.forEach((s, i) => {
      if (s.lang !== 'x') return;
      if (i === 0) s.lang = nearestLang(subs, i, false);
      else if (i === subs.length - 1) s.lang = nearestLang(subs, i, true);
      else s.lang = nearestLang(subs, i, cpLen(subs[i - 1].text) >= cpLen(subs[i + 1].text));
    });
    return subs;
  };
  return (list) => {
    let l = mergeSubstrings(list);
    l = mergeMiddle(l);
    l = mergeSubstrings(l);
    l = mergeMiddle(l);
    l = mergeSubstrings(l);
    l = fillUnknown(l);
    l = mergeSide(l);
    l = mergeSubstrings(l);
    l = mergeMiddle(l);
    return mergeSubstrings(l);
  };
}

function splitSections(sections, det) {
  const smartMerge = makeSmartMerge(det);
  for (const sec of sections) {
    if (sec.type === 'punctuation' || sec.type === 'digit' || sec.type === 'newline') {
      sec.subs = [sub(sec.type, sec.text)];
    } else if (sec.type === 'zh_ja') {
      // budoux phrase split omitted: one piece per section.
      sec.subs = [sub(mapLang(ZH_JA_LANG_MAP, hasKana(sec.text) ? 'ja' : det.detect(sec.text)), sec.text)];
    } else if (sec.type === 'ko') {
      sec.subs = [sub('ko', sec.text)];
    } else {
      sec.subs = parseWithoutZhJa(sec.text).map((w) => sub(mapLang(SEGMENTER_LANG_MAP, det.detect(w)), w));
    }
  }
  for (const sec of sections) {
    if (sec.type !== 'punctuation' && sec.type !== 'newline') sec.subs = smartMerge(sec.subs);
  }
  return sections;
}

function mergeSameTypeSections(secs) {
  const merged = [secs[0]];
  for (let i = 1; i < secs.length; i++) {
    const last = merged[merged.length - 1];
    if (last.type === secs[i].type) {
      last.text += secs[i].text;
      last.subs.push(...secs[i].subs);
    } else merged.push(secs[i]);
  }
  return merged;
}

function mergeAcrossPunctuation(sections) {
  const out = [sections[0]];
  for (let i = 1; i < sections.length; i++) {
    const cur = sections[i];
    const last = out[out.length - 1];
    if (last.type === 'punctuation' || cur.type === 'punctuation') {
      const lastSub = last.subs[last.subs.length - 1];
      if (last.type === 'punctuation') {
        last.text += cur.text;
        last.type = cur.type;
        lastSub.text += cur.subs[0].text;
        lastSub.length += cur.subs[0].length;
        lastSub.lang = cur.subs[0].lang;
        last.subs.push(...cur.subs.slice(1));
      } else {
        last.text += cur.text;
        lastSub.text += cur.subs[0].text;
        lastSub.length += cur.subs[0].length;
        last.subs.push(...cur.subs.slice(1));
      }
    } else out.push(cur);
  }
  const merged = mergeSameTypeSections(out);
  for (const sec of merged) {
    const res = [];
    let lastLang = '';
    for (const s of sec.subs) {
      if (res.length) {
        const r = res[res.length - 1];
        if (s.lang === 'punctuation') {
          r.text += s.text;
          r.length += s.length;
        } else if (s.lang === lastLang || lastLang === '') {
          r.text += s.text;
          r.length += s.length;
          if (r.lang === 'punctuation') r.lang = s.lang;
        } else res.push(s);
      } else res.push(s);
      lastLang = s.lang;
    }
    sec.subs = res;
  }
  return merged;
}

function mergeAcrossNewline(sections) {
  const out = [sections[0]];
  for (let i = 1; i < sections.length; i++) {
    const cur = sections[i];
    const last = out[out.length - 1];
    if (last.type === 'newline') {
      last.type = cur.type;
      last.text += cur.text;
      last.subs.push(...cur.subs);
    } else if (cur.type === 'newline') {
      last.text += cur.text;
      last.subs.push(...cur.subs);
    } else out.push(cur);
  }
  const merged = mergeSameTypeSections(out);
  for (const sec of merged) {
    const res = [];
    let lastLang = '';
    for (const s of sec.subs) {
      if (res.length) {
        const r = res[res.length - 1];
        if (s.lang === 'newline') {
          r.text += s.text;
          r.length += s.length;
        } else if (s.lang === lastLang || lastLang === '') {
          r.text += s.text;
          r.length += s.length;
          if (r.lang === 'newline') r.lang = s.lang;
        } else res.push(s);
      } else res.push(s);
      lastLang = s.lang;
    }
    sec.subs = res;
  }
  return merged;
}

function specialMergeZhJa(subs) {
  if (subs.length === 1) return subs;
  const count = { zh: 0, ja: 0, x: 0, digit: 0, punctuation: 0, newline: 0 };
  const zhJa = (l) => l === 'zh' || l === 'ja';
  const out = [];
  let i = 0;
  while (i < subs.length) {
    const cur = subs[i];
    if (!(cur.lang in count)) throw new Error(`KeyError: ${cur.lang}`);
    count[cur.lang] += cur.length;
    if (i === 0) {
      if (zhJa(subs[1].lang) && (zhJa(cur.lang) || cur.lang === 'x') && cur.length * 10 < subs[1].length) {
        const r = subs[1];
        out.push({ lang: r.lang, text: cur.text + r.text, length: cur.length + r.length });
        i++;
      } else out.push(cur);
    } else if (i === subs.length - 1) {
      const l = out[out.length - 1];
      if (zhJa(l.lang) && (zhJa(cur.lang) || cur.lang === 'x') && cur.length * 10 < l.length) {
        l.text += cur.text;
        l.length += cur.length;
        i++;
      } else out.push(cur);
    } else {
      const l = out[out.length - 1];
      const r = subs[i + 1];
      if (l.lang === r.lang && zhJa(l.lang) && cur.lang !== 'en' && cur.length * 10 < l.length + r.length) {
        l.text += cur.text + r.text;
        l.length += cur.length + r.length;
        i++;
      } else out.push(cur);
    }
    i++;
  }
  if (count.x > 0) {
    let maxLang = 'zh';
    for (const k of Object.keys(count)) if (count[k] > count[maxLang]) maxLang = k;
    for (const s of out) if (s.lang === 'x') s.lang = maxLang;
  }
  if (count.ja >= count.zh * 10) for (const s of out) if (s.lang === 'zh') s.lang = 'ja';
  return mergeSubstrings(out);
}

function splitByLang(text, det) {
  let sections = preSplit(text);
  if (!sections.length) return [];
  sections = splitSections(sections, det);
  sections = mergeAcrossPunctuation(sections);
  sections = mergeAcrossNewline(sections);
  for (const sec of sections) if (sec.type === 'zh_ja') sec.subs = specialMergeZhJa(sec.subs);
  return sections.flatMap((s) => s.subs);
}

// ---- LangSegmenter ----------------------------------------------------------------------------
function fullEn(text) {
  const nl = text.indexOf('\n');
  if (!/[A-Za-z]/.test(nl < 0 ? text : text.slice(0, nl))) return false;
  if (!text.length) return false;
  for (const ch of text) {
    const o = ch.codePointAt(0);
    if (!((o >= 0x20 && o <= 0x7E) || isSpace(ch) || (o >= 0x2000 && o <= 0x206F) || (o >= 0x3000 && o <= 0x303F) || (o >= 0xFF00 && o <= 0xFFEF))) return false;
  }
  return true;
}

const RE_FULL_CJK_CHAR = /^[0-9、-〜。！？.!?… /]$/u;
function fullCjk(text) {
  let out = '';
  for (const ch of text) if (inRanges(ch.codePointAt(0), CJK_RANGES) || RE_FULL_CJK_CHAR.test(ch)) out += ch;
  return out;
}

// Kana plus the voiced-sound marks; the marks lead so no class item is a combined sequence.
const KANA = '\\u3099-\\u309A\\u3041-\\u3096\\u30A1-\\u30FA\\u30FC';
const RE_JA_RUN = new RegExp(`([${KANA}]+(?:[0-9、-〜。！？.!?… ]+[${KANA}]*)*)`, 'gu');
const RE_KO_RUN = /([ᄀ-ᇿ㄰-㆏가-힯]+(?:[0-9、-〜。！？.!?… ]+[ᄀ-ᇿ㄰-㆏가-힯]*)*)/gu;
function splitJako(tagLang, item) {
  const re = tagLang === 'ja' ? RE_JA_RUN : RE_KO_RUN;
  const out = [];
  let tag = 0;
  for (const m of item.text.matchAll(re)) {
    if (m.index > tag) out.push({ lang: item.lang, text: item.text.slice(tag, m.index) });
    tag = m.index + m[0].length;
    out.push({ lang: tagLang, text: m[0] });
  }
  if (tag < item.text.length) out.push({ lang: item.lang, text: item.text.slice(tag) });
  return out;
}

function mergeLang(list, item) {
  if (list.length && item.lang === list[list.length - 1].lang) list[list.length - 1].text += item.text;
  else list.push(item);
  return list;
}

const DIGIT_BOUNDARY_PUNCT = new Set([',', '.', '!', '?', '，', '。', '！', '？']);

function getTexts(text, det = DEFAULT_DETECTOR) {
  let list = [];
  let haveNum = false;
  for (const s of splitByLang(text, det)) {
    let d = { lang: s.lang, text: s.text };
    if (d.lang === 'digit') {
      haveNum = true;
      mergeLang(list, d);
      continue;
    }
    if (fullEn(d.text)) {
      d.lang = 'en';
      mergeLang(list, d);
      continue;
    }
    let jaList = [];
    if (d.lang !== 'ja') jaList = splitJako('ja', d);
    if (!jaList.length) jaList.push(d);
    let koList = [];
    const temp = [];
    for (const k of jaList) {
      if (k.lang !== 'ko') koList = splitJako('ko', k);
      if (koList.length) temp.push(...koList);
      else temp.push(k);
    }
    if (temp.length === 1) {
      if (d.lang === 'x') {
        const cjk = fullCjk(d.text);
        if (cjk) d = { lang: 'zh', text: cjk };
      }
      mergeLang(list, d);
      continue;
    }
    for (const t of temp) {
      const cjk = t.lang === 'x' ? fullCjk(t.text) : '';
      mergeLang(list, cjk ? { lang: 'zh', text: cjk } : t);
    }
  }

  if (haveNum) {
    const temp = list;
    list = [];
    temp.forEach((t, i) => {
      if (t.lang === 'digit') {
        const last = list[list.length - 1];
        if (list.length && i === temp.length - 1) t.lang = last.lang;
        else if (!list.length && i < temp.length - 1) t.lang = temp[1].lang;
        else if (list.length && i < temp.length - 1) {
          const next = temp[i + 1];
          if (last.lang === next.lang) t.lang = last.lang;
          else if (DIGIT_BOUNDARY_PUNCT.has(lastChar(last.text))) t.lang = next.lang;
          else if (DIGIT_BOUNDARY_PUNCT.has(firstChar(next.text))) t.lang = last.lang;
          else if (['。', '.'].includes(lastChar(t.text))) t.lang = last.lang;
          else if (cpLen(last.text) >= cpLen(next.text)) t.lang = last.lang;
          else t.lang = next.lang;
        } else t.lang = 'zh';
      }
      mergeLang(list, t);
    });
  }

  const temp = list;
  list = [];
  for (const t of temp) {
    if (t.lang === 'x') {
      if (list.length) t.lang = list[list.length - 1].lang;
      else if (temp.length > 1) t.lang = temp[1].lang;
      else t.lang = 'zh';
    }
    mergeLang(list, t);
  }
  return list;
}

// ---- entry ------------------------------------------------------------------------------------
// Segments that get_phones_and_bert(text, mode) hands to clean_text_inf, for mode "zh" or "en".
function splitSegments(text, mode, det = DEFAULT_DETECTOR) {
  text = text.replace(/ {2,}/g, ' ');
  if (mode === 'en') return [{ lang: 'en', text }];
  if (mode !== 'zh') throw new Error(`unsupported mode: ${mode}`);
  const out = [];
  for (const t of getTexts(text, det)) {
    const isEn = t.lang === 'en';
    const last = out[out.length - 1];
    if (last && (last.lang === 'en') === isEn) {
      last.text += t.text;
      continue;
    }
    out.push({ lang: isEn ? 'en' : mode, text: t.text });
  }
  return out;
}

module.exports = { splitSegments, getTexts, splitByLang, RULE_DETECT, DEFAULT_DETECTOR };
