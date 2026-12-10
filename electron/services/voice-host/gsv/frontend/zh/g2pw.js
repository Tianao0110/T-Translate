// Polyphone readings: mirrors GPT-SoVITS g2pw/onnx_api.py (style "pinyin") on
// the base pack's g2pW model. configure() hands in the runtime and model path.
const { pinyin } = require('./pinyin');
const { readJson } = require('../data-dir');

const load = (f) => readJson('zh', f);
const G = load('g2pw.json');
const VOCAB = new Map(Object.entries(load('bert_vocab.json').vocab));
const T2S = load('trad2simp.json');
const { s2tw: s2twText } = require('./opencc');

let ort = null;
let MODEL = null;
// The model is small next to BERT and runs a few times per sentence: CPU.
const SESSION_OPTIONS = { executionProviders: ['cpu'], intraOpNumThreads: 2, graphOptimizationLevel: 'all' };

function configure({ ort: runtime, modelPath }) {
  ort = runtime;
  MODEL = modelPath;
}

const POLY = new Set(G.polyphonic);
const MONO = new Map(Object.entries(G.mono));
const CHAR2ID = new Map(G.chars.map((c, i) => [c, i]));
const NUM_LABELS = G.labels.length;
const s2tw = (text) => Array.from(s2twText(text));

let session = null;
function getSession() {
  if (!ort || !MODEL) return Promise.reject(new Error('g2pw not configured'));
  if (!session) session = ort.InferenceSession.create(MODEL, SESSION_OPTIONS);
  return session;
}

async function release() {
  const s = session;
  session = null;
  if (s) await (await s).release();
}

const t2s = (cs) => cs.map((c) => T2S[c] || c).join('');

// BERT basic + wordpiece tokenization for one "word" (a char, or an [a-z0-9]+ run).
function stripAccents(s) {
  return s.normalize('NFD').replace(/\p{Mn}/gu, '');
}
function tokenizeWord(word) {
  const w = stripAccents(word.toLowerCase());
  if (!w.trim()) return [];
  if (VOCAB.has(w)) return [w];
  if (Array.from(w).length === 1) return ['[UNK]'];
  const cs = Array.from(w);
  const pieces = [];
  let start = 0;
  while (start < cs.length) {
    let end = cs.length;
    let cur = null;
    while (start < end) {
      let sub = cs.slice(start, end).join('');
      if (start > 0) sub = `##${sub}`;
      if (VOCAB.has(sub)) { cur = sub; break; }
      end--;
    }
    if (!cur) return ['[UNK]'];
    pieces.push(cur);
    start = end;
  }
  return pieces;
}

// utils.tokenize_and_map
function tokenizeAndMap(cs) {
  const words = [];
  const text2word = [];
  const word2text = [];
  let i = 0;
  while (i < cs.length) {
    if (cs[i] === ' ') { text2word.push(null); i++; continue; }
    if (/[a-zA-Z0-9]/.test(cs[i])) {
      let j = i;
      while (j < cs.length && /[a-zA-Z0-9]/.test(cs[j])) j++;
      word2text.push([i, j]);
      for (let k = i; k < j; k++) text2word.push(words.length);
      words.push(cs.slice(i, j).join(''));
      i = j;
    } else {
      word2text.push([i, i + 1]);
      text2word.push(words.length);
      words.push(cs[i]);
      i++;
    }
  }
  const tokens = [];
  const token2text = [];
  words.forEach((word, wi) => {
    const [ws, we] = word2text[wi];
    const wt = tokenizeWord(word);
    if (!wt.length || (wt.length === 1 && wt[0] === '[UNK]')) {
      token2text.push([ws, we]);
      tokens.push('[UNK]');
    } else {
      let cur = ws;
      for (const t of wt) {
        const len = Array.from(t.replace(/^##/, '')).length;
        token2text.push([cur, cur + len]);
        cur += len;
        tokens.push(t);
      }
    }
  });
  const text2token = text2word.slice();
  token2text.forEach(([s, e], ti) => { for (let p = s; p < e; p++) text2token[p] = ti; });
  return { tokens, text2token };
}

const toIds = (tokens) => tokens.map((t) => VOCAB.get(t) ?? VOCAB.get('[UNK]'));

async function predictGroup(text, queries) {
  const cs = Array.from(text.toLowerCase());
  const { tokens, text2token } = tokenizeAndMap(cs);
  if (tokens.length > 510) throw new Error('long text truncation not ported');
  const ids = toIds(['[CLS]', ...tokens, '[SEP]']);
  const B = queries.length;
  const L = ids.length;
  const inputIds = new BigInt64Array(B * L);
  const ones = new BigInt64Array(B * L).fill(1n);
  const mask = new Float32Array(B * NUM_LABELS);
  const charIds = new BigInt64Array(B);
  const posIds = new BigInt64Array(B);
  queries.forEach((q, b) => {
    for (let k = 0; k < L; k++) inputIds[b * L + k] = BigInt(ids[k]);
    const ch = cs[q];
    for (const li of G.char2phonemes[ch]) mask[b * NUM_LABELS + li] = 1;
    charIds[b] = BigInt(CHAR2ID.get(ch));
    posIds[b] = BigInt(text2token[q] + 1);
  });
  const sess = await getSession();
  const out = await sess.run({
    input_ids: new ort.Tensor('int64', inputIds, [B, L]),
    token_type_ids: new ort.Tensor('int64', new BigInt64Array(B * L), [B, L]),
    attention_mask: new ort.Tensor('int64', ones, [B, L]),
    phoneme_mask: new ort.Tensor('float32', mask, [B, NUM_LABELS]),
    char_ids: new ort.Tensor('int64', charIds, [B]),
    position_ids: new ort.Tensor('int64', posIds, [B]),
  });
  const probs = out[sess.outputNames[0]].data;
  return queries.map((_, b) => {
    let best = 0;
    for (let k = 1; k < NUM_LABELS; k++) if (probs[b * NUM_LABELS + k] > probs[b * NUM_LABELS + best]) best = k;
    return G.labelsPinyin[best];
  });
}

// Returns one array per sentence: tone3 pinyin per char, or the raw pypinyin item.
async function g2pw(sentences) {
  const results = [];
  for (const sent of sentences) {
    const orig = Array.from(sent);
    const cs = G.opencc ? s2tw(sent) : orig;
    if (cs.length !== orig.length) throw new Error('opencc changed length');
    const py = pinyin(t2s(cs), 'TONE3');
    const partial = new Array(cs.length).fill(null);
    const poly = [];
    cs.forEach((c, i) => {
      if (POLY.has(c)) poly.push(i);
      else if (MONO.has(c)) partial[i] = MONO.get(c);
      else {
        if (i >= py.length) throw new Error('IndexError: pypinyin result shorter than sentence');
        partial[i] = py[i];
      }
    });
    if (poly.length) {
      const left = Math.max(0, poly[0] - G.contextChars);
      const right = Math.min(cs.length, poly[poly.length - 1] + G.contextChars + 1);
      const text = cs.slice(left, right).join('');
      const preds = await predictGroup(text, poly.map((i) => i - left));
      poly.forEach((i, k) => { partial[i] = preds[k]; });
    }
    results.push(partial);
  }
  return results;
}

module.exports = { configure, getSession, release, g2pw, s2tw };
