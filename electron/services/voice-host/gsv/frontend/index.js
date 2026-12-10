// The GPT-SoVITS v2 text frontend: text -> language segments -> phone ids,
// plus the per-character BERT ids for Chinese segments. Mirrors
// TextPreprocessor.get_phones_and_bert minus the BERT run, which synth.js does.
// Tables load from the base pack once createFrontend has set the data dir.

const { setDataDir, readJson } = require('./data-dir');

// Sentence used to load every lazy table and the g2pW session up front.
const WARMUP_TEXT = '预热一下，好的 OK。';

function createFrontend({ dataDir, ort, g2pwModel }) {
  setDataDir(dataDir);
  const { textNormalize, unitsToZh } = require('./zh/normalize');
  const { g2p: zhG2p } = require('./zh/g2p');
  const g2pw = require('./zh/g2pw');
  const en = require('./en-g2p');
  const { splitSegments } = require('./lang-split');
  g2pw.configure({ ort, modelPath: g2pwModel });

  const misc = readJson('zh', 'misc.json');
  const SYMBOL_SET = new Set(misc.symbols2);
  const SYMBOL_ID = new Map(misc.symbols2.map((s, i) => [s, i]));
  const SPECIAL = [['￥', 'zh', 'SP2'], ['^', 'zh', 'SP3']];

  const vocab = new Map(Object.entries(readJson('zh', 'bert_vocab.json').vocab));
  const UNK = vocab.get('[UNK]');

  async function cleanText(text, language) {
    if (language !== 'zh' && language !== 'en') {
      language = 'en';
      text = ' ';
    }
    for (const [s, l, target] of SPECIAL) {
      if (text.includes(s) && language === l) {
        const norm = textNormalize(text.split(s).join(','));
        const r = await zhG2p(norm);
        const phones = r.phones.map((p) => {
          if (!SYMBOL_SET.has(p)) throw new Error(`unknown phone ${p}`);
          return p === ',' ? target : p;
        });
        return { phones, word2ph: r.word2ph, norm };
      }
    }
    if (language === 'en') return en.cleanEn(text);
    const norm = textNormalize(text);
    const r = await zhG2p(norm);
    if (r.phones.length !== r.word2ph.reduce((a, b) => a + b, 0)) throw new Error('phones vs word2ph mismatch');
    if (Array.from(norm).length !== r.word2ph.length) throw new Error('norm vs word2ph mismatch');
    return { phones: r.phones.map((p) => (SYMBOL_SET.has(p) ? p : 'UNK')), word2ph: r.word2ph, norm };
  }

  // mode: 'zh' (Chinese with English runs) or 'en'.
  async function phonesForText(text, mode, final = false) {
    text = text.replace(/ {2,}/g, ' ');
    if (mode !== 'en') text = unitsToZh(text);
    const parts = [];
    for (const s of splitSegments(text, mode)) parts.push({ lang: s.lang, text: s.text, ...(await cleanText(s.text, s.lang)) });
    const phones = parts.flatMap((p) => p.phones);
    if (!final && phones.length < 6) return phonesForText(`.${text}`, mode, true);
    return { phones, ids: phones.map((p) => SYMBOL_ID.get(p)), norm: parts.map((p) => p.norm).join(''), parts };
  }

  // [CLS] + one id per character of the normalized text + [SEP].
  function bertIds(norm) {
    const ids = [vocab.get('[CLS]')];
    for (const c of Array.from(norm)) {
      const k = c.toLowerCase().normalize('NFD').replace(/\p{Mn}/gu, '');
      ids.push(vocab.has(k) ? vocab.get(k) : UNK);
    }
    ids.push(vocab.get('[SEP]'));
    return ids;
  }

  return {
    phonesForText,
    bertIds,
    warmUp: () => phonesForText(WARMUP_TEXT, 'zh'),
    release: () => g2pw.release(),
  };
}

module.exports = { createFrontend };
