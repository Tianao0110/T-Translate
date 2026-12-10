'use strict';
// English text -> v2 phones: the GPT-SoVITS English frontend (text_normalize +
// en_G2p + clean_text(lang="en")) with its normalization misreadings
// corrected (docs/design/listen.md). Tables come from the base pack's en/ folder.

const fs = require('fs');
const path = require('path');
const { dataFile } = require('./data-dir');

const DATA = dataFile('en');

// ---------------------------------------------------------------------------
// Python regex building blocks (re module, str patterns are Unicode-aware)

const PW = '[\\p{L}\\p{N}_]'; // Python \w
const PS = '[\\t\\n\\v\\f\\r \\x1c-\\x1f\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]'; // Python \s
const NOT_W_BEFORE = `(?<!${PW})`;
const NOT_W_AFTER = `(?!${PW})`;

function pyStrip(s) {
  return s.replace(new RegExp(`^${PS}+|${PS}+$`, 'gu'), '');
}

function pyInt(s) {
  if (!/^[0-9]+$/.test(s)) throw new Error(`ValueError: invalid literal for int(): '${s}'`);
  return BigInt(s);
}

function replaceAll(s, find, rep) {
  return s.split(find).join(rep);
}

// ---------------------------------------------------------------------------
// inflect (number_to_words / ordinal) subset

const NTH = { 0: 'th', 1: 'st', 2: 'nd', 3: 'rd', 4: 'th', 5: 'th', 6: 'th', 7: 'th', 8: 'th', 9: 'th', 11: 'th', 12: 'th', 13: 'th' };
const NTH_SUFF = new Set(['th', 'st', 'nd', 'rd']);
const ORDINAL = { ty: 'tieth', one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' };
const ORDINAL_SUFF = /(ty|one|two|three|five|eight|nine|twelve)$/;
const UNIT = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const TEEN = ['ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TEN = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const MILL = [' ', ' thousand', ' million', ' billion', ' trillion', ' quadrillion', ' quintillion', ' sextillion', ' septillion', ' octillion', ' nonillion', ' decillion'];

const D = '\\p{Nd}';
const ND = '\\P{Nd}';
const RE_DIGIT_GROUP = new RegExp(`(${D})`, 'gu');
const RE_TWO_DIGITS = new RegExp(`(${D})(${D})`, 'gu');
const RE_THREE_DIGITS = new RegExp(`(${D})(${D})(${D})`, 'gu');
const RE_THREE_DIGITS_WORD = new RegExp(`(${D})(${D})(${D})(?=${ND}*$)`, 'u');
const RE_TWO_DIGITS_WORD = new RegExp(`(${D})(${D})(?=${ND}*$)`, 'u');
const RE_ONE_DIGIT_WORD = new RegExp(`(${D})(?=${ND}*$)`, 'u');
const RE_NON_DIGIT = new RegExp(ND, 'gu');
const RE_WHITESPACES_COMMA = new RegExp(`${PS}+,`, 'gu');
const RE_COMMA_WORD = new RegExp(`, ((?:(?!${PS}).)+)${PS}+$`, 'u');
const RE_WHITESPACES = new RegExp(`${PS}+`, 'gu');

function firstOnly(re) {
  return new RegExp(re.source, re.flags.replace('g', ''));
}

class Inflect {
  millfn(ind = 0) {
    if (ind > MILL.length - 1) throw new Error('NumOutOfRangeError');
    return MILL[ind];
  }
  unitfn(units, mindex = 0) {
    return `${UNIT[units]}${this.millfn(mindex)}`;
  }
  tenfn(tens, units, mindex = 0) {
    if (tens !== 1) {
      const hyphen = tens && units ? '-' : '';
      return `${TEN[tens]}${hyphen}${UNIT[units]}${this.millfn(mindex)}`;
    }
    return `${TEEN[units]}${MILL[mindex]}`;
  }
  hundfn(hundreds, tens, units, mindex) {
    if (hundreds) {
      const andword = tens || units ? ` ${this.args.andword} ` : '';
      return `${UNIT[hundreds]} hundred${andword}${this.tenfn(tens, units)}${this.millfn(mindex)}, `;
    }
    if (tens || units) return `${this.tenfn(tens, units)}${this.millfn(mindex)}, `;
    return '';
  }
  group1sub(u) {
    const units = Number(u);
    if (units === 1) return ` ${this.args.one}, `;
    if (units) return `${UNIT[units]}, `;
    return ` ${this.args.zero}, `;
  }
  group1bsub(u) {
    const units = Number(u);
    if (units) return `${UNIT[units]}, `;
    return ` ${this.args.zero}, `;
  }
  group2sub(t, u) {
    const tens = Number(t);
    const units = Number(u);
    if (tens) return `${this.tenfn(tens, units)}, `;
    if (units) return ` ${this.args.zero} ${UNIT[units]}, `;
    return ` ${this.args.zero} ${this.args.zero}, `;
  }
  group3sub(h, t, u) {
    const hundreds = Number(h);
    const tens = Number(t);
    const units = Number(u);
    let hunword;
    if (hundreds === 1) hunword = ` ${this.args.one}`;
    else if (hundreds) hunword = String(UNIT[hundreds]);
    else hunword = ` ${this.args.zero}`;
    let tenword;
    if (tens) tenword = this.tenfn(tens, units);
    else if (units) tenword = ` ${this.args.zero} ${UNIT[units]}`;
    else tenword = ` ${this.args.zero} ${this.args.zero}`;
    return `${hunword} ${tenword}, `;
  }
  enword(num, group) {
    if (group === 1) {
      num = num.replace(RE_DIGIT_GROUP, (m, a) => this.group1sub(a));
    } else if (group === 2) {
      num = num.replace(RE_TWO_DIGITS, (m, a, b) => this.group2sub(a, b));
      num = num.replace(firstOnly(RE_DIGIT_GROUP), (m, a) => this.group1bsub(a));
    } else if (group === 3) {
      num = num.replace(RE_THREE_DIGITS, (m, a, b, c) => this.group3sub(a, b, c));
      num = num.replace(firstOnly(RE_TWO_DIGITS), (m, a, b) => this.group2sub(a, b));
      num = num.replace(firstOnly(RE_DIGIT_GROUP), (m, a) => this.group1sub(a));
    } else if (pyInt(num) === 0n) {
      num = this.args.zero;
    } else if (pyInt(num) === 1n) {
      num = this.args.one;
    } else {
      num = num.replace(new RegExp(`^${PS}+`, 'u'), '').replace(/^0+/, '');
      this.millCount = 0;
      while (RE_THREE_DIGITS_WORD.test(num)) {
        num = num.replace(RE_THREE_DIGITS_WORD, (m, a, b, c) => {
          const r = this.hundfn(Number(a), Number(b), Number(c), this.millCount);
          this.millCount += 1;
          return r;
        });
      }
      num = num.replace(RE_TWO_DIGITS_WORD, (m, a, b) => `${this.tenfn(Number(a), Number(b), this.millCount)}, `);
      num = num.replace(RE_ONE_DIGIT_WORD, (m, a) => `${this.unitfn(Number(a), this.millCount)}, `);
    }
    return num;
  }
  subOrd(val) {
    const nw = val.replace(ORDINAL_SUFF, (m, a) => ORDINAL[a]);
    return nw + (nw === val ? 'th' : '');
  }
  ordinal(num) {
    // num: string (digits or words), as called from expend.py
    if (/^\p{Nd}/u.test(num)) {
      let n;
      if (num.includes('.')) {
        const last = num[num.length - 1];
        n = /^[0-9]$/.test(last) ? BigInt(last) : pyInt(num.slice(0, -1));
      } else {
        n = pyInt(num);
      }
      const post = NTH[Number(n % 100n)] !== undefined ? NTH[Number(n % 100n)] : NTH[Number(n % 10n)];
      return `${num}${post}`;
    }
    return this.subOrd(num);
  }
  numberToWords(num, { group = 0, andword = 'and', zero = 'zero', one = 'one' } = {}) {
    const comma = ',';
    const decimal = 'point';
    this.args = { andword, zero, one };
    num = String(num);
    const sign = { '+': 'plus', '-': 'minus' }[num.replace(new RegExp(`^${PS}+`, 'u'), '')[0]] || '';
    if (NTH_SUFF.has(num)) num = zero;
    const myord = NTH_SUFF.has(num.slice(-2));
    if (myord) num = num.slice(0, -2);

    let chunks;
    if (group !== 0) chunks = num.split('.');
    else {
      const i = num.indexOf('.');
      chunks = i < 0 ? [num] : [num.slice(0, i), num.slice(i + 1)];
    }
    const finalpoint = chunks[chunks.length - 1] === '';
    if (finalpoint) chunks = chunks.slice(0, -1);

    const loopstart = chunks[0] === '' ? 1 : 0;
    let first = loopstart ? false : true; // true / false / null (Python None)

    const handleChunk = (chunk) => {
      chunk = chunk.replace(RE_NON_DIGIT, '');
      if (chunk === '') chunk = '0';
      if (group === 0 && !first) chunk = this.enword(chunk, 1);
      else chunk = this.enword(chunk, group);
      if (chunk.slice(-2) === ', ') chunk = chunk.slice(0, -2);
      chunk = chunk.replace(RE_WHITESPACES_COMMA, ',');
      if (group === 0 && first) chunk = chunk.replace(RE_COMMA_WORD, (m, a) => ` ${andword} ${a}`);
      chunk = chunk.replace(RE_WHITESPACES, ' ');
      chunk = pyStrip(chunk);
      if (first) first = null;
      return chunk;
    };
    for (let i = loopstart; i < chunks.length; i++) chunks[i] = handleChunk(chunks[i]);

    let numchunks = [];
    if (first !== false) numchunks = chunks[0].split(`${comma} `); // Python: first != 0
    if (myord && numchunks.length) numchunks[numchunks.length - 1] = this.subOrd(numchunks[numchunks.length - 1]);
    for (const chunk of chunks.slice(1)) {
      numchunks.push(decimal);
      numchunks.push(...chunk.split(`${comma} `));
    }
    if (finalpoint) numchunks.push(decimal);

    const signout = sign ? `${sign} ` : '';
    let valout;
    if (group) valout = numchunks.join(', ');
    else {
      // _render
      const rest = numchunks.slice();
      const firstItem = rest.shift();
      let out = firstItem;
      let f = !firstItem.endsWith(decimal);
      for (const nc of rest) {
        if (nc === decimal) f = false;
        else if (f) out += comma;
        out += ` ${nc}`;
      }
      valout = out;
    }
    return signout + valout;
  }
}

const inflect = new Inflect();

// ---------------------------------------------------------------------------
// en_normalization/expend.py

const MEASUREMENT_MAP = {
  m: ['meter', 'meters'],
  km: ['kilometer', 'kilometers'],
  'km/h': ['kilometer per hour', 'kilometers per hour'],
  ft: ['feet', 'feet'],
  L: ['liter', 'liters'],
  tbsp: ['tablespoon', 'tablespoons'],
  tsp: ['teaspoon', 'teaspoons'],
  h: ['hour', 'hours'],
  min: ['minute', 'minutes'],
  s: ['second', 'seconds'],
  '°C': ['degree celsius', 'degrees celsius'],
  '°F': ['degree fahrenheit', 'degrees fahrenheit'],
  mm: ['millimeter', 'millimeters'],
  cm: ['centimeter', 'centimeters'],
  kg: ['kilogram', 'kilograms'],
  ml: ['milliliter', 'milliliters'],
  ms: ['millisecond', 'milliseconds'],
};
const RE_DEGREE_SPACE = /([0-9]) ?° ?([CF])(?![A-Za-z])/gu;
const RE_DEGREE_BARE = /([0-9])°/gu;
const RE_VERSION = /(?<![0-9.])([0-9]+(?:\.[0-9]+){2,})(?!\.?[0-9])/gu;
const RE_DIGIT_LETTER = /([0-9])(?=[A-Za-z])/gu;
const RE_LETTER_DIGIT = /([A-Za-z])(?=[0-9])/gu;
const RE_SPACED_UNIT = /(?<![\p{L}\p{N}_])([0-9]+(?:\.[0-9]+)?) (km\/h|mm|cm|km|kg|ml|ms|ft|tbsp|tsp|min)(?![\p{L}\p{N}_])/gu;
const RE_THOUSANDS = /(?<![0-9,])[0-9]{1,3}(?:,[0-9]{3})+(?![0-9]|,[0-9])/gu;
const RE_COMMA_LIST = /([0-9]),(?=[0-9])/gu;
const RE_AMPM_AFTER = /^ ?(?:[ap]\.?m\.?)(?![A-Za-z])/i;
const isDecade = (n) => /^(?:[1-9]0|1[0-9][0-9]0|20[0-9]0)$/.test(n);
const plural = (w) => (w.endsWith('y') ? w.slice(0, -1) + 'ies' : w + 's');

const RE_ORDINAL_NUMBER = new RegExp(`${NOT_W_BEFORE}([0-9]+)\\. `, 'gu');
const RE_TIME = new RegExp(`${NOT_W_BEFORE}([01]?[0-9]|2[0-3]):([0-5][0-9])${NOT_W_AFTER}`, 'gu');
const RE_MEASUREMENT = new RegExp(`${NOT_W_BEFORE}([0-9]+(\\.[0-9]+)?(km/h|mm|cm|km|kg|ml|ms|m|ft|L|tbsp|tsp|h|min|s|°C|°F))${NOT_W_AFTER}`, 'gu');
const RE_POUNDS_START = /£([0-9.,]*[0-9]+)/gu;
const RE_POUNDS_END = /([0-9.,]*[0-9]+)£/gu;
const RE_DOLLARS_START = /\$([0-9.,]*[0-9]+)/gu;
const RE_DOLLARS_END = /([0-9.,]*[0-9]+)\$/gu;
const RE_DECIMAL = new RegExp(`([0-9]+\\.${PS}*[0-9]+)`, 'gu');
const RE_FRACTION = /([0-9]+\/[0-9]+)/gu;
const RE_ORDINAL = /[0-9]+(st|nd|rd|th)/gu;
const RE_NUMBER = /[0-9]+/gu;

const SUP = '[⁰¹²³⁴⁵⁶⁷⁸⁹ˣʸⁿ]';
const OPERAND = `((-?)((${D}+)(\\.${D}+)?${SUP}*)|(\\.${D}+${SUP}*)|((?<![A-Za-z])[A-Za-z](?![A-Za-z])${SUP}*))`;
const RE_ASMD = new RegExp(`${OPERAND}${PS}+([+\\-×÷=])${PS}+${OPERAND}`, 'gu');
const RE_ASMD_TEST = firstOnly(RE_ASMD);
const ASMD_MAP = { '+': ' plus ', '-': ' minus ', '×': ' times ', '÷': ' divided by ', '=': ' equals ' };
const RE_INTEGER = new RegExp(`(^|${PS}+)(-)(${D}+)`, 'gu');

const cardinal = (n) => replaceAll(inflect.numberToWords(String(n), { andword: '' }), ', ', ' ');

function expandMoney(match, big, bigOne, small, smallOne, zeroWord) {
  match = match.replace(/,/g, '');
  const parts = match.split('.');
  if (parts.length > 2) return `${match} ${big}`;
  const a = parts[0] ? pyInt(parts[0]) : 0n;
  const b = parts.length > 1 && parts[1] ? pyInt(parts[1].padEnd(2, '0')) : 0n;
  const bu = a === 1n ? bigOne : big;
  const su = b === 1n ? smallOne : small;
  if (a && b) return `${cardinal(a)} ${bu} and ${cardinal(b)} ${su}`;
  if (a) return `${cardinal(a)} ${bu}`;
  if (b) return `${cardinal(b)} ${su}`;
  return zeroWord;
}

function expandNumber(m) {
  const num = pyInt(m);
  if (num > 1000n && num < 3000n) {
    if (num === 2000n) return 'two thousand';
    if (num > 2000n && num < 2010n) return 'two thousand ' + inflect.numberToWords((num % 100n).toString());
    if (num % 100n === 0n) return inflect.numberToWords((num / 100n).toString()) + ' hundred';
    return replaceAll(inflect.numberToWords(num.toString(), { andword: '', zero: 'oh', group: 2 }), ', ', ' ');
  }
  return cardinal(num);
}

function normalize(text) {
  text = text.replace(RE_ORDINAL_NUMBER, (m, a) => inflect.ordinal(a) + ', ');

  while (RE_ASMD_TEST.test(text)) {
    text = text.replace(RE_ASMD, (...g) => g[1] + ASMD_MAP[g[8]] + g[9]);
  }
  text = text.replace(RE_INTEGER, (m, lead, sign, number) => `${lead}${sign ? 'negative ' : ''}${number}`);

  text = text.replace(RE_THOUSANDS, (m, offset, whole) => {
    const n = replaceAll(m, ',', '');
    if (/[$£]/.test(whole[offset - 1] || '') || /^\.[0-9]/.test(whole.slice(offset + m.length))) return n;
    return cardinal(n);
  });
  text = text.replace(RE_COMMA_LIST, '$1, ');
  text = text.replace(RE_TIME, (m, h, mi, offset, whole) => {
    let hours = Number(pyInt(h));
    const minutes = Number(pyInt(mi));
    let period = '';
    if (!RE_AMPM_AFTER.test(whole.slice(offset + m.length))) {
      if (hours === 0) period = ' a.m.';
      else if (hours > 12) period = ' p.m.';
    }
    if (hours === 0) hours = 12;
    if (hours > 12) hours -= 12;
    const hourWord = inflect.numberToWords(String(hours));
    if (minutes === 0) return `${hourWord} o'clock${period}`;
    const minuteWord = (minutes < 10 ? 'oh ' : '') + inflect.numberToWords(String(minutes));
    return `${hourWord} ${minuteWord}${period}`;
  });
  text = text.replace(RE_DEGREE_SPACE, '$1°$2');
  text = text.replace(RE_SPACED_UNIT, '$1$2');
  text = text.replace(RE_MEASUREMENT, (m, g1, g2, sign) => {
    const n = g1.slice(0, -sign.length);
    if (sign === 's' && isDecade(n)) return plural(expandNumber(n));
    let ptr = 1;
    const num = pyInt(replaceAll(replaceAll(g1, sign, ''), '.', ''));
    if (g2 === undefined && num === 1n) ptr = 0;
    return replaceAll(g1, sign, ' ' + MEASUREMENT_MAP[sign][ptr]);
  });
  const pounds = (m, a) => expandMoney(a, 'pounds', 'pound', 'pence', 'penny', 'zero pounds');
  const dollars = (m, a) => expandMoney(a, 'dollars', 'dollar', 'cents', 'cent', 'zero dollars');
  text = text.replace(RE_POUNDS_START, pounds);
  text = text.replace(RE_POUNDS_END, pounds);
  text = text.replace(RE_DOLLARS_START, dollars);
  text = text.replace(RE_DOLLARS_END, dollars);
  text = text.replace(RE_VERSION, (m) => m.split('.').join(' point '));
  text = text.replace(RE_DEGREE_BARE, '$1 degrees');
  text = text.replace(RE_DECIMAL, (m, a) => {
    const parts = a.split('.');
    return cardinal(pyInt(parts[0])) + ' point ' + [...parts[1]].join(' ');
  });
  text = text.replace(RE_FRACTION, (m) => {
    const [ns, ds] = m.split('/');
    const numerator = pyInt(ns);
    const denominator = pyInt(ds);
    const numeratorPart = inflect.numberToWords(numerator.toString());
    let denominatorPart;
    if (denominator === 2n) denominatorPart = numerator === 1n ? 'half' : 'halves';
    else if (denominator === 1n) return numeratorPart;
    else {
      denominatorPart = inflect.ordinal(inflect.numberToWords(denominator.toString()));
      if (numerator > 1n) denominatorPart += 's';
    }
    return `${numeratorPart} ${denominatorPart}`;
  });
  text = text.replace(RE_ORDINAL, (m) => inflect.numberToWords(m));
  text = text.replace(RE_DIGIT_LETTER, '$1 ').replace(RE_LETTER_DIGIT, '$1 ');
  text = text.replace(RE_NUMBER, (m) => expandNumber(m));

  text = text.normalize('NFD').replace(/\p{Mn}/gu, '');

  text = text.replace(/%/g, ' percent');
  text = text.replace(/[^ A-Za-z'.,?!-]/gu, '');
  text = text.replace(/i\.e\./gi, 'that is');
  text = text.replace(/e\.g\./gi, 'for example');
  text = text.replace(/(?<!^)(?<![\s])([A-Z])/g, ' $1');
  return text;
}

// ---------------------------------------------------------------------------
// english.text_normalize

// Clause marks become commas (a colon between digits is a time); curly apostrophes become '.
const RE_REP = /(?<![0-9]):|:(?![0-9])|[;：，；]|[’‘]|[。！？]/gu;
const REP_LOOKUP = new Map([['。', '.'], ['！', '!'], ['？', '?'], ['’', "'"], ['‘', "'"]]);

let PUNCT = null;
let RE_CONSEC_PUNCT = null;
let RE_SPACE_PUNCT = null;
let RE_SPACE_MARK_WORD = null;

function textNormalize(text) {
  load();
  text = text.replace(RE_REP, (m) => REP_LOOKUP.get(m) || ',');
  text = normalize(text);
  text = text.replace(RE_SPACE_PUNCT, '$1').replace(RE_SPACE_MARK_WORD, '$1').replace(RE_CONSEC_PUNCT, '$1');
  return text;
}

// ---------------------------------------------------------------------------
// nltk TweetTokenizer (preserve_case=True, match_phone_numbers=True)
// Input is always normalized text, so only the ASCII-reachable alternatives matter;
// the emoji ZWJ / flag alternatives cannot match it and are omitted.

const TW_URLS =
  '(?:https?:(?:\\/{1,3}|[a-z0-9%])|[a-z0-9.\\-]+[.](?:[a-z]{2,13})\\/)' +
  '(?:[^\\s()<>{}\\[\\]]+|\\([^\\s()]*?\\([^\\s()]+\\)[^\\s()]*?\\)|\\([^\\s]+?\\))+' +
  '(?:\\([^\\s()]*?\\([^\\s()]+\\)[^\\s()]*?\\)|\\([^\\s]+?\\)|[^\\s`!()\\[\\]{};:\'".,<>?«»“”‘’])' +
  '|(?:(?<!@)[a-z0-9]+(?:[.\\-][a-z0-9]+)*[.](?:[a-z]{2,13})\\b\\/?(?!@))';
const TW_PHONE = '(?:(?:\\+?[01][ *\\-.\\)]*)?(?:[\\(]?\\d{3}[ *\\-.\\)]*)?\\d{3}[ *\\-.\\)]*\\d{4})';
const TW_EMOTICONS =
  "(?:[<>]?[:;=8][\\-o\\*']?[\\)\\]\\(\\[dDpP/\\:\\}\\{@\\|\\\\]|[\\)\\]\\(\\[dDpP/\\:\\}\\{@\\|\\\\][\\-o\\*']?[:;=8][<>]?|<\\/?3)";
const TW_REST = [
  '<[^>\\s]+>',
  '[\\-]+>|<[\\-]+',
  '(?:@[\\w_]+)',
  "(?:#+[\\w_]+[\\w'_\\-]*[\\w_]+)",
  '[\\w.+-]+@[\\w-]+\\.(?:[\\w-]\\.?)+[\\w-]',
  "(?:[^\\W\\d_](?:[^\\W\\d_]|['\\-_])+[^\\W\\d_])|(?:[+\\-]?\\d+[,/.:-]\\d+[+\\-]?)|(?:[\\w_]+)|(?:\\.(?:\\s*\\.){1,})|(?:\\S)",
];
const RE_TWEET = new RegExp(`(${[TW_URLS, TW_PHONE, TW_EMOTICONS, ...TW_REST].join('|')})`, 'gi');
const RE_HANG = /([^a-zA-Z0-9])\1{3,}/g;

function tokenize(text) {
  if (/[\u0080-￿]|&/.test(text)) throw new Error('tokenize: expected normalized ASCII text');
  const safe = text.replace(RE_HANG, '$1$1$1');
  return Array.from(safe.matchAll(RE_TWEET), (m) => m[0]);
}

// ---------------------------------------------------------------------------
// nltk averaged perceptron tagger (eng)

let TAGGER = null;

function taggerNormalize(word) {
  if (word.includes('-') && word[0] !== '-') return '!HYPHEN';
  if (/^\d+$/.test(word) && word.length === 4) return '!YEAR';
  if (word && /^\d/.test(word)) return '!DIGITS';
  return word.toLowerCase();
}

function posTag(tokens) {
  load();
  const { weights, tagdict, classes } = TAGGER;
  const START = ['-START-', '-START2-'];
  const END = ['-END-', '-END2-'];
  let [prev, prev2] = START;
  const context = [...START, ...tokens.map(taggerNormalize), ...END];
  const out = [];
  for (let i0 = 0; i0 < tokens.length; i0++) {
    const word = tokens[i0];
    let tag = tagdict.get(word);
    if (!tag) {
      const i = i0 + 2;
      const feats = [
        'bias',
        'i suffix ' + word.slice(-3),
        'i pref1 ' + (word ? word[0] : ''),
        'i-1 tag ' + prev,
        'i-2 tag ' + prev2,
        'i tag+i-2 tag ' + prev + ' ' + prev2,
        'i word ' + context[i],
        'i-1 tag+i word ' + prev + ' ' + context[i],
        'i-1 word ' + context[i - 1],
        'i-1 suffix ' + context[i - 1].slice(-3),
        'i-2 word ' + context[i - 2],
        'i+1 word ' + context[i + 1],
        'i+1 suffix ' + context[i + 1].slice(-3),
        'i+2 word ' + context[i + 2],
      ];
      const scores = new Map();
      for (const f of feats) {
        const w = weights.get(f);
        if (!w) continue;
        for (let k = 0; k < w.labels.length; k++) {
          const l = w.labels[k];
          scores.set(l, (scores.get(l) || 0) + w.values[k]);
        }
      }
      let best = null;
      let bestScore = 0;
      for (const c of classes) {
        const s = scores.get(c) || 0;
        if (best === null || s > bestScore || (s === bestScore && c > best)) {
          best = c;
          bestScore = s;
        }
      }
      tag = best;
    }
    out.push([word, tag]);
    prev2 = prev;
    prev = tag;
  }
  return out;
}

// ---------------------------------------------------------------------------
// wordsegment

let WS = null;
const WS_TOTAL = 1024908267229.0;
const WS_LIMIT = 24;

function wsScore(word, previous) {
  const { unigrams, bigrams } = WS;
  if (previous === undefined) {
    const u = unigrams.get(word);
    if (u !== undefined) return u / WS_TOTAL;
    return 10.0 / (WS_TOTAL * Number('1e' + word.length));
  }
  const b = bigrams.get(previous + ' ' + word);
  if (b !== undefined && unigrams.has(previous)) return b / WS_TOTAL / wsScore(previous);
  return wsScore(word);
}

function cmpCandidate(a, b) {
  // Python tuple comparison of (score, words)
  if (a[0] !== b[0]) return a[0] > b[0] ? 1 : -1;
  const x = a[1];
  const y = b[1];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  }
  return x.length - y.length;
}

function segment(text) {
  load();
  const memo = new Map();
  const search = (t, previous = '<s>') => {
    if (t === '') return [0.0, []];
    let best = null;
    for (let pos = 1; pos <= Math.min(t.length, WS_LIMIT); pos++) {
      const prefix = t.slice(0, pos);
      const suffix = t.slice(pos);
      const prefixScore = Math.log10(wsScore(prefix, previous));
      const key = suffix + '\u0000' + prefix;
      if (!memo.has(key)) memo.set(key, search(suffix, prefix));
      const [suffixScore, suffixWords] = memo.get(key);
      const cand = [prefixScore + suffixScore, [prefix, ...suffixWords]];
      if (best === null || cmpCandidate(cand, best) > 0) best = cand;
    }
    return best;
  };
  const clean = [...text.toLowerCase()].filter((c) => /[a-z0-9]/.test(c) && c.length === 1).join('');
  const out = [];
  let prefix = '';
  for (let offset = 0; offset < clean.length; offset += 250) {
    const chunk = clean.slice(offset, offset + 250);
    const words = search(prefix + chunk)[1].slice();
    prefix = words.slice(-5).join('');
    words.splice(Math.max(0, words.length - 5));
    out.push(...words);
  }
  out.push(...search(prefix)[1]);
  return out;
}

// ---------------------------------------------------------------------------
// g2p_en GRU seq2seq (numpy float32 in Python; float64 here)

let GRU = null;

function sigmoid(x) {
  return 1 / (1 + Math.exp(-x));
}

function grucell(x, h, wih, whh, bih, bhh) {
  const H = h.length;
  const I = x.length;
  const ih = new Float64Array(3 * H);
  const hh = new Float64Array(3 * H);
  for (let j = 0; j < 3 * H; j++) {
    let s = 0;
    const o = j * I;
    for (let k = 0; k < I; k++) s += x[k] * wih[o + k];
    ih[j] = s + bih[j];
    let t = 0;
    const p = j * H;
    for (let k = 0; k < H; k++) t += h[k] * whh[p + k];
    hh[j] = t + bhh[j];
  }
  const out = new Float64Array(H);
  for (let j = 0; j < H; j++) {
    const r = sigmoid(ih[j] + hh[j]);
    const z = sigmoid(ih[H + j] + hh[H + j]);
    const n = Math.tanh(ih[2 * H + j] + r * hh[2 * H + j]);
    out[j] = (1 - z) * n + z * h[j];
  }
  return out;
}

function predict(word) {
  load();
  const g = GRU;
  const E = g.enc_emb.shape[1];
  const H = g.enc_w_hh.shape[1];
  const row = (t, i) => t.data.subarray(i * t.shape[1], (i + 1) * t.shape[1]);
  const chars = [...word, '</s>'];
  let h = new Float64Array(H);
  for (const c of chars) {
    const idx = g.g2idx.has(c) ? g.g2idx.get(c) : g.g2idx.get('<unk>');
    h = grucell(row(g.enc_emb, idx), h, g.enc_w_ih.data, g.enc_w_hh.data, g.enc_b_ih.data, g.enc_b_hh.data);
  }
  void E;
  let dec = row(g.dec_emb, 2);
  const preds = [];
  const V = g.fc_w.shape[0];
  for (let step = 0; step < 20; step++) {
    h = grucell(dec, h, g.dec_w_ih.data, g.dec_w_hh.data, g.dec_b_ih.data, g.dec_b_hh.data);
    let best = 0;
    let bestV = -Infinity;
    for (let v = 0; v < V; v++) {
      let s = 0;
      const o = v * H;
      for (let k = 0; k < H; k++) s += h[k] * g.fc_w.data[o + k];
      s += g.fc_b.data[v];
      if (s > bestV) {
        bestV = s;
        best = v;
      }
    }
    if (best === 3) break;
    preds.push(best);
    dec = row(g.dec_emb, best);
  }
  return preds.map((i) => (i < g.phonemes.length ? g.phonemes[i] : '<unk>'));
}

// ---------------------------------------------------------------------------
// english.en_G2p

let CMU = null;
let NAMES = null;
let HOMO = null;
let SYMBOLS = null;

function pyIsTitle(s) {
  let cased = false;
  let prevCased = false;
  for (const ch of s) {
    const up = ch !== ch.toLowerCase() && ch === ch.toUpperCase();
    const low = ch !== ch.toUpperCase() && ch === ch.toLowerCase();
    if (up) {
      if (prevCased) return false;
      prevCased = true;
      cased = true;
    } else if (low) {
      if (!prevCased) return false;
      prevCased = true;
      cased = true;
    } else prevCased = false;
  }
  return cased;
}

const VOICELESS = new Set(['P', 'T', 'K', 'F', 'TH', 'HH']);
const SIBILANT = new Set(['S', 'Z', 'SH', 'ZH', 'CH', 'JH']);

function qryword(oWord, trace) {
  const word = oWord.toLowerCase();
  if (word.length > 1 && CMU.has(word)) return CMU.get(word);
  if (pyIsTitle(oWord) && NAMES.has(word)) return NAMES.get(word);
  if (word.length <= 3) {
    const phones = [];
    for (const w of word) {
      if (w === 'a') phones.push('EY1');
      else if (!/^\p{L}$/u.test(w)) phones.push(w);
      else phones.push(...CMU.get(w));
    }
    return phones;
  }
  if (/^([a-z]+)('s)$/.test(word)) {
    const phones = qryword(word.slice(0, -2), trace).slice();
    const last = phones[phones.length - 1];
    if (last === undefined) throw new Error('IndexError: list index out of range');
    if (VOICELESS.has(last)) phones.push('S');
    else if (SIBILANT.has(last)) phones.push('AH0', 'Z');
    else phones.push('Z');
    return phones;
  }
  const comps = segment(word.toLowerCase());
  if (comps.length === 1) {
    const p = predict(word);
    if (trace) (trace.oov || (trace.oov = [])).push([word, p]);
    return p;
  }
  const out = [];
  for (const comp of comps) out.push(...qryword(comp, trace));
  return out;
}

function g2pCall(text, trace) {
  const words = tokenize(text);
  const tokens = posTag(words);
  if (trace) trace.pos = tokens;
  const prons = [];
  for (const [oWord, pos] of tokens) {
    const word = oWord.toLowerCase();
    let pron;
    if (!/[a-z]/.test(word)) pron = [word];
    else if (word.length === 1) pron = oWord === 'A' ? ['EY1'] : CMU.get(word);
    else if (HOMO.has(word)) {
      const [pron1, pron2, pos1] = HOMO.get(word);
      if (pos.startsWith(pos1)) pron = pron1;
      else if (pos.length < pos1.length && pos === pos1.slice(0, pos.length)) pron = pron1;
      else pron = pron2;
    } else pron = qryword(oWord, trace);
    prons.push(...pron, ' ');
  }
  return prons.slice(0, -1);
}

const DROP = new Set([' ', '<pad>', '</s>', '<s>']);

function g2p(text, trace) {
  load();
  const phones = g2pCall(text, trace)
    .filter((ph) => !DROP.has(ph))
    .map((ph) => (ph === 'UW' ? 'UW1' : ph !== '<unk>' ? ph : 'UNK'));
  const out = [];
  for (const ph of phones) {
    if (SYMBOLS.has(ph)) out.push(ph);
    else if (ph === "'") out.push('-');
    else if (trace) (trace.dropped || (trace.dropped = [])).push(ph);
  }
  return out;
}

// cleaner.clean_text(text, "en") with v2 symbols
function cleanEn(text, trace) {
  load();
  const norm = textNormalize(text);
  let phones = g2p(norm, trace);
  if (phones.length < 4) phones = [',', ...phones];
  phones = phones.map((ph) => (SYMBOLS.has(ph) ? ph : 'UNK'));
  return { norm, phones };
}

// ---------------------------------------------------------------------------
// data loading

function readTsv(file, fn) {
  const txt = fs.readFileSync(path.join(DATA, file), 'utf8');
  let start = 0;
  while (start < txt.length) {
    let end = txt.indexOf('\n', start);
    if (end < 0) end = txt.length;
    const tab = txt.indexOf('\t', start);
    fn(txt.slice(start, tab), txt.slice(tab + 1, end));
    start = end + 1;
  }
}

let loaded = false;
function load() {
  if (loaded) return;
  loaded = true;
  CMU = new Map();
  readTsv('cmu.tsv', (w, p) => CMU.set(w, p.split(' ')));
  NAMES = new Map();
  readTsv('names.tsv', (w, p) => NAMES.set(w, p.split(' ')));
  HOMO = new Map(Object.entries(JSON.parse(fs.readFileSync(path.join(DATA, 'homographs.json'), 'utf8'))));

  const t = JSON.parse(fs.readFileSync(path.join(DATA, 'tagger.json'), 'utf8'));
  const weights = new Map();
  for (const [f, ws] of Object.entries(t.weights)) {
    const labels = Object.keys(ws);
    weights.set(f, { labels, values: Float64Array.from(labels, (l) => ws[l]) });
  }
  TAGGER = { weights, tagdict: new Map(Object.entries(t.tagdict)), classes: t.classes };

  const unigrams = new Map();
  readTsv('unigrams.tsv', (w, c) => unigrams.set(w, Number(c)));
  const bigrams = new Map();
  readTsv('bigrams.tsv', (w, c) => bigrams.set(w, Number(c)));
  WS = { unigrams, bigrams };

  const hdr = JSON.parse(fs.readFileSync(path.join(DATA, 'g2p_gru.json'), 'utf8'));
  const bin = fs.readFileSync(path.join(DATA, 'g2p_gru.bin'));
  GRU = { phonemes: hdr.phonemes, g2idx: new Map(hdr.graphemes.map((c, i) => [c, i])) };
  for (const tn of hdr.tensors) {
    const n = tn.shape.reduce((a, b) => a * b, 1);
    const ab = bin.buffer.slice(bin.byteOffset + tn.offset, bin.byteOffset + tn.offset + n * 4);
    GRU[tn.name] = { shape: tn.shape, data: new Float32Array(ab) };
  }

  const sym = JSON.parse(fs.readFileSync(path.join(DATA, 'symbols.json'), 'utf8'));
  SYMBOLS = new Set(sym.symbols2);
  PUNCT = sym.punctuation;
  const p = PUNCT.map((c) => c.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')).join('');
  RE_CONSEC_PUNCT = new RegExp(`([${p}])([${p}])+`, 'gu');
  RE_SPACE_PUNCT = new RegExp(`${PS}+([${p}])(?=${PS}|$|[${p}])`, 'gu');
  RE_SPACE_MARK_WORD = new RegExp(`(${PS})[${p}]+(?=[A-Za-z])`, 'gu');
}

module.exports = { textNormalize, cleanEn, g2p, tokenize, posTag, segment, predict, numberToWords: (n, o) => inflect.numberToWords(n, o), load };
