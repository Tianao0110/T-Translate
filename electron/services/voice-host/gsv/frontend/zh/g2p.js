// Normalized Chinese text -> v2 phones + word2ph; mirrors GPT-SoVITS text/chinese2.py g2p().
const jieba = require('./jieba');
const { g2pw } = require('./g2pw');
const { toInitials, toFinalsTone3 } = require('./pinyin');
const { preMerge, modifiedTone, mergeErhua } = require('./sandhi');
const { readJson } = require('../data-dir');

const MISC = readJson('zh', 'misc.json');
const PP = readJson('zh', 'polyphonic_dict.json');
const PUNCT = MISC.punctuation;
const OPENCPOP = MISC.opencpop;
const esc = (s) => s.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');
const SPLIT_RE = new RegExp(`(?<=[${PUNCT.map(esc).join('')}])\\s*`, 'u');

const cps = (s) => Array.from(s);
const isAlpha = (c) => /\p{L}/u.test(c);

function correctPronunciation(word, pys) {
  if (PP[word] !== undefined) return PP[word].slice();
  cps(word).forEach((c, i) => { if (PP[c] !== undefined) pys[i] = PP[c][0]; });
  return pys;
}

async function g2p(text, trace = {}) {
  const segments = text.split(SPLIT_RE).filter((s) => s.trim() !== '');
  const processed = segments.map((s) => s.replace(/[a-zA-Z]+/g, ''));
  const batch = processed.filter((s) => s);
  const batchOut = batch.length ? await g2pw(batch) : [];
  trace.g2pwIn = batch;
  trace.g2pwOut = batchOut;
  trace.posseg = [];
  trace.premerge = [];
  let cursor = 0;
  const phones = [];
  const word2ph = [];
  for (const seg of processed) {
    let segCut = jieba.posLcut(seg);
    trace.posseg.push(segCut.map((p) => p.slice()));
    segCut = preMerge(segCut);
    trace.premerge.push(segCut.map((p) => p.slice()));
    let pinyins = [];
    if (seg) pinyins = batchOut[cursor++];
    const initials = [];
    const finals = [];
    let pre = 0;
    for (const [word, pos] of segCut) {
      const now = pre + cps(word).length;
      if (pos === 'eng') { pre = now; continue; }
      let wp = pinyins.slice(pre, now);
      wp = correctPronunciation(word, wp);
      let si = [];
      let sf = [];
      for (const p of wp) {
        if (p === null || p === undefined) throw new Error(`no pinyin in ${word}`);
        if (isAlpha(p[0])) { si.push(toInitials(p)); sf.push(toFinalsTone3(p)); } else { si.push(p); sf.push(p); }
      }
      pre = now;
      sf = modifiedTone(word, pos, sf);
      [si, sf] = mergeErhua(si, sf, word, pos);
      initials.push(...si);
      finals.push(...sf);
    }
    for (let k = 0; k < Math.min(initials.length, finals.length); k++) {
      const c = initials[k];
      const v = finals[k];
      if (c === v) {
        if (!PUNCT.includes(c)) throw new Error(`AssertionError: ${c} not punctuation`);
        phones.push(c);
        word2ph.push(1);
        continue;
      }
      const vNoTone = v.slice(0, -1);
      const tone = v[v.length - 1];
      let py = c + vNoTone;
      if (!'12345'.includes(tone)) throw new Error(`AssertionError: tone ${v}`);
      if (c) {
        const rep = { uei: 'ui', iou: 'iu', uen: 'un' };
        if (rep[vNoTone]) py = c + rep[vNoTone];
      } else {
        const rep = { ing: 'ying', i: 'yi', in: 'yin', u: 'wu' };
        if (rep[py]) py = rep[py];
        else {
          const single = { v: 'yu', e: 'e', i: 'y', u: 'w' };
          if (single[py[0]] !== undefined) py = single[py[0]] + py.slice(1);
        }
      }
      if (!OPENCPOP[py]) throw new Error(`AssertionError: ${py} not in opencpop (${seg}, ${c + v})`);
      const [nc, nv] = OPENCPOP[py].split(' ');
      phones.push(nc, nv + tone);
      word2ph.push(2);
    }
  }
  return { phones, word2ph };
}

module.exports = { g2p };
