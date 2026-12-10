// Text -> the sentences synth.js reads one at a time: GPT-SoVITS
// TextPreprocessor.pre_seg_text with the cut5 splitter (cut at every
// punctuation mark, decimals kept), short pieces merged into the next.

const SPLITS = new Set(['，', '。', '？', '！', ',', '.', '?', '!', '~', ':', '：', '—', '…']);
const PUNDS = new Set([',', '.', ';', '?', '!', '、', '，', '。', '？', '！', ';', '：', '…']);
const RE_SEG_PUNCT_RUN = /([!?….,\- ])[!?….,\- ]+/g;
const RE_FIRST_CLAUSE = /[，。？！,.?!~:：—…]/;
const RE_WORD = /[^\p{L}\p{N}\p{M}]+/gu;
const MIN_PIECE = 5;

function cut5(inp) {
  const cs = Array.from(inp.replace(/^\n+|\n+$/g, ''));
  const merged = [];
  let items = [];
  cs.forEach((c, i) => {
    if (PUNDS.has(c)) {
      items.push(c);
      const decimal = c === '.' && i > 0 && i < cs.length - 1 && /\d/.test(cs[i - 1]) && /\d/.test(cs[i + 1]);
      if (!decimal) {
        merged.push(items.join(''));
        items = [];
      }
    } else items.push(c);
  });
  if (items.length) merged.push(items.join(''));
  return merged.filter((it) => !Array.from(it).every((c) => PUNDS.has(c))).join('\n');
}

function mergeShort(texts, threshold) {
  if (texts.length < 2) return texts;
  const out = [];
  let t = '';
  for (const e of texts) {
    t += e;
    if (Array.from(t).length >= threshold) {
      out.push(t);
      t = '';
    }
  }
  if (t) {
    if (!out.length) out.push(t);
    else out[out.length - 1] += t;
  }
  return out;
}

// lang: 'zh' | 'en' decides the full stop added to unterminated pieces.
function splitSentences(text, lang) {
  const stop = lang !== 'en' ? '。' : '.';
  text = text.replace(RE_SEG_PUNCT_RUN, '$1').replace(/^\n+|\n+$/g, '');
  if (!text) return [];
  const first = text.split(RE_FIRST_CLAUSE)[0].trim();
  if (!SPLITS.has(Array.from(text)[0]) && Array.from(first).length < 4) text = stop + text;
  let t = cut5(text);
  while (t.includes('\n\n')) t = t.replace('\n\n', '\n');
  const parts = mergeShort(t.split('\n').filter((x) => x && x !== ' '), MIN_PIECE);
  const out = [];
  for (let p of parts) {
    if (!p.trim() || !p.replace(RE_WORD, '')) continue;
    if (!SPLITS.has(p[p.length - 1])) p += stop;
    out.push(p);
  }
  return out;
}

module.exports = { splitSentences };
