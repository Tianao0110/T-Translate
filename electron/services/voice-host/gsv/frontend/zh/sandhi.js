// Tone sandhi and erhua: mirrors GPT-SoVITS text/tone_sandhi.py (ToneSandhi)
// and chinese2._merge_erhua. Words are code-point arrays internally; finals
// are tone3 strings ("ao3").
const jieba = require('./jieba');
const { lazyPinyin } = require('./pinyin');
const { readJson } = require('../data-dir');

const MISC = readJson('zh', 'misc.json');
const MUST_NEURAL = new Set(MISC.mustNeural);
const MUST_NOT_NEURAL = new Set(MISC.mustNotNeural);
const PUNC = MISC.sandhiPunc;
const NUMERIC = new Set(Array.from(MISC.numericChars));
const MUST_ERHUA = new Set(MISC.mustErhua);
const NOT_ERHUA = new Set(MISC.notErhua);

const cps = (s) => Array.from(s);
const last2 = (s) => cps(s).slice(-2).join('');
const setTone = (f, t) => f.slice(0, -1) + t;
const toneOf = (f) => f[f.length - 1];
const allThree = (finals) => finals.every((x) => toneOf(x) === '3');
const isNumeric = (c) => NUMERIC.has(c);

function splitWord(word) {
  const list = jieba.cutForSearch(word).map((w, i) => [w, i]);
  list.sort((a, b) => cps(a[0]).length - cps(b[0]).length || a[1] - b[1]);
  const first = list[0][0];
  const w = cps(word);
  const f = cps(first);
  const begin = word.indexOf(first);
  if (begin === 0) return [first, w.slice(f.length).join('')];
  return [w.slice(0, w.length - f.length).join(''), first];
}

function neuralSandhi(word, pos, finals) {
  const w = cps(word);
  for (let j = 1; j < w.length; j++) {
    if (w[j] === w[j - 1] && 'nva'.includes(pos[0]) && !MUST_NOT_NEURAL.has(word)) finals[j] = setTone(finals[j], '5');
  }
  const geIdx = w.indexOf('个');
  const lastC = w[w.length - 1];
  if (w.length >= 1 && '吧呢哈啊呐噻嘛吖嗨呐哦哒额滴哩哟喽啰耶喔诶'.includes(lastC)) finals[finals.length - 1] = setTone(finals[finals.length - 1], '5');
  else if (w.length >= 1 && '的地得'.includes(lastC)) finals[finals.length - 1] = setTone(finals[finals.length - 1], '5');
  else if (w.length === 1 && '了着过'.includes(word) && ['ul', 'uz', 'ug'].includes(pos)) finals[finals.length - 1] = setTone(finals[finals.length - 1], '5');
  else if (w.length > 1 && '们子'.includes(lastC) && ['r', 'n'].includes(pos) && !MUST_NOT_NEURAL.has(word)) finals[finals.length - 1] = setTone(finals[finals.length - 1], '5');
  else if (w.length > 1 && '上下里'.includes(lastC) && ['s', 'l', 'f'].includes(pos)) finals[finals.length - 1] = setTone(finals[finals.length - 1], '5');
  else if (w.length > 1 && '来去'.includes(lastC) && '上下进出回过起开'.includes(w[w.length - 2])) finals[finals.length - 1] = setTone(finals[finals.length - 1], '5');
  else if ((geIdx >= 1 && (isNumeric(w[geIdx - 1]) || '几有两半多各整每做是'.includes(w[geIdx - 1]))) || word === '个') finals[geIdx] = setTone(finals[geIdx], '5');
  else if (MUST_NEURAL.has(word) || MUST_NEURAL.has(last2(word))) finals[finals.length - 1] = setTone(finals[finals.length - 1], '5');

  const wl = splitWord(word);
  const n0 = cps(wl[0]).length;
  const fl = [finals.slice(0, n0), finals.slice(n0)];
  wl.forEach((sub, i) => {
    if (MUST_NEURAL.has(sub) || MUST_NEURAL.has(last2(sub))) {
      const L = fl[i];
      if (!L.length) throw new Error('IndexError in _neural_sandhi');
      L[L.length - 1] = setTone(L[L.length - 1], '5');
    }
  });
  return [...fl[0], ...fl[1]];
}

function buSandhi(word, finals) {
  const w = cps(word);
  if (w.length === 3 && w[1] === '不') finals[1] = setTone(finals[1], '5');
  else {
    w.forEach((c, i) => {
      if (c === '不' && i + 1 < w.length && toneOf(finals[i + 1]) === '4') finals[i] = setTone(finals[i], '2');
    });
  }
  return finals;
}

function yiSandhi(word, finals) {
  const w = cps(word);
  if (w.includes('一') && w.filter((c) => c !== '一').every(isNumeric)) return finals;
  if (w.length === 3 && w[1] === '一' && w[0] === w[2]) finals[1] = setTone(finals[1], '5');
  else if (word.startsWith('第一')) finals[1] = setTone(finals[1], '1');
  else {
    w.forEach((c, i) => {
      if (c === '一' && i + 1 < w.length) {
        if (toneOf(finals[i + 1]) === '4') finals[i] = setTone(finals[i], '2');
        else if (!PUNC.includes(w[i + 1])) finals[i] = setTone(finals[i], '4');
      }
    });
  }
  return finals;
}

function threeSandhi(word, finals) {
  const w = cps(word);
  if (w.length === 2 && allThree(finals)) finals[0] = setTone(finals[0], '2');
  else if (w.length === 3) {
    const wl = splitWord(word);
    const n0 = cps(wl[0]).length;
    if (allThree(finals)) {
      if (n0 === 2) { finals[0] = setTone(finals[0], '2'); finals[1] = setTone(finals[1], '2'); } else if (n0 === 1) finals[1] = setTone(finals[1], '2');
    } else {
      const fl = [finals.slice(0, n0), finals.slice(n0)];
      fl.forEach((sub, i) => {
        if (allThree(sub) && sub.length === 2) sub[0] = setTone(sub[0], '2');
        else if (i === 1 && !allThree(sub) && toneOf(sub[0]) === '3' && toneOf(fl[0][fl[0].length - 1]) === '3') fl[0][fl[0].length - 1] = setTone(fl[0][fl[0].length - 1], '2');
        finals = [...fl[0], ...fl[1]];
      });
    }
  } else if (w.length === 4) {
    const fl = [finals.slice(0, 2), finals.slice(2)];
    finals = [];
    for (const sub of fl) {
      if (allThree(sub)) sub[0] = setTone(sub[0], '2');
      finals.push(...sub);
    }
  }
  return finals;
}

function modifiedTone(word, pos, finals) {
  finals = buSandhi(word, finals);
  finals = yiSandhi(word, finals);
  finals = neuralSandhi(word, pos, finals);
  finals = threeSandhi(word, finals);
  return finals;
}

// --- pre-merge -------------------------------------------------------------
function mergeBu(seg) {
  const out = [];
  let last = '';
  for (const [w, pos] of seg) {
    let word = w;
    if (last === '不') word = last + word;
    if (word !== '不') out.push([word, pos]);
    last = word;
  }
  if (last === '不') out.push([last, 'd']);
  return out;
}

function mergeYi(seg) {
  let out = [];
  let i = 0;
  while (i < seg.length) {
    const [word, pos] = seg[i];
    let merged = false;
    if (i - 1 >= 0 && word === '一' && i + 1 < seg.length) {
      const last = out.length ? out[out.length - 1] : seg[i - 1];
      if (last[0] === seg[i + 1][0] && last[1] === 'v' && seg[i + 1][1] === 'v') {
        if (!out.length) throw new Error('IndexError in _merge_yi');
        out[out.length - 1] = [last[0] + '一' + seg[i + 1][0], last[1]];
        i += 2;
        merged = true;
      }
    }
    if (!merged) { out.push([word, pos]); i++; }
  }
  const seg2 = out;
  out = [];
  for (const [word, pos] of seg2) {
    if (out.length && out[out.length - 1][0] === '一') out[out.length - 1][0] += word;
    else out.push([word, pos]);
  }
  return out;
}

const isRedup = (w) => { const c = cps(w); return c.length === 2 && c[0] === c[1]; };

function mergeThree(seg, second) {
  const out = [];
  const subs = seg.map(([w]) => lazyPinyin(w, 'FINALS_TONE3'));
  const mergeLast = new Array(seg.length).fill(false);
  seg.forEach(([word, pos], i) => {
    let cond;
    if (!second) cond = i - 1 >= 0 && allThree(subs[i - 1]) && allThree(subs[i]) && !mergeLast[i - 1];
    else {
      if (i - 1 >= 0 && (!subs[i - 1].length || !subs[i].length)) throw new Error('IndexError in _merge_continuous_three_tones_2');
      cond = i - 1 >= 0 && toneOf(subs[i - 1][subs[i - 1].length - 1]) === '3' && toneOf(subs[i][0]) === '3' && !mergeLast[i - 1];
    }
    if (cond) {
      if (!isRedup(seg[i - 1][0]) && cps(seg[i - 1][0]).length + cps(seg[i][0]).length <= 3) {
        out[out.length - 1][0] += seg[i][0];
        mergeLast[i] = true;
      } else out.push([word, pos]);
    } else out.push([word, pos]);
  });
  return out;
}

function mergeEr(seg) {
  const out = [];
  seg.forEach(([word, pos], i) => {
    if (i - 1 >= 0 && word === '儿' && seg[i - 1][0] !== '#') out[out.length - 1][0] += word;
    else out.push([word, pos]);
  });
  return out;
}

function mergeRedup(seg) {
  const out = [];
  for (const [word, pos] of seg) {
    if (out.length && word === out[out.length - 1][0]) out[out.length - 1][0] += word;
    else out.push([word, pos]);
  }
  return out;
}

const tryOr = (fn, seg) => { try { return fn(seg); } catch { return seg; } };
const clone = (seg) => seg.map(([w, p]) => [w, p]);

function preMerge(seg) {
  seg = mergeBu(seg);
  seg = tryOr((s) => mergeYi(clone(s)), seg);
  seg = mergeRedup(seg);
  seg = tryOr((s) => mergeThree(clone(s), false), seg);
  seg = tryOr((s) => mergeThree(clone(s), true), seg);
  seg = mergeEr(seg);
  return seg;
}

// chinese2._merge_erhua
function mergeErhua(initials, finals, word, pos) {
  const w = cps(word);
  finals.forEach((phn, i) => {
    if (i === finals.length - 1 && w[i] === '儿' && phn === 'er1') finals[i] = 'er2';
  });
  if (!MUST_ERHUA.has(word) && (NOT_ERHUA.has(word) || ['a', 'j', 'nr'].includes(pos))) return [initials, finals];
  if (finals.length !== w.length) return [initials, finals];
  const ni = [];
  const nf = [];
  finals.forEach((phn, i) => {
    let p = phn;
    if (i === finals.length - 1 && w[i] === '儿' && (p === 'er2' || p === 'er5') && !NOT_ERHUA.has(last2(word)) && nf.length) {
      const prev = nf[nf.length - 1];
      p = 'er' + prev[prev.length - 1];
    }
    ni.push(initials[i]);
    nf.push(p);
  });
  return [ni, nf];
}

module.exports = { preMerge, modifiedTone, mergeErhua };
