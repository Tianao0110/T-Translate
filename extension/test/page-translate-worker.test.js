// The worker's side of page translation over a stand-in chrome: the menu
// entry, turning a tab on and off, who may ask, long text, and telling "the
// app is not there" from "the app said no".

import { describe, it, expect, vi } from 'vitest';
import { createPageTranslate, MENU_ID } from '../src/sw/page-translate.js';
import { MSG } from '../src/shared/messages.js';

const event = () => {
  const fns = [];
  return { addListener: (fn) => fns.push(fn), fire: (...a) => fns.map((fn) => fn(...a)) };
};

function setup({ toOffscreen = async (_t, { items }) => items.map((it) => ({ id: it.id, text: `[${it.text}]` })) } = {}) {
  const session = {};
  let onInPage = false;
  const chrome = {
    runtime: { id: 'ext', onInstalled: event(), onStartup: event() },
    i18n: { getMessage: (k) => k },
    contextMenus: { removeAll: (fn) => fn(), create: vi.fn(), onClicked: event() },
    tabs: { onRemoved: event() },
    storage: { session: { get: async (k) => ({ [k]: session[k] }), set: async (v) => void Object.assign(session, v) } },
    scripting: {
      executeScript: vi.fn(async ({ args, files }) => {
        if (args) onInPage = args[0];
        return [{ frameId: 0, result: files || args ? undefined : onInPage }];
      }),
    },
  };
  const send = vi.fn(toOffscreen);
  const prefs = { load: async () => {}, get: () => ({ targetLang: 'zh' }) };
  const page = createPageTranslate({ toOffscreen: send, prefs, chrome });
  const ask = (texts, tabId = 7) => page.handlers[MSG.PAGE_TRANSLATE]({ texts }, { id: 'ext', tab: { id: tabId } });
  return { chrome, send, page, ask, session };
}

describe('page translation in the worker', () => {
  it('adds one menu entry on web pages', () => {
    const { chrome } = setup();
    chrome.runtime.onInstalled.fire();
    expect(chrome.contextMenus.create).toHaveBeenCalledTimes(1);
    expect(chrome.contextMenus.create.mock.calls[0][0]).toMatchObject({ id: MENU_ID, documentUrlPatterns: ['http://*/*', 'https://*/*'] });
  });

  it('a click injects and turns it on in every frame, the next click turns it off', async () => {
    const { chrome, page } = setup();
    expect(await page.toggle(7)).toBe(true);
    const calls = chrome.scripting.executeScript.mock.calls.map(([c]) => c);
    expect(calls.find((c) => c.files)).toMatchObject({ target: { tabId: 7, allFrames: true }, files: ['page-translate.js'] });
    expect(calls.at(-1)).toMatchObject({ target: { tabId: 7, allFrames: true }, args: [true, 'zh'] });
    expect(await page.toggle(7)).toBe(false);
    expect(chrome.scripting.executeScript.mock.calls.at(-1)[0].args[0]).toBe(false);
  });

  it('only a tab it is on in may ask', async () => {
    const { ask, page, send, chrome } = setup();
    await expect(ask(['Hello'])).rejects.toMatchObject({ code: 'forbidden' });
    await page.toggle(7);
    expect(await ask(['Hello', 'World'])).toEqual(['[Hello]', '[World]']);
    expect(send).toHaveBeenCalledWith(MSG.COMPANION_TRANSLATE, { items: [{ id: '0.0', text: 'Hello' }, { id: '1.0', text: 'World' }], source: 'auto', target: 'zh' });
    await expect(ask(['Hello'], 8)).rejects.toMatchObject({ code: 'forbidden' });
    await Promise.all(chrome.tabs.onRemoved.fire(7));
    await expect(ask(['Hello'])).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('refuses anything that is not a short list of texts', async () => {
    const { ask, page } = setup();
    await page.toggle(7);
    for (const bad of [undefined, [], 'x', [1], Array(9).fill('x'), ['x'.repeat(20001)]]) await expect(ask(bad)).rejects.toMatchObject({ code: 'bad-request' });
  });

  it('long text goes in parts and comes back as one, lines kept', async () => {
    const { ask, page, send } = setup({ toOffscreen: async (_t, { items }) => items.map((it) => ({ id: it.id, text: it.text.trim().toUpperCase() })) });
    await page.toggle(7);
    const text = `${'a'.repeat(1500)}\n${'b'.repeat(1500)}`;
    expect(await ask([text])).toEqual([text.toUpperCase()]);
    expect(send.mock.calls[0][1].items.every((it) => it.text.length <= 2000)).toBe(true);
  });

  it('one failed text is null; the app missing and the app refusing are told apart', async () => {
    let fail = null;
    const { ask, page } = setup({
      toOffscreen: async (_t, { items }) => {
        if (fail) throw Object.assign(new Error('x'), { code: fail });
        return items.map((it, i) => (i ? { id: it.id, error: 'translate-failed' } : { id: it.id, text: 'ok' }));
      },
    });
    await page.toggle(7);
    expect(await ask(['a', 'b'])).toEqual(['ok', null]);
    for (const code of ['unpaired', 'unreachable', 'error']) {
      fail = code;
      await expect(ask(['a'])).rejects.toMatchObject({ code: 'app-offline' });
    }
    fail = 'no-translator';
    await expect(ask(['a'])).rejects.toMatchObject({ code: 'no-translator' });
  });
});
