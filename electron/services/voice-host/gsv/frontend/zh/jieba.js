// Word segmentation as GPT-SoVITS gets it from jieba_fast: cut (DAG + finalseg
// HMM), cut_for_search, and posseg.lcut (DAG + POS HMM). Strings are handled
// as code-point arrays so indices match Python.
const { readJson } = require('../data-dir');

const load = (f) => readJson('zh', f);

const { total, freq: FREQ_OBJ } = load('jieba_freq.json');
const FREQ = new Map(Object.entries(FREQ_OBJ));
const TAG = new Map(Object.entries(load('jieba_tag.json')));
const FS = load('jieba_finalseg.json');
const PS = load('jieba_posseg.json');
const LOG_TOTAL = Math.log(total);
const MIN_FLOAT = -3.14e100;
const MIN_INF = -Infinity;

const chars = (s) => Array.from(s);
const freqOf = (w) => FREQ.get(w) || 0;

// Python's max over (value, key) tuples: higher value wins, ties go to the larger key.
function better(a, aKey, b, bKey) {
  if (a !== b) return a > b;
  return aKey > bKey;
}

function getDAG(cs) {
  const N = cs.length;
  const dag = new Array(N);
  for (let k = 0; k < N; k++) {
    const list = [];
    let i = k;
    let frag = cs[k];
    while (i < N && FREQ.has(frag)) {
      if (FREQ.get(frag)) list.push(i);
      i++;
      frag = cs.slice(k, i + 1).join('');
    }
    if (!list.length) list.push(k);
    dag[k] = list;
  }
  return dag;
}

function calcRoute(cs, dag) {
  const N = cs.length;
  const route = new Array(N + 1);
  route[N] = [0, 0];
  for (let idx = N - 1; idx >= 0; idx--) {
    let best = null;
    for (const x of dag[idx]) {
      const w = cs.slice(idx, x + 1).join('');
      const v = Math.log(freqOf(w) || 1) - LOG_TOTAL + route[x + 1][0];
      if (!best || better(v, x, best[0], best[1])) best = [v, x];
    }
    route[idx] = best;
  }
  return route;
}

// finalseg: B/M/E/S HMM for runs of single chars not in the dictionary.
const PREV = { B: 'ES', M: 'MB', S: 'SE', E: 'BM' };
function finalViterbi(cs) {
  const V = [{}];
  let path = {};
  for (const y of 'BMES') {
    V[0][y] = FS.start[y] + (FS.emit[y][cs[0]] ?? MIN_FLOAT);
    path[y] = [y];
  }
  for (let t = 1; t < cs.length; t++) {
    V.push({});
    const next = {};
    for (const y of 'BMES') {
      const em = FS.emit[y][cs[t]] ?? MIN_FLOAT;
      let best = null;
      for (const y0 of PREV[y]) {
        const v = V[t - 1][y0] + (FS.trans[y0][y] ?? MIN_FLOAT) + em;
        if (!best || better(v, y0, best[0], best[1])) best = [v, y0];
      }
      V[t][y] = best[0];
      next[y] = [...path[best[1]], y];
    }
    path = next;
  }
  const last = V[cs.length - 1];
  const state = better(last.E, 'E', last.S, 'S') ? 'E' : 'S';
  return path[state];
}

function* finalCutHan(cs) {
  const pos = finalViterbi(cs);
  let begin = 0;
  let nexti = 0;
  for (let i = 0; i < cs.length; i++) {
    if (pos[i] === 'B') begin = i;
    else if (pos[i] === 'E') { yield cs.slice(begin, i + 1).join(''); nexti = i + 1; } else if (pos[i] === 'S') { yield cs[i]; nexti = i + 1; }
  }
  if (nexti < cs.length) yield cs.slice(nexti).join('');
}

const RE_FS_HAN = /([一-鿕]+)/;
const RE_FS_SKIP = /([a-zA-Z0-9]+(?:\.\d+)?%?)/;
function* finalCut(s) {
  for (const blk of s.split(RE_FS_HAN)) {
    if (/^[一-鿕]/.test(blk)) {
      yield* finalCutHan(chars(blk));
    } else {
      for (const x of blk.split(RE_FS_SKIP)) if (x) yield x;
    }
  }
}

function* cutDAG(blk) {
  const cs = chars(blk);
  const route = calcRoute(cs, getDAG(cs));
  let x = 0;
  let buf = '';
  const flush = function* () {
    if (!buf) return;
    if (chars(buf).length === 1) yield buf;
    else if (!freqOf(buf)) yield* finalCut(buf);
    else yield* chars(buf);
    buf = '';
  };
  while (x < cs.length) {
    const y = route[x][1] + 1;
    const w = cs.slice(x, y).join('');
    if (y - x === 1) buf += w;
    else {
      yield* flush();
      yield w;
    }
    x = y;
  }
  yield* flush();
}

const RE_HAN_DEFAULT = /([一-鿕a-zA-Z0-9+#&._%]+)/u;
const RE_SKIP_DEFAULT = /(\r\n|\s)/u;
function* cut(sentence) {
  for (const blk of sentence.split(RE_HAN_DEFAULT)) {
    if (!blk) continue;
    if (/^[一-鿕a-zA-Z0-9+#&._%]/u.test(blk)) {
      yield* cutDAG(blk);
    } else {
      for (const x of blk.split(RE_SKIP_DEFAULT)) {
        if (/^(\r\n|\s)/u.test(x)) yield x;
        else yield* chars(x);
      }
    }
  }
}

function cutForSearch(sentence) {
  const out = [];
  for (const w of cut(sentence)) {
    const cs = chars(w);
    if (cs.length > 2) {
      for (let i = 0; i < cs.length - 1; i++) {
        const g = cs[i] + cs[i + 1];
        if (freqOf(g)) out.push(g);
      }
    }
    if (cs.length > 3) {
      for (let i = 0; i < cs.length - 2; i++) {
        const g = cs[i] + cs[i + 1] + cs[i + 2];
        if (freqOf(g)) out.push(g);
      }
    }
    out.push(w);
  }
  return out;
}

// --- posseg ---------------------------------------------------------------
const ALL_STATES = Object.keys(PS.trans);
const TRANS = new Map(ALL_STATES.map((s) => [s, PS.trans[s]]));
function posViterbi(cs) {
  const V = [new Map()];
  const mem = [new Map()];
  for (const y of PS.charState[cs[0]] || ALL_STATES) {
    V[0].set(y, PS.start[y] + (PS.emit[y][cs[0]] ?? MIN_FLOAT));
    mem[0].set(y, '');
  }
  for (let t = 1; t < cs.length; t++) {
    V.push(new Map());
    mem.push(new Map());
    const prev = [...mem[t - 1].keys()].filter((x) => Object.keys(TRANS.get(x)).length > 0);
    const expect = new Set();
    for (const x of prev) for (const y of Object.keys(TRANS.get(x))) expect.add(y);
    let obs = (PS.charState[cs[t]] || ALL_STATES).filter((y) => expect.has(y));
    if (!obs.length) obs = expect.size ? [...expect] : ALL_STATES;
    for (const y of obs) {
      const em = PS.emit[y][cs[t]] ?? MIN_FLOAT;
      let best = null;
      for (const y0 of prev) {
        const v = V[t - 1].get(y0) + (TRANS.get(y0)[y] ?? MIN_INF) + em;
        if (!best || better(v, stateKey(y0), best[0], stateKey(best[1]))) best = [v, y0];
      }
      V[t].set(y, best[0]);
      mem[t].set(y, best[1]);
    }
  }
  let best = null;
  for (const y of mem[cs.length - 1].keys()) {
    const v = V[cs.length - 1].get(y);
    if (!best || better(v, stateKey(y), best[0], stateKey(best[1]))) best = [v, y];
  }
  const route = new Array(cs.length);
  let state = best[1];
  for (let i = cs.length - 1; i >= 0; i--) {
    route[i] = state.split('|');
    state = mem[i].get(state);
  }
  return route;
}
// Python compares state tuples ('B', 'n'); a separator below any letter keeps that order.
const stateKey = (s) => s.replace('|', '\u0001');

function* posCutHan(cs) {
  const route = posViterbi(cs);
  let begin = 0;
  let nexti = 0;
  for (let i = 0; i < cs.length; i++) {
    const [pos, tag] = route[i];
    if (pos === 'B') begin = i;
    else if (pos === 'E') { yield [cs.slice(begin, i + 1).join(''), tag]; nexti = i + 1; } else if (pos === 'S') { yield [cs[i], tag]; nexti = i + 1; }
  }
  if (nexti < cs.length) yield [cs.slice(nexti).join(''), route[nexti][1]];
}

const RE_HAN_DETAIL = /([一-鿕]+)/;
const RE_SKIP_DETAIL = /([.0-9]+|[a-zA-Z0-9]+)/;
const RE_NUM = /^[.0-9]+/;
const RE_ENG = /^[a-zA-Z0-9]+/;
function* posCutDetail(s) {
  for (const blk of s.split(RE_HAN_DETAIL)) {
    if (/^[一-鿕]/.test(blk)) yield* posCutHan(chars(blk));
    else {
      for (const x of blk.split(RE_SKIP_DETAIL)) {
        if (!x) continue;
        if (RE_NUM.test(x)) yield [x, 'm'];
        else if (RE_ENG.test(x)) yield [x, 'eng'];
        else yield [x, 'x'];
      }
    }
  }
}

function* posCutDAG(blk) {
  const cs = chars(blk);
  const route = calcRoute(cs, getDAG(cs));
  let x = 0;
  let buf = '';
  const tagOf = (w) => TAG.get(w) || 'x';
  const flush = function* () {
    if (!buf) return;
    if (chars(buf).length === 1) yield [buf, tagOf(buf)];
    else if (!freqOf(buf)) yield* posCutDetail(buf);
    else for (const c of chars(buf)) yield [c, tagOf(c)];
    buf = '';
  };
  while (x < cs.length) {
    const y = route[x][1] + 1;
    const w = cs.slice(x, y).join('');
    if (y - x === 1) buf += w;
    else {
      yield* flush();
      yield [w, tagOf(w)];
    }
    x = y;
  }
  yield* flush();
}

const RE_HAN_INTERNAL = /([一-鿕a-zA-Z0-9+#&._]+)/u;
const RE_SKIP_INTERNAL = /(\r\n|\s)/u;
function posLcut(sentence) {
  const out = [];
  for (const blk of sentence.split(RE_HAN_INTERNAL)) {
    if (/^[一-鿕a-zA-Z0-9+#&._]/u.test(blk)) {
      for (const p of posCutDAG(blk)) out.push(p);
    } else {
      for (const x of blk.split(RE_SKIP_INTERNAL)) {
        if (/^(\r\n|\s)/u.test(x)) out.push([x, 'x']);
        else {
          const isEng = /^[a-zA-Z0-9]+/.test(x);
          for (const xx of chars(x)) {
            if (RE_NUM.test(xx)) out.push([xx, 'm']);
            else if (isEng) out.push([xx, 'eng']);
            else out.push([xx, 'x']);
          }
        }
      }
    }
  }
  return out;
}

module.exports = { cut: (s) => [...cut(s)], cutForSearch, posLcut, FREQ };
