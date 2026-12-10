// OpenCC s2tw (1.4.1 config) on the official dictionaries as text, for g2pW's
// input: normalize, max-match segmentation, then the two-step conversion
// chain, per segment.
const fs = require('fs');
const { dataFile } = require('../data-dir');

function readDict(name) {
  const m = new Map();
  let max = 0;
  for (const line of fs.readFileSync(dataFile('zh', 'opencc', `${name}.txt`), 'utf8').split(/\r?\n/)) {
    if (!line) continue;
    const tab = line.indexOf('\t');
    const key = line.slice(0, tab);
    if (!m.has(key)) m.set(key, line.slice(tab + 1).split(' ')[0]);
    max = Math.max(max, Array.from(key).length);
  }
  return { m, max };
}

function union(...dicts) {
  const m = new Map();
  for (const d of dicts) for (const [k, v] of d.m) if (!m.has(k)) m.set(k, v);
  return { m, max: Math.max(...dicts.map((d) => d.max)) };
}

let D = null;
function dicts() {
  if (!D) {
    const phrases = union(readDict('STPhrases'), readDict('STPhrases_GeneratedFromRegionalPhrases'));
    D = {
      norm: readDict('CJK_Compatibility_Ideographs'),
      seg: phrases,
      chain: [[phrases, readDict('STCharacters')], [readDict('TWVariantsPhrases'), readDict('TWVariants')]],
    };
  }
  return D;
}

// Longest key of `d` starting at cs[i], within cs[i..end).
function matchPrefix(d, cs, i, end) {
  for (let L = Math.min(d.max, end - i); L >= 1; L--) {
    const key = cs.slice(i, i + L).join('');
    const v = d.m.get(key);
    if (v !== undefined) return { L, v };
  }
  return null;
}

// Short-circuit group: the first dict with any prefix match wins.
function convert(group, cs) {
  const out = [];
  let i = 0;
  while (i < cs.length) {
    let hit = null;
    for (const d of group) if ((hit = matchPrefix(d, cs, i, cs.length))) break;
    if (hit) { out.push(...Array.from(hit.v)); i += hit.L; } else { out.push(cs[i]); i++; }
  }
  return out;
}

function segment(cs, d) {
  const segs = [];
  let buf = [];
  let i = 0;
  while (i < cs.length) {
    const hit = matchPrefix(d, cs, i, cs.length);
    if (hit) {
      if (buf.length) { segs.push(buf); buf = []; }
      segs.push(cs.slice(i, i + hit.L));
      i += hit.L;
    } else { buf.push(cs[i]); i++; }
  }
  if (buf.length) segs.push(buf);
  return segs;
}

function s2tw(text) {
  const { norm, seg, chain } = dicts();
  const cs = convert([norm], Array.from(text));
  const out = [];
  for (let s of segment(cs, seg)) {
    for (const group of chain) s = convert(group, s);
    out.push(...s);
  }
  return out.join('');
}

module.exports = { s2tw };
