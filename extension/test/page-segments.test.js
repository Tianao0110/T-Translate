// Finding a page's paragraphs in jsdom: what counts as one run, what is left
// alone, where the translation goes, and cutting long text.

import { describe, it, expect, beforeEach } from 'vitest';
import { findRuns, placeOf, hasWords, pieces, TAG } from '../src/page-translate/segments.js';

const page = (html) => {
  document.body.innerHTML = html;
  return findRuns(document.body);
};
const texts = (html) => page(html).map((r) => r.text);

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('findRuns', () => {
  it('one run per block, inline elements included, spaces collapsed', () => {
    expect(texts('<div><p>Hello <b>big\n  world</b> of <a href="#">links</a></p><p>Second one</p></div>')).toEqual(['Hello big world of links', 'Second one']);
  });

  it('a <br> and a block inside end the run', () => {
    expect(texts('<div><span>We are hiring<br><br>Join our team today</span><p>Apply now please</p>and tell your friends</div>')).toEqual([
      'We are hiring', 'Join our team today', 'Apply now please', 'and tell your friends',
    ]);
  });

  it('a feed post: the visible text once, not its screen-reader copy, nor the button', () => {
    const html = `<div><span><span aria-hidden="true">Senior engineer at a small company</span>
      <span style="position:absolute;clip:rect(0,0,0,0)">Senior engineer at a small company</span></span></div>
      <div>I am happy to share some news <button>…more</button></div>`;
    expect(texts(html)).toEqual(['Senior engineer at a small company', 'I am happy to share some news']);
  });

  it('leaves alone menus, fields, code, editors and what it wrote itself', () => {
    const html = `<nav><p>Home page of the site</p></nav><pre>const a = some code here</pre><p><code>npm run build now</code></p>
      <div contenteditable="true">my own draft text here</div><textarea>typed text goes here</textarea>
      <div role="button">Press this long button</div><${TAG}>a translation already here</${TAG}>
      <p>Run <code>npm test</code> before you commit</p>`;
    expect(texts(html)).toEqual(['Run npm test before you commit']);
  });

  it('labels, names and counters are left alone; headings and list items are not', () => {
    expect(texts('<div>Like</div><div>John Smith</div><div>1,234</div><div>3h •</div><h2>About us</h2><ul><li>Fast delivery</li></ul>')).toEqual(['About us', 'Fast delivery']);
  });

  it('a page marked translate="no" is read all the same', () => {
    document.documentElement.setAttribute('translate', 'no');
    expect(texts('<main translate="no"><p>Still worth reading</p></main>')).toEqual(['Still worth reading']);
    document.documentElement.removeAttribute('translate');
  });

  it('keeps the line ends of preformatted text', () => {
    expect(texts('<div style="white-space:pre-wrap">First line here\nsecond   line here\n\n\n\nlast</div>')).toEqual(['First line here\nsecond line here\n\nlast']);
  });

  it('something hidden inside a line does not cut the line', () => {
    expect(texts('<p>Before the <span style="display:none">secret tooltip text</span>and after</p>')).toEqual(['secret tooltip text', 'Before the and after']);
  });

  it('reads open shadow roots and reports them', () => {
    document.body.innerHTML = '<div id="h"></div>';
    const root = document.getElementById('h').attachShadow({ mode: 'open' });
    root.innerHTML = '<p>Inside the shadow root</p>';
    const seen = [];
    expect(findRuns(document.body, { onRoot: (r) => seen.push(r) }).map((r) => r.text)).toEqual(['Inside the shadow root']);
    expect(seen).toEqual([root]);
  });
});

describe('hasWords', () => {
  it('wants words beyond links, tags, mentions and numbers', () => {
    expect(hasWords('https://example.com/a @someone #hiring 2026')).toBe(false);
    expect(hasWords('See https://example.com')).toBe(true);
    expect(hasWords('你好')).toBe(true);
    expect(hasWords('你好')).toBe(true);
  });
});

describe('placeOf', () => {
  it('after the link or bold that ends the run, not inside it', () => {
    const [run] = page('<p>Read <b>the <a href="#">full story</a></b></p>');
    expect(placeOf(run)).toEqual({ after: document.querySelector('b'), beforeBreak: false });
  });

  it('inside a link that is the whole run', () => {
    const [run] = page('<h3><a href="#"><span>The full</span> story here</a></h3>');
    expect(placeOf(run).after.parentNode.localName).toBe('a');
  });

  it('inside an element that goes on after the run', () => {
    const [run] = page('<div><span>First line here<br>Second line here</span></div>');
    expect(placeOf(run)).toEqual({ after: run.nodes[0], beforeBreak: true });
  });
});

describe('pieces', () => {
  it('cuts at line ends, then sentences, then spaces; nothing is lost', () => {
    expect(pieces('short', 100)).toEqual(['short']);
    const byLine = `${'a'.repeat(60)}\n${'b'.repeat(60)}`;
    expect(pieces(byLine, 100)).toEqual([`${'a'.repeat(60)}\n`, 'b'.repeat(60)]);
    const long = 'One sentence here. Another sentence there. '.repeat(20);
    const cut = pieces(long, 100);
    expect(cut.join('')).toBe(long);
    expect(cut.every((p) => p.length <= 100 && /[.\s]$/.test(p))).toBe(true);
    expect(pieces('x'.repeat(250), 100).map((p) => p.length)).toEqual([100, 100, 50]);
  });
});
