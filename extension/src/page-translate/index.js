// Bilingual page translation, injected by the worker when the user picks it
// from the context menu (sw/page-translate.js), one per frame:
// __tcPageTranslate.set(on, targetLang). Texts go to T-Translate through the
// worker; when it is not running, to the browser's own translator.

import { MSG, request } from '../shared/messages.js';
import { t } from '../shared/page.js';
import { createPageTranslator } from './page-translator.js';
import { createBrowserEngine } from './browser-engine.js';
import { createPageBar } from './page-bar.js';

const PASSING_MS = 4000;

function createController() {
  const isTop = window === window.top;
  const bar = isTop ? createPageBar({ dismissTitle: t('noticeDismiss') }) : { show() {}, hide() {} };
  const browser = createBrowserEngine();
  let byBrowser = false;
  let shown = null; // the message on the bar, so it is not shown again on every step

  async function translate(texts) {
    if (!byBrowser) {
      const r = await request(MSG.PAGE_TRANSLATE, { texts });
      if (r.ok) return r.result;
      if (r.error.code !== 'app-offline') throw Object.assign(new Error(r.error.message), { code: r.error.code });
      byBrowser = true;
    }
    return browser.translate(texts);
  }

  function say(key, text, opts) {
    if (shown === key) return;
    shown = key;
    bar.show(text, opts);
  }

  function retry() {
    byBrowser = false;
    shown = null;
    translator.resume();
  }

  async function useBrowser() {
    try {
      await browser.prepare((loaded) => bar.show(t('pageDownloading', [String(Math.round(loaded * 100))])));
    } catch (e) {
      console.warn(`[T-Caption] browser translator: ${e.message}`);
      say('no-engine', t('pageNoEngine'), { button: t('pageRetry'), onClick: retry });
      return;
    }
    if (!translator.on) return;
    shown = null;
    translator.resume();
  }

  function onStatus({ working, paused, translated, failed }) {
    if (paused === 'needs-click') say(paused, t('pageOffline'), { button: t('pageUseBrowser'), onClick: useBrowser });
    else if (paused === 'no-engine') say(paused, t('pageNoEngine'), { button: t('pageRetry'), onClick: retry });
    else if (paused) say('failed', t('pageFailed'), { button: t('pageRetry'), onClick: retry });
    else if (failed && !working) say(`failed-${failed}`, t('pagePartFailed', [String(failed)]), { button: t('pageRetry'), onClick: retry });
    else if (translated && byBrowser) say('browser', t('pageByBrowser'), { forMs: PASSING_MS });
    else if (translated && shown === 'working') {
      shown = null;
      bar.hide();
    } else if (!translated && working) say('working', t('pageWorking'));
    else if (shown === 'working') say('nothing', t('pageNothing'), { forMs: PASSING_MS });
  }

  const translator = createPageTranslator({ translate, onStatus });

  return {
    get on() {
      return translator.on;
    },
    get alive() {
      return !!globalThis.chrome?.runtime?.id;
    },
    set(on, targetLang) {
      shown = null;
      bar.hide();
      if (!on) return translator.stop();
      byBrowser = false;
      browser.setTarget(targetLang);
      if (translator.start(targetLang)) say('working', t('pageWorking'));
      else say('nothing', t('pageNothing'), { forMs: PASSING_MS });
    },
  };
}

if (!globalThis.__tcPageTranslate?.alive) {
  globalThis.__tcPageTranslate?.set(false);
  globalThis.__tcPageTranslate = createController();
}
