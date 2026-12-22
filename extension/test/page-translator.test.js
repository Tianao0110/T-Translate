// The page translation in jsdom, with a stand-in IntersectionObserver and
// made-up positions: what is translated and when, how it follows a page that
// changes, pausing and going on, and leaving the page as it was.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createPageTranslator } from '../src/page-translate/page-translator.js';
import { TAG } from '../src/page-translate/segments.js';

let observers;
class FakeIntersectionObserver {
  constructor(fn) {
    this.fn = fn;
    this.targets = new Set();
    observers.push(this);
  }
  observe(el) {
    this.targets.add(el);
    this.fresh ??= [];
    if (this.fresh.push(el) > 1) return;
    queueMicrotask(() => {
      const seen = this.fresh.splice(0).filter((x) => this.targets.has(x));
      if (seen.length) this.fn(seen.map((target) => ({ target, isIntersecting: true })));
    });
  }
  unobserve(el) {
    this.targets.delete(el);
  }
  disconnect() {
    this.targets.clear();
  }
}

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const shown = () => [...document.querySelectorAll(TAG)].map((el) => el.textContent);
const zh = (texts) => Promise.resolve(texts.map((x) => `[${x}]`));

let translator;
function start(html, { translate = vi.fn(zh), top = () => 10, onStatus } = {}) {
  document.body.innerHTML = html;
  translator = createPageTranslator({ translate, onStatus, rectOf: (run) => ({ top: top(run), bottom: top(run) + 20, width: 100, height: 20 }) });
  return { translate, found: translator.start('zh') };
}

beforeEach(() => {
  vi.useFakeTimers();
  observers = [];
  window.IntersectionObserver = FakeIntersectionObserver;
});
afterEach(() => {
  translator?.stop();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('page translator', () => {
  it('puts each translation under its paragraph and takes all of them off again', async () => {
    const html = '<div><p>First paragraph here</p><p>Second <b>one here</b></p></div>';
    const { translate, found } = start(html);
    await tick();
    expect(found).toBe(2);
    expect(translate).toHaveBeenCalledWith(['First paragraph here', 'Second one here']);
    expect(shown()).toEqual(['[First paragraph here]', '[Second one here]']);
    const el = document.querySelector(TAG);
    expect(el.parentNode.localName).toBe('p');
    expect([el.lang, el.getAttribute('translate'), el.style.display]).toEqual(['zh', 'no', 'block']);
    translator.stop();
    expect(document.body.innerHTML).toBe(html);
  });

  it('turned on again, it reuses what it has', async () => {
    const { translate } = start('<p>First paragraph here</p>');
    await tick();
    translator.stop();
    translator.start('zh');
    await tick();
    expect(shown()).toEqual(['[First paragraph here]']);
    expect(translate).toHaveBeenCalledTimes(1);
  });

  it('only what is on or near the screen, the rest once scrolled to', async () => {
    let offset = 0;
    const { translate } = start('<p>First paragraph here</p><p>Far away paragraph</p>', { top: (run) => (run.text.startsWith('Far') ? 5000 : 10) - offset });
    await tick();
    expect(shown()).toEqual(['[First paragraph here]']);
    offset = 4900;
    document.dispatchEvent(new Event('scroll'));
    await tick(200);
    expect(translate).toHaveBeenLastCalledWith(['Far away paragraph']);
    expect(shown()).toHaveLength(2);
  });

  it('text that comes back unchanged is not shown twice', async () => {
    start('<p>已经是中文的一段</p>', { translate: async (texts) => texts });
    await tick();
    expect(shown()).toEqual([]);
  });

  it('a line before a <br> gets its translation in the line, without an empty one', async () => {
    start('<div><span>First line here<br>Second line here</span></div>');
    await tick();
    expect(document.querySelector('span').innerHTML.replace(/ style="[^"]*"| lang="zh"| dir="auto"| translate="no"/g, '')).toBe(
      `First line here<${TAG}><br>[First line here]</${TAG}><br>Second line here<${TAG}>[Second line here]</${TAG}>`
    );
  });

  it('looks like most of the line it belongs to', async () => {
    start('<div style="color: rgb(9, 9, 9)"><span style="color: rgb(100, 100, 100)">Most of this line is grey</span> <a style="color: rgb(0, 0, 255)">link</a></div>');
    await tick();
    const el = document.querySelector(TAG);
    expect(el.parentNode.localName).toBe('div');
    expect(el.style.color).toBe('rgb(100, 100, 100)');
  });

  it('lifts a line clamp that would hide the translation, and puts it back', async () => {
    const html = '<style>.fold { max-height: 60px; overflow-y: hidden }</style><div class="fold" style="overflow-x: auto"><p class="fold">First paragraph here</p></div>';
    start(html);
    await tick();
    for (const el of document.querySelectorAll('.fold')) expect(el.style.maxHeight).toBe('none');
    translator.stop();
    expect(document.body.innerHTML).toBe(html);
  });
});

describe('a page that changes', () => {
  it('translates what is loaded later, without asking again for the rest', async () => {
    const { translate } = start('<main><p>First paragraph here</p></main>');
    await tick();
    const p = document.createElement('p');
    p.textContent = 'Loaded a bit later';
    document.querySelector('main').append(p);
    await tick(400);
    expect(translate.mock.calls).toEqual([[['First paragraph here']], [['Loaded a bit later']]]);
    expect(shown()).toEqual(['[First paragraph here]', '[Loaded a bit later]']);
  });

  it('replaces the translation of text that changed', async () => {
    start('<p>First paragraph here</p>');
    await tick();
    document.querySelector('p').firstChild.data = 'A different text now';
    await tick(400);
    expect(shown()).toEqual(['[A different text now]']);
  });

  it('puts back a translation the page dropped, but gives up on a page that keeps dropping it', async () => {
    const { translate } = start('<p>First paragraph here</p>');
    await tick();
    for (let i = 0; i < 3; i++) {
      expect(shown()).toHaveLength(1);
      document.querySelector('p').textContent = 'First paragraph here';
      await tick(400);
    }
    expect(shown()).toEqual([]);
    expect(translate).toHaveBeenCalledTimes(1);
  });

  it('text that keeps changing is asked for less and less often', async () => {
    const { translate } = start('<p>Closing in 100 seconds</p>');
    for (let s = 99; s > 39; s--) {
      document.querySelector('p').firstChild.data = `Closing in ${s} seconds`;
      await tick(1000);
    }
    expect(translate.mock.calls.length).toBeLessThan(12);
  });

  it('its own changes do not set it off', async () => {
    const { translate } = start('<p>First paragraph here</p>');
    await tick(5000);
    expect(translate).toHaveBeenCalledTimes(1);
  });
});

describe('when translating fails', () => {
  it('waits after an error and goes on with resume()', async () => {
    let up = false;
    const statuses = [];
    const translate = vi.fn((texts) => (up ? zh(texts) : Promise.reject(Object.assign(new Error('x'), { code: 'needs-click' }))));
    start('<p>First paragraph here</p>', { translate, onStatus: (s) => statuses.push(s) });
    await tick();
    expect(statuses.at(-1)).toMatchObject({ paused: 'needs-click', working: false });
    document.dispatchEvent(new Event('scroll'));
    await tick(200);
    expect(translate).toHaveBeenCalledTimes(1);
    up = true;
    translator.resume();
    await tick();
    expect(shown()).toEqual(['[First paragraph here]']);
    expect(statuses.at(-1)).toMatchObject({ paused: null, translated: 1, failed: 0 });
  });

  it('counts single failures and tries them again on resume()', async () => {
    let bad = true;
    const statuses = [];
    const translate = async (texts) => texts.map((x) => (bad && x.startsWith('Second') ? null : `[${x}]`));
    start('<p>First paragraph here</p><p>Second paragraph here</p>', { translate, onStatus: (s) => statuses.push(s) });
    await tick();
    expect(statuses.at(-1)).toMatchObject({ translated: 1, failed: 1, paused: null });
    bad = false;
    translator.resume();
    await tick();
    expect(shown()).toHaveLength(2);
  });

  it('stops asking when nothing comes back at all', async () => {
    const translate = vi.fn(async (texts) => texts.map(() => null));
    const statuses = [];
    start(Array.from({ length: 40 }, (_, i) => `<p>Paragraph number ${i} here</p>`).join(''), { translate, onStatus: (s) => statuses.push(s) });
    await tick(100);
    expect(translate.mock.calls.length).toBeLessThanOrEqual(3);
    expect(statuses.at(-1).paused).toBe('translate-failed');
  });

  it('an answer that arrives after stop() is not put on the page', async () => {
    let answer;
    start('<p>First paragraph here</p>', { translate: () => new Promise((r) => (answer = r)) });
    await tick();
    translator.stop();
    answer(['[late]']);
    await tick();
    expect(shown()).toEqual([]);
  });
});
