// The pypinyin calls GPT-SoVITS makes: pinyin()/lazy_pinyin() with TONE3 /
// FINALS_TONE3 / INITIALS, neutral tone as 5, strict, errors='default'.
// Style conversion is a lookup table from the base pack.
const { readJson } = require('../data-dir');

const load = (f) => readJson('zh', f);

const SINGLE = load('pinyin_single.json');
const PHRASES = load('pinyin_phrases.json');
const STYLE = load('pinyin_style.json');
const RE_HANS = new RegExp(STYLE.reHans.replace(/\\U([0-9A-Fa-f]{8})/g, (_, h) => `\\u{${parseInt(h, 16).toString(16)}}`), 'u');

const PREFIX = new Set();
for (const w of Object.keys(PHRASES)) {
  const cs = Array.from(w);
  for (let i = 1; i <= cs.length; i++) PREFIX.add(cs.slice(0, i).join(''));
}

const isHans = (s) => RE_HANS.test(s);

// pypinyin simpleseg._seg: alternate runs of han / non-han.
function simpleSeg(text) {
  const ret = [];
  let s = '';
  let flag = 0;
  Array.from(text).forEach((c, n) => {
    const han = isHans(c);
    if (n === 0) flag = han ? 0 : 1;
    if (han === (flag === 0)) s += c;
    else {
      ret.push(s);
      flag = han ? 0 : 1;
      s = c;
    }
  });
  ret.push(s);
  return ret;
}

// pypinyin mmseg Seg(no_non_phrases=True).cut
function mmseg(text) {
  const out = [];
  let remain = Array.from(text);
  while (remain.length) {
    let lastValid = '';
    let lastIdx = 0;
    let broke = false;
    for (let i = 0; i < remain.length; i++) {
      const word = remain.slice(0, i + 1).join('');
      if (PREFIX.has(word)) {
        if (word in PHRASES) { lastValid = word; lastIdx = i + 1; }
      } else {
        if (lastValid) { out.push(lastValid); remain = remain.slice(lastIdx); } else { out.push(remain[0]); remain = remain.slice(1); }
        broke = true;
        break;
      }
    }
    if (!broke) {
      if (lastValid) { out.push(lastValid); remain = remain.slice(lastIdx); } else {
        const rest = remain.join('');
        if (!(rest in PHRASES)) out.push(...remain);
        else out.push(rest);
        remain = [];
      }
    }
  }
  return out;
}

function seg(text) {
  const ret = [];
  for (const x of simpleSeg(text)) {
    if (!isHans(x)) ret.push(x);
    else ret.push(...mmseg(x));
  }
  return ret;
}

const STYLE_INDEX = { TONE3: 0, FINALS_TONE3: 1, INITIALS: 2 };
function styled(marked, style) {
  const row = STYLE.marked[marked];
  if (!row) throw new Error(`no style row for ${marked}`);
  return row[STYLE_INDEX[style]];
}

// One entry per han char, one entry per non-han run (pypinyin errors='default').
function pinyin(text, style) {
  const out = [];
  for (const words of seg(text)) {
    if (isHans(words)) {
      const cs = Array.from(words);
      let list;
      if (words in PHRASES) list = PHRASES[words].map((x) => x[0]);
      else list = cs.map((c) => (SINGLE[c] ? SINGLE[c].split(',')[0] : null));
      list.forEach((m, i) => out.push(m === null ? cs[i] : styled(m, style)));
    } else {
      out.push(words);
    }
  }
  return out;
}

// lazy_pinyin drops nothing here because errors='default' keeps non-han runs.
const lazyPinyin = pinyin;

// pypinyin.contrib.tone_convert.to_initials / to_finals_tone3 on tone3 syllables.
function toInitials(t3) {
  const row = STYLE.tone3[t3];
  if (!row) throw new Error(`no tone3 row for ${t3}`);
  return row[0];
}
function toFinalsTone3(t3) {
  const row = STYLE.tone3[t3];
  if (!row) throw new Error(`no tone3 row for ${t3}`);
  return row[1];
}

module.exports = { pinyin, lazyPinyin, toInitials, toFinalsTone3, isHans };
