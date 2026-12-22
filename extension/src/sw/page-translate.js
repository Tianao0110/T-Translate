// Service worker: the context menu entry that translates a page in place
// (page-translate/), and that page's requests to T-Translate. The click
// itself lets the scripts into the tab (activeTab), so no site has to be
// allowed first; only tabs the user turned it on in may ask for translations.

import { MSG, MessageError } from '../shared/messages.js';
import { MAX_TRANSLATE_CHARS } from '../shared/protocol.js';
import { pieces } from '../page-translate/segments.js';

export const MENU_ID = 'translate-page';
const TABS_KEY = 'pageTranslateTabs';
const MAX_TEXTS = 8;
const MAX_TEXT_CHARS = 20000;
// The app was reached and said no; any other failure means it is not there.
const ANSWERED = ['translate-failed', 'no-translator', 'bad-request'];

const stateInPage = () => globalThis.__tcPageTranslate?.alive === true && globalThis.__tcPageTranslate.on;
const setInPage = (on, lang) => globalThis.__tcPageTranslate?.set(on, lang);

export function createPageTranslate({ toOffscreen, prefs, chrome = globalThis.chrome, logger = console }) {
  // The worker may be stopped between two requests, so the tabs are kept in session storage.
  const tabs = async () => (await chrome.storage.session.get(TABS_KEY))[TABS_KEY] || [];
  let chain = Promise.resolve();
  const setTab = (tabId, on) =>
    (chain = chain
      .then(async () => {
        const rest = (await tabs()).filter((id) => id !== tabId);
        await chrome.storage.session.set({ [TABS_KEY]: on ? [...rest, tabId] : rest });
      })
      .catch((e) => logger.warn?.(`[T-Caption] page translation tabs: ${e.message}`)));

  async function toggle(tabId) {
    const run = (allFrames, what) => chrome.scripting.executeScript({ target: { tabId, allFrames }, ...what });
    const [top] = await run(false, { func: stateInPage });
    const on = top?.result !== true;
    await prefs.load();
    await setTab(tabId, on);
    if (on) await run(true, { files: ['page-translate.js'] });
    await run(true, { func: setInPage, args: [on, prefs.get().targetLang] });
    return on;
  }

  // One string per text, null for one that failed.
  async function translate({ texts } = {}, sender) {
    if (!(await tabs()).includes(sender.tab.id)) throw new MessageError('forbidden');
    const valid = Array.isArray(texts) && texts.length > 0 && texts.length <= MAX_TEXTS && texts.every((x) => typeof x === 'string' && x.length <= MAX_TEXT_CHARS);
    if (!valid) throw new MessageError('bad-request', 'texts');
    await prefs.load();
    const parts = texts.map((text) => pieces(text, MAX_TRANSLATE_CHARS));
    const items = parts.flatMap((list, i) => list.map((text, j) => ({ id: `${i}.${j}`, text })));
    let out;
    try {
      out = await toOffscreen(MSG.COMPANION_TRANSLATE, { items, source: 'auto', target: prefs.get().targetLang });
    } catch (e) {
      throw ANSWERED.includes(e.code) ? e : new MessageError('app-offline', e.message);
    }
    const byId = new Map(out.map((it) => [it.id, it.text]));
    return parts.map((list, i) => {
      const done = list.map((_, j) => byId.get(`${i}.${j}`));
      if (!done.every((x) => typeof x === 'string')) return null;
      return done.map((x, j) => x.trimEnd() + /\s*$/.exec(list[j])[0]).join('').trimEnd();
    });
  }

  function addMenu() {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: MENU_ID,
        title: chrome.i18n.getMessage('menuTranslatePage'),
        contexts: ['page', 'selection', 'link', 'image'],
        documentUrlPatterns: ['http://*/*', 'https://*/*'],
      });
    });
  }

  chrome.runtime.onInstalled.addListener(addMenu);
  chrome.runtime.onStartup.addListener(addMenu);
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== MENU_ID || !Number.isSafeInteger(tab?.id)) return;
    toggle(tab.id).catch((e) => logger.warn?.(`[T-Caption] translate tab ${tab.id}: ${e.message}`));
  });
  chrome.tabs.onRemoved.addListener((tabId) => setTab(tabId, false));

  return {
    toggle,
    handlers: { [MSG.PAGE_TRANSLATE]: translate },
    fromTab: (_msg, sender) => sender?.id === chrome.runtime.id && Number.isSafeInteger(sender.tab?.id),
  };
}
