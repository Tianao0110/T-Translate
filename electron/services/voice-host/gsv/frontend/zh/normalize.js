'use strict';
// Chinese text normalization: GPT-SoVITS text.chinese2.text_normalize
// (zh_normalization + punctuation cleanup) with its unit, number and time
// misreadings corrected (docs/design/listen.md). Python regex semantics:
// \d = Python's Unicode decimal set, str.strip() = Python isspace set.

const { readJson } = require('../data-dir');

const DATA = readJson('zh', 'normalize.json');

const T2S = new Map(Object.entries(DATA.t2s));
const toClass = (ranges) =>
  ranges.map(([a, b]) => (a === b ? `\\u{${a.toString(16)}}` : `\\u{${a.toString(16)}}-\\u{${b.toString(16)}}`)).join('');
const D = toClass(DATA.pyDigitRanges); // body of Python's \d
const d = `[${D}]`;
const WS = toClass(DATA.pySpaceRanges);
const RE_STRIP = new RegExp(`^[${WS}]+|[${WS}]+$`, 'gu');
const RE_WS_RUN = new RegExp(`[${WS}]+`, 'u');

const rx = (src) => new RegExp(src, 'gu');
const RE_ANY_DIGIT = new RegExp(d, 'gu');
function asciiDigits(s) {
  return s.replace(RE_ANY_DIGIT, (c) => {
    const cp = c.codePointAt(0);
    const r = DATA.pyDigitRanges.find(([a, b]) => cp >= a && cp <= b);
    return String((cp - r[0]) % 10);
  });
}
const pyStrip = (s) => s.replace(RE_STRIP, '');
const replaceAll = (s, a, b) => s.split(a).join(b);
// Python re.sub with a callback receiving groups array (index 0 = whole match).
const sub = (re, fn, s) => s.replace(re, (...a) => fn(a));

// ---- num.py ---------------------------------------------------------------------
const DIGIT_CHARS = '零一二三四五六七八九';
function DIGITS(c) {
  if (c.length === 1 && c >= '0' && c <= '9') return DIGIT_CHARS[c.charCodeAt(0) - 48];
  const e = new Error(`KeyError: '${c}'`);
  e.name = 'KeyError';
  throw e;
}
const UNITS = { 1: '十', 2: '百', 3: '千', 4: '万', 8: '亿' };
const UNIT_KEYS_REV = [8, 4, 3, 2, 1];

const lstrip0 = (s) => s.replace(/^0+/, '');
const rstrip0 = (s) => s.replace(/0+$/, '');
const cps = (s) => Array.from(s);

function getValue(valueString, useZero = true) {
  const stripped = lstrip0(valueString);
  const len = cps(stripped).length;
  if (len === 0) return [];
  if (len === 1) {
    if (useZero && len < cps(valueString).length) return [DIGITS('0'), DIGITS(stripped)];
    return [DIGITS(stripped)];
  }
  const largest = UNIT_KEYS_REV.find((p) => p < len);
  const chars = cps(valueString);
  const first = chars.slice(0, chars.length - largest).join('');
  const second = chars.slice(chars.length - largest).join('');
  return [...getValue(first), UNITS[largest], ...getValue(second)];
}

function verbalizeCardinal(valueString) {
  if (!valueString) return '';
  valueString = lstrip0(valueString);
  if (valueString.length === 0) return DIGITS('0');
  let r = getValue(valueString);
  if (r.length >= 2 && r[0] === DIGITS('1') && r[1] === UNITS[1]) r = r.slice(1);
  return r.join('');
}

function verbalizeDigit(valueString, altOne = false) {
  let result = cps(valueString).map(DIGITS).join('');
  if (altOne) result = replaceAll(result, '一', '幺');
  return result;
}

function num2str(valueString) {
  const parts = valueString.split('.');
  let integer;
  let decimal;
  if (parts.length === 1) [integer, decimal] = [parts[0], ''];
  else if (parts.length === 2) [integer, decimal] = parts;
  else throw new Error(`ValueError: The value string: '$${valueString}' has more than one point in it.`);
  let result = verbalizeCardinal(integer);
  decimal = decimal.endsWith('0') ? rstrip0(decimal) + '0' : rstrip0(decimal);
  if (decimal) {
    result = result || '零';
    result += '点' + verbalizeDigit(decimal);
  }
  return result;
}

const COM_QUANTIFIERS =
  '(处|台|架|枚|趟|幅|平|方|堵|间|床|株|批|项|例|列|篇|栋|注|亩|封|艘|把|目|套|段|人|所|朵|匹|张|座|回|场|尾|条|个|首|阙|阵|网|炮|顶|丘|棵|只|支|袭|辆|挑|担|颗|壳|窠|曲|墙|群|腔|砣|座|客|贯|扎|捆|刀|令|打|手|罗|坡|山|岭|江|溪|钟|队|单|双|对|出|口|头|脚|板|跳|枝|件|贴|针|线|管|名|位|身|堂|课|本|页|家|户|层|丝|毫|厘|分|钱|两|斤|担|铢|石|钧|锱|忽|(千|毫|微)克|毫|厘|(公)分|分|寸|尺|丈|里|寻|常|铺|程|(千|分|厘|毫|微)米|米|撮|勺|合|升|斗|石|盘|碗|碟|叠|桶|笼|盆|盒|杯|钟|斛|锅|簋|篮|盘|桶|罐|瓶|壶|卮|盏|箩|箱|煲|啖|袋|钵|年|月|日|季|刻|时|周|天|秒|分|小时|旬|纪|岁|世|更|夜|春|夏|秋|冬|代|伏|辈|丸|泡|粒|颗|幢|堆|条|根|支|道|面|片|张|颗|块|元|(亿|千万|百万|万|千|百)|(亿|千万|百万|万|千|百|美|)元|(亿|千万|百万|万|千|百|十|)吨|(亿|千万|百万|万|千|百|)块|角|毛|分)';

const SUP = '⁻⁰¹²³⁴⁵⁶⁷⁸⁹ˣʸⁿ';
const NUM_GROUP = `((-?)((${d}+)(\\.${d}+)?)|(\\.(${d}+)))`;
const OPERAND = `((-?)((${d}+)(\\.${d}+)?[${SUP}]*)|(\\.${d}+[${SUP}]*)|([A-Za-z][${SUP}]*))`;
const MEASURE_UNITS = '(%|°C|℃|度|摄氏度|cm2|cm²|cm3|cm³|cm|db|ds|kg|km|m2|m²|m³|m3|ml|m|mm|s)';
const OPS = `${D}+\\-×÷=`;

const RE_FRAC = rx(`(-?)(${d}+)/(${d}+)`);
const RE_PERCENTAGE = rx(`(-?)(${d}+(\\.${d}+)?)%`);
const RE_INTEGER = rx(`(-)(${d}+)`);
const RE_DEFAULT_NUM = rx(`${d}{3}${d}*`);
const RE_ASMD = rx(`${OPERAND}([+\\-×÷=])${OPERAND}`);
const RE_ASMD_TEST = new RegExp(RE_ASMD.source, 'u');
const RE_POWER = rx(`[${SUP}]+`);
const RE_DECIMAL_NUM = rx(`(-?)((${d}+)(\\.${d}+))|(\\.(${d}+))`);
const RE_POSITIVE_QUANTIFIERS = rx(`(${d}+)([多余几+])?` + COM_QUANTIFIERS);
const RE_NUMBER = rx(`(-?)((${d}+)(\\.${d}+)?)|(\\.(${d}+))`);
const RE_RANGE = rx(`(?<![${OPS}])((-?)((${d}+)(\\.${d}+)?))[-~]((-?)((${d}+)(\\.${d}+)?))(?![${OPS}])`);
const RE_TO_RANGE = rx(`${NUM_GROUP}${MEASURE_UNITS}[~]${NUM_GROUP}${MEASURE_UNITS}`);
const RE_VERSION_NUM = rx(`((${d}+)(\\.${d}+)(\\.${d}+)?(\\.${d}+)+)`);

const ASMD_MAP = { '+': '加', '-': '减', '×': '乘', '÷': '除', '=': '等于' };
const POWER_MAP = { '⁻': '负', '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', 'ˣ': 'x', 'ʸ': 'y', 'ⁿ': 'n' };

const replaceFrac = (m) => `${m[1] ? '负' : ''}${num2str(m[3])}分之${num2str(m[2])}`;
const replacePercentage = (m) => `${m[1] ? '负' : ''}百分之${num2str(m[2])}`;
const replaceNegativeNum = (m) => `${m[1] ? '负' : ''}${num2str(m[2])}`;
const replaceDefaultNum = (m) => verbalizeDigit(m[0], true);
const replaceAsmd = (m) => m[1] + ASMD_MAP[m[8]] + m[9];
const replacePower = (m) => '的' + cps(m[0]).map((c) => POWER_MAP[c]).join('') + '次方';
function replacePositiveQuantifier(m) {
  let m2 = m[2];
  if (m2 === '+') m2 = '多';
  m2 = m2 || '';
  let number = num2str(m[1]);
  if (number === '二') number = '两';
  return `${number}${m2}${m[3]}`;
}
function replaceNumber(m) {
  if (m[5]) return num2str(m[5]);
  return `${m[1] ? '负' : ''}${num2str(m[2])}`;
}
const replaceRange = (m) => `${sub(RE_NUMBER, replaceNumber, m[1])}到${sub(RE_NUMBER, replaceNumber, m[6])}`;
const replaceToRange = (m) => replaceAll(m[0], '~', '至');
const replaceVersionNum = (m) => cps(m[1]).map((c) => (c === '.' ? '点' : num2str(c))).join('');

// ---- chronology.py ----------------------------------------------------------------
function timeNum2str(s) {
  let r = num2str(lstrip0(s));
  if (s.startsWith('0')) r = DIGITS('0') + r;
  return r;
}
const TIME = `([0-1]?[0-9]|2[0-3]):([0-5][0-9])(:([0-5][0-9]))?`;
const RE_TIME = rx(TIME);
const RE_TIME_RANGE = rx(`${TIME}(~|-)${TIME}`);

function replaceTime(m, isRange) {
  const [hour, minute, second] = [m[1], m[2], m[4]];
  let result = `${num2str(hour)}点`;
  if (lstrip0(minute)) result += parseInt(minute, 10) === 30 ? '半' : `${timeNum2str(minute)}分`;
  if (second && lstrip0(second)) result += `${timeNum2str(second)}秒`;
  if (isRange) {
    const [hour2, minute2, second2] = [m[6], m[7], m[9]];
    result += '至';
    result += `${num2str(hour2)}点`;
    if (lstrip0(minute2)) result += parseInt(minute2, 10) === 30 ? '半' : `${timeNum2str(minute2)}分`;
    if (second2 && lstrip0(second2)) result += `${timeNum2str(second2)}秒`;
  }
  return result;
}

const RE_DATE = rx(`(${d}{4}|${d}{2})年((0?[1-9]|1[0-2])月)?(((0?[1-9])|((1|2)[0-9])|30|31)([日号]))?`);
function replaceDate(m) {
  let r = '';
  if (m[1]) r += `${verbalizeDigit(m[1])}年`;
  if (m[3]) r += `${verbalizeCardinal(m[3])}月`;
  if (m[5]) r += `${verbalizeCardinal(m[5])}${m[9]}`;
  return r;
}
const RE_DATE2 = rx(`(${d}{4})([- /.])(0[1-9]|1[012])\\2(0[1-9]|[12][0-9]|3[01])`);
function replaceDate2(m) {
  let r = '';
  if (m[1]) r += `${verbalizeDigit(m[1])}年`;
  if (m[3]) r += `${verbalizeCardinal(m[3])}月`;
  if (m[4]) r += `${verbalizeCardinal(m[4])}日`;
  return r;
}

// ---- phonecode.py -----------------------------------------------------------------
const RE_MOBILE_PHONE = rx(`(?<!${d})((\\+?86 ?)?1([38]${d}|5[0-35-9]|7[678]|9[89])${d}{8})(?!${d})`);
const RE_TELEPHONE = rx(`(?<!${d})((0(10|2[1-3]|[3-9]${d}{2})-?)?[1-9]${d}{6,7})(?!${d})`);
const RE_NATIONAL_UNIFORM_NUMBER = rx(`(400)(-)?${d}{3}(-)?${d}{4}`);

function phone2str(s, mobile = true) {
  const parts = mobile ? pyStrip(s.replace(/^\++|\++$/g, '')).split(RE_WS_RUN).filter((p) => p !== '') : s.split('-');
  return parts.map((p) => verbalizeDigit(p, true)).join('，');
}
const replacePhone = (m) => phone2str(m[0], false);
const replaceMobile = (m) => phone2str(m[0]);

// ---- quantifier.py ----------------------------------------------------------------
const RE_TEMPERATURE = rx(`(-?)(${d}+(\\.${d}+)?)(°C|℃|°F|℉|摄氏度|华氏度|度)`);
const TEMP_UNIT = { '°C': '摄氏度', '℃': '摄氏度', '摄氏度': '摄氏度', '°F': '华氏度', '℉': '华氏度', '华氏度': '华氏度', '度': '度' };
const MEASURE_DICT = {
  'km/h': '千米每小时', cm2: '平方厘米', 'cm²': '平方厘米', cm3: '立方厘米', 'cm³': '立方厘米', cm: '厘米',
  db: '分贝', dB: '分贝', kg: '千克', km: '千米', m2: '平方米', 'm²': '平方米', 'm³': '立方米', m3: '立方米',
  ml: '毫升', mL: '毫升', mm: '毫米', ms: '毫秒', m: '米', s: '秒', h: '小时',
};
const UNIT_ALT = Object.keys(MEASURE_DICT).sort((a, b) => b.length - a.length).map((k) => k.replace('/', '\\/')).join('|');
// Units only right after a number (or "/"), never inside a word.
const RE_MEASURE = rx(`(?<=${d}|/)(${UNIT_ALT})(?![A-Za-z])`);
const replaceTemperature = (m) => `${m[1] ? '零下' : ''}${num2str(m[2])}${TEMP_UNIT[m[4]]}`;
const replaceMeasure = (s) => s.replace(RE_MEASURE, (u) => MEASURE_DICT[u]);

// ---- text_normlization.py ---------------------------------------------------------
const RE_SPLITOR = /([：、，；。？！,;?!][”’]?)/gu;
const RE_SPLIT_FILTER = /[——《》【】<>{}()（）#&@“”^_|\\]/gu;
const RE_POST_FILTER = /[-——《》【】<=>{}()（）#&@“”^_|\\]/gu;
const POST_REPLACE = [
  ['/', '每'], ['①', '一'], ['②', '二'], ['③', '三'], ['④', '四'], ['⑤', '五'], ['⑥', '六'], ['⑦', '七'],
  ['⑧', '八'], ['⑨', '九'], ['⑩', '十'], ['α', '阿尔法'], ['β', '贝塔'], ['γ', '伽玛'], ['Γ', '伽玛'],
  ['δ', '德尔塔'], ['Δ', '德尔塔'], ['ε', '艾普西龙'], ['ζ', '捷塔'], ['η', '依塔'], ['θ', '西塔'], ['Θ', '西塔'],
  ['ι', '艾欧塔'], ['κ', '喀帕'], ['λ', '拉姆达'], ['Λ', '拉姆达'], ['μ', '缪'], ['ν', '拗'], ['ξ', '克西'],
  ['Ξ', '克西'], ['ο', '欧米克伦'], ['π', '派'], ['Π', '派'], ['ρ', '肉'], ['ς', '西格玛'], ['Σ', '西格玛'],
  ['σ', '西格玛'], ['τ', '套'], ['υ', '宇普西龙'], ['φ', '服艾'], ['Φ', '服艾'], ['χ', '器'], ['ψ', '普赛'],
  ['Ψ', '普赛'], ['ω', '欧米伽'], ['Ω', '欧米伽'], ['+', '加'], ['-', '减'], ['×', '乘'], ['÷', '除'], ['=', '等'],
];

function split(text) {
  text = replaceAll(text, ' ', '');
  text = text.replace(RE_SPLIT_FILTER, '');
  text = text.replace(RE_SPLITOR, '$1\n');
  text = pyStrip(text);
  return text.split(/\n+/u).map(pyStrip);
}

function postReplace(s) {
  for (const [a, b] of POST_REPLACE) s = replaceAll(s, a, b);
  return s.replace(RE_POST_FILTER, '');
}

// Full-width letters, digits and math signs; sentence punctuation stays full-width for the splitter.
function f2h(s) {
  return s
    .replace(/[０-９Ａ-Ｚａ-ｚ％＋－＝．／]/gu, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/(?<=[0-9])：(?=[0-9])/gu, ':');
}

function normalizeSentence(s) {
  s = cps(s).map((c) => T2S.get(c) ?? c).join('');
  s = f2h(asciiDigits(s));
  s = sub(RE_DATE, replaceDate, s);
  s = sub(RE_DATE2, replaceDate2, s);
  s = sub(RE_TIME_RANGE, (m) => replaceTime(m, true), s);
  s = sub(RE_TIME, (m) => replaceTime(m, false), s);
  s = sub(RE_TO_RANGE, replaceToRange, s);
  s = sub(RE_TEMPERATURE, replaceTemperature, s);
  s = replaceMeasure(s);
  while (RE_ASMD_TEST.test(s)) s = sub(RE_ASMD, replaceAsmd, s);
  s = sub(RE_POWER, replacePower, s);
  s = sub(RE_FRAC, replaceFrac, s);
  s = sub(RE_PERCENTAGE, replacePercentage, s);
  s = sub(RE_MOBILE_PHONE, replaceMobile, s);
  s = sub(RE_TELEPHONE, replacePhone, s);
  s = sub(RE_NATIONAL_UNIFORM_NUMBER, replacePhone, s);
  s = sub(RE_RANGE, replaceRange, s);
  s = sub(RE_INTEGER, replaceNegativeNum, s);
  s = sub(RE_VERSION_NUM, replaceVersionNum, s);
  s = sub(RE_DECIMAL_NUM, replaceNumber, s);
  s = sub(RE_POSITIVE_QUANTIFIERS, replacePositiveQuantifier, s);
  s = sub(RE_DEFAULT_NUM, replaceDefaultNum, s);
  s = sub(RE_NUMBER, replaceNumber, s);
  return postReplace(s);
}

// ---- chinese2.py ------------------------------------------------------------------
const RE_REP_MAP = /：|；|，|。|！|？|\n|·|、|\.\.\.|\$|\/|—|~|～/gu;
const REP_MAP = { '：': ',', '；': ',', '，': ',', '。': '.', '！': '!', '？': '?', '\n': '.', '·': ',', '、': ',', '...': '…', '$': '.', '/': ',', '—': '-', '~': '…', '～': '…' };
const RE_NON_ZH = /[^一-龥!?…,.-]+/gu;
const RE_CONSECUTIVE_PUNCT = /([!?…,.-])[!?…,.-]+/gu;

function replacePunctuation(text) {
  text = replaceAll(replaceAll(text, '嗯', '恩'), '呣', '母');
  return text.replace(RE_REP_MAP, (c) => REP_MAP[c]).replace(RE_NON_ZH, '');
}

// Thousands separators go before the splitter, which would cut "1,000" at the comma.
const RE_THOUSANDS = new RegExp(`(?<![${D},.])[${D}]{1,3}(?:[,，][${D}]{3})+(?:\\.[${D}]+)?(?![${D}]|[,，][${D}])`, 'gu');
const readThousands = (s) => s.replace(RE_THOUSANDS, (m) => num2str(asciiDigits(m.replace(/[,，]/g, ''))));

const IDEOGRAPHIC_SPACE = String.fromCharCode(0x3000);

function textNormalize(text) {
  text = readThousands(text.split(IDEOGRAPHIC_SPACE).join(' '));
  let dest = '';
  for (const sentence of split(text)) dest += replacePunctuation(normalizeSentence(sentence));
  return dest.replace(RE_CONSECUTIVE_PUNCT, '$1');
}

// Before language splitting: "20mm" / "25°C" touching Chinese text get a Chinese unit,
// so the number and unit stay in the Chinese segment.
const HAN = '[\\p{Script=Han}，。、；：！？（）]';
const RE_UNIT_IN_ZH = new RegExp(
  `(?<=${HAN})([0-9]+(?:\\.[0-9]+)?) ?(°C|℃|°F|℉|${UNIT_ALT})(?![A-Za-z])|([0-9]+(?:\\.[0-9]+)?) ?(°C|℃|°F|℉|${UNIT_ALT})(?=${HAN})`,
  'gu',
);
function unitsToZh(text) {
  return text.replace(RE_UNIT_IN_ZH, (m, n1, u1, n2, u2) => {
    const u = u1 || u2;
    return (n1 || n2) + (TEMP_UNIT[u] || MEASURE_DICT[u]);
  });
}

module.exports = { textNormalize, unitsToZh, num2str, verbalizeCardinal, verbalizeDigit };
