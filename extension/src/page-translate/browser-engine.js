// The browser's own on-device translator (Chrome's Translator API), for when
// T-Translate is not running. The first use on a site needs a click there:
// translate() throws 'needs-click', prepare() is called from that click.
// Throws 'no-engine' where the browser has none for this pair.

const codeError = (code) => Object.assign(new Error(code), { code });
const base = (lang) => String(lang).toLowerCase().split('-')[0];
const MIN_DETECT_CHARS = 20;
const MIN_DETECT_SHARE = 70;

// sample(): some of the page's text; pageLang(): the language the page says it is in.
export function createBrowserEngine({
  api = globalThis.Translator,
  detect = (text) => globalThis.chrome.i18n.detectLanguage(text),
  sample = () => document.body.innerText.slice(0, 5000),
  pageLang = () => document.documentElement.lang,
} = {}) {
  const made = new Map(); // source → promise of its translator
  let target = '';
  let main = null; // the page's language: also taken for text too short to tell

  async function languageOf(text) {
    if (text.length < MIN_DETECT_CHARS) return null;
    const r = await detect(text).catch(() => null);
    const top = r?.languages?.[0];
    if (!r?.isReliable || !top || top.percentage < MIN_DETECT_SHARE) return null;
    return top.language === 'iw' ? 'he' : top.language;
  }

  const foreign = (lang) => (lang && base(lang) !== base(target) ? lang : null);
  const pairOf = (source) => ({ sourceLanguage: source, targetLanguage: target === 'zh-TW' ? 'zh-Hant' : target });

  // The translator for source if it can start by itself, else null.
  async function ready(source) {
    if (made.has(source)) return made.get(source);
    const state = await api.availability(pairOf(source)).catch(() => 'unavailable');
    if (state === 'unavailable' && source === main) throw codeError('no-engine');
    if (state !== 'available') return null;
    if (!made.has(source)) made.set(source, api.create(pairOf(source)));
    return made.get(source);
  }

  // Line by line: the engine runs lines together.
  async function translateLines(translator, text) {
    const out = [];
    for (const line of text.split('\n')) out.push(line.trim() ? await translator.translate(line) : line);
    return out.join('\n');
  }

  return {
    setTarget(lang) {
      if (lang === target) return;
      target = lang;
      made.clear();
      main = null;
    },

    // Text already in the target language, or in a second language of the
    // page the browser has no pack for, comes back as it is.
    async translate(texts) {
      if (!api) throw codeError('no-engine');
      const langs = await Promise.all(texts.map(languageOf));
      main ??= foreign(await languageOf(sample())) ?? langs.find(foreign) ?? foreign(pageLang()) ?? null;
      const out = [];
      for (let i = 0; i < texts.length; i++) {
        const source = foreign(langs[i] ?? main);
        const translator = source ? await ready(source) : null;
        if (source && !translator && source === main) throw codeError('needs-click');
        out.push(translator ? await translateLines(translator, texts[i]).catch(() => null) : texts[i]);
      }
      return out;
    },

    // Inside a click: fetches the language pack if needed.
    async prepare(onProgress = () => {}) {
      const monitor = (m) => m.addEventListener('downloadprogress', (e) => onProgress(e.loaded));
      const translator = await api.create({ ...pairOf(main), monitor });
      made.set(main, Promise.resolve(translator));
    },
  };
}
