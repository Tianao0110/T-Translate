// Text a document holds but does not show. markDocx / markHtml / markMarkdown
// wrap it in two marks before the parsers read the text; splitHidden then
// cuts it out into entries of its own ({ hidden: true }), which
// document-parser.js turns into skipped paragraphs. PDF goes by the drawn
// page instead: pdf-ink.js. Rules: docs/design/renderer.md §5.

const OPEN = '\uFDD0';
const CLOSE = '\uFDD1';
const MARKS = /[\uFDD0\uFDD1]/g;
const HIDDEN = /\uFDD0([^\uFDD0\uFDD1]*)\uFDD1/g;

// Below this contrast ratio text and background look the same; a pale grey
// that can still be made out is above it.
const MIN_CONTRAST = 1.1;
const MIN_POINTS = 2;

const mark = (text) => (text.trim() ? `${OPEN}${text}${CLOSE}` : text);

// [{ text, ... }] -> the same list with every marked part moved into a
// { text, hidden: true } entry right after the one it sat in.
export function splitHidden(paragraphs) {
  return paragraphs.flatMap((para) => {
    if (!para.text.includes(OPEN)) return [para];
    const parts = [];
    const shown = para.text.replace(HIDDEN, (_, part) => {
      if (part.trim()) parts.push(part.trim());
      return ' ';
    }).replace(MARKS, '').replace(/[^\S\n]+/g, ' ').trim();
    const out = /[^\s|]/.test(shown) ? [{ ...para, text: shown }] : [];
    if (parts.length) out.push({ text: parts.join(' '), hidden: true });
    return out;
  });
}

// ===== Colours =====

function contrast(a, b) {
  const light = (rgb) => {
    const [r, g, b2] = rgb.map((v) => {
      const c = v / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b2;
  };
  const [x, y] = [light(a), light(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const WHITE = [255, 255, 255];
const hex = (value) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(value || '');
  return m ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) : null;
};
// null: a colour or background this file cannot tell, so nothing is hidden by it.
const blends = (color, background) => !!color && !!background && contrast(color, background) < MIN_CONTRAST;

// ===== Word =====

const HIGHLIGHTS = {
  black: '000000', blue: '0000FF', cyan: '00FFFF', green: '00FF00', magenta: 'FF00FF', red: 'FF0000', yellow: 'FFFF00', white: 'FFFFFF',
  darkBlue: '00008B', darkCyan: '008B8B', darkGreen: '006400', darkMagenta: '800080', darkRed: '8B0000', darkYellow: '808000', darkGray: 'A9A9A9', lightGray: 'D3D3D3',
};

const kid = (el, name) => [...(el?.children || [])].find((c) => c.localName === name) || null;
const val = (el, name = 'val') => el?.getAttributeNS(el.namespaceURI, name) || null;
const up = (el, name) => {
  let node = el?.parentElement;
  while (node && node.localName !== name) node = node.parentElement;
  return node || null;
};

// A shading element -> its colour; null when it is a pattern or a theme
// colour without a value; undefined when it sets nothing.
function shade(shd) {
  if (!shd) return undefined;
  const pattern = val(shd);
  if (pattern && pattern !== 'clear' && pattern !== 'nil') return null;
  const fill = val(shd, 'fill');
  if (!fill || fill === 'auto') return val(shd, 'themeFill') ? null : undefined;
  return hex(fill);
}

function readStyles(xml) {
  const styles = new Map();
  let defaults = null;
  let paragraphDefault = null;
  if (xml) {
    const root = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
    defaults = kid(kid(kid(root, 'docDefaults'), 'rPrDefault'), 'rPr');
    for (const style of [...root.children].filter((c) => c.localName === 'style')) {
      const id = val(style, 'styleId');
      styles.set(id, style);
      if (val(style, 'type') === 'paragraph' && /^(1|true)$/.test(val(style, 'default') || '')) paragraphDefault = id;
    }
  }
  // A style and what it is based on, nearest first.
  const chains = new Map();
  const chain = (id) => {
    if (chains.has(id)) return chains.get(id);
    const out = [];
    for (let style = styles.get(id); style && out.length < 12 && !out.includes(style); style = styles.get(val(kid(style, 'basedOn')))) out.push(style);
    chains.set(id, out);
    return out;
  };
  // Whether a table style shades any of its cells (header row, bands).
  const shadedStyles = new Map();
  const shades = (style) => {
    if (!shadedStyles.has(style)) {
      shadedStyles.set(style, [...style.getElementsByTagName('*')].some((e) => e.localName === 'shd' && shade(e) !== undefined));
    }
    return shadedStyles.get(style);
  };
  return { chain, shades, defaults, paragraphDefault };
}

function wordHides(run, styles, pageBackground) {
  const rPr = kid(run, 'rPr');
  const para = up(run, 'p');
  const pPr = kid(para, 'pPr');
  const paraStyles = styles.chain(val(kid(pPr, 'pStyle')) || styles.paragraphDefault);
  const cell = up(run, 'tc');
  const table = cell && up(cell, 'tbl');
  const tableStyles = table ? styles.chain(val(kid(kid(table, 'tblPr'), 'tblStyle'))) : [];
  const sources = [
    rPr,
    ...styles.chain(val(kid(rPr, 'rStyle'))).map((s) => kid(s, 'rPr')),
    ...paraStyles.map((s) => kid(s, 'rPr')),
    ...tableStyles.map((s) => kid(s, 'rPr')),
    styles.defaults,
  ];
  const find = (name) => {
    for (const source of sources) {
      const el = kid(source, name);
      if (el) return el;
    }
    return null;
  };

  const vanish = find('vanish');
  if (vanish && !/^(0|false|off)$/.test(val(vanish) || '')) return true;
  const size = Number(val(find('sz')));
  if (size > 0 && size / 2 <= MIN_POINTS) return true;

  const color = hex(val(find('color')));
  // A text box sits on a shape whose fill is not read here.
  if (!color || up(run, 'txbxContent')) return false;
  const highlight = val(find('highlight'));
  const fills = [
    highlight && highlight !== 'none' ? hex(HIGHLIGHTS[highlight]) : undefined,
    shade(find('shd')),
    shade(kid(pPr, 'shd')),
    ...paraStyles.map((s) => shade(kid(kid(s, 'pPr'), 'shd'))),
    shade(kid(kid(cell, 'tcPr'), 'shd')),
    tableStyles.some(styles.shades) ? null : undefined,
    pageBackground,
  ];
  const fill = fills.find((f) => f !== undefined);
  return blends(color, fill === undefined ? WHITE : fill);
}

// zip: the .docx as a JSZip. Marks the hidden runs in place; resolves to
// whether there were any.
export async function markDocx(zip) {
  const styles = readStyles(await zip.file('word/styles.xml')?.async('text'));
  let found = false;
  for (const name of ['word/document.xml', 'word/footnotes.xml', 'word/endnotes.xml']) {
    const xml = await zip.file(name)?.async('text');
    if (!xml) continue;
    const clean = xml.replace(MARKS, '');
    const doc = new DOMParser().parseFromString(clean, 'application/xml');
    const root = doc.documentElement;
    const pageBackground = kid(root, 'background') ? null : undefined;
    let changed = clean !== xml;
    for (const run of [...root.getElementsByTagName('*')].filter((e) => e.localName === 'r' && kid(e, 't'))) {
      if (!wordHides(run, styles, pageBackground)) continue;
      for (const t of [...run.children].filter((c) => c.localName === 't')) {
        t.textContent = mark(t.textContent);
        changed = true;
      }
    }
    if (!changed) continue;
    zip.file(name, new XMLSerializer().serializeToString(doc));
    found = true;
  }
  return found;
}

// ===== EPUB pages =====

const WATCHED = new Set(['display', 'visibility', 'opacity', 'font-size', 'color', 'background', 'background-color', 'position', 'left', 'top', 'text-indent', 'clip', 'clip-path']);

function declarations(body) {
  const out = [];
  for (const part of body.split(';')) {
    const at = part.indexOf(':');
    const prop = part.slice(0, at).trim().toLowerCase();
    if (at < 0 || !WATCHED.has(prop)) continue;
    const raw = part.slice(at + 1).trim().toLowerCase();
    out.push({ prop: prop === 'background-color' ? 'background' : prop, value: raw.replace(/\s*!important$/, ''), important: /!important$/.test(raw) });
  }
  return out;
}

// Style rules that touch a watched property, in order; screen media only.
function cssRules(css, out = []) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@(?:import|charset|namespace)[^;{]*;/gi, '');
  let at = 0;
  while (at < text.length) {
    const open = text.indexOf('{', at);
    if (open < 0) break;
    let depth = 1;
    let end = open + 1;
    for (; end < text.length && depth; end++) depth += text[end] === '{' ? 1 : text[end] === '}' ? -1 : 0;
    const head = text.slice(at, open).trim();
    const body = text.slice(open + 1, end - 1);
    if (/^@(media|supports|layer)/i.test(head)) {
      if (!/^@media\s+(only\s+)?(print|speech)/i.test(head)) cssRules(body, out);
    } else if (!head.startsWith('@')) {
      const decls = declarations(body);
      if (decls.length) for (const selector of head.split(',')) out.push({ selector: selector.trim(), decls });
    }
    at = end;
  }
  return out;
}

function weight(selector) {
  const count = (re) => (selector.match(re) || []).length;
  return count(/#[\w-]+/g) * 10000 + count(/\.[\w-]+|\[[^\]]*\]|(?<!:):[\w-]+/g) * 100 + count(/(?:^|[\s>+~])[a-z][\w-]*|::[\w-]+/gi);
}

const NAMED = { white: WHITE, black: [0, 0, 0], snow: [255, 250, 250], ivory: [255, 255, 240], ghostwhite: [248, 248, 255], whitesmoke: [245, 245, 245] };

// CSS colour -> [r, g, b], 'none' when see-through, null when not known.
function cssColor(value) {
  if (value === 'transparent') return 'none';
  if (NAMED[value]) return NAMED[value];
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(value);
  if (short) return short.slice(1).map((c) => parseInt(c + c, 16));
  if (value.startsWith('#')) return hex(value);
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+)(%?))?\s*\)$/.exec(value);
  if (!rgb) return null;
  if (rgb[4] !== undefined && Number(rgb[4]) / (rgb[5] ? 100 : 1) < 0.05) return 'none';
  return rgb.slice(1, 4).map(Number);
}

const cssPoints = (value) => {
  const m = /^(-?[\d.]+)(px|pt|em|rem|%)?$/.exec(value || '');
  if (!m) return null;
  const n = Number(m[1]);
  return { px: n * 0.75, pt: n, em: n * 12, rem: n * 12, '%': n * 0.12 }[m[2]] ?? (n === 0 ? 0 : null);
};
const farOff = (value) => (cssPoints(value) ?? 0) <= -350;

// Marks the text a reading app would not show. css: the style sheets the
// page links to; its own <style> blocks are read here.
export function markHtml(doc, css = '') {
  const styled = new Map(); // element -> { prop: { value, rank } }
  const put = (el, { prop, value, important }, rank) => {
    const props = styled.get(el) || {};
    const full = rank + (important ? 1e9 : 0);
    if (!props[prop] || full >= props[prop].rank) props[prop] = { value, rank: full };
    styled.set(el, props);
  };
  const own = [...doc.querySelectorAll('style')].map((s) => s.textContent).join('\n');
  for (const { selector, decls } of cssRules(`${css}\n${own}`)) {
    let matches;
    try { matches = doc.querySelectorAll(selector); } catch { continue; }
    const rank = weight(selector);
    for (const el of matches) for (const decl of decls) put(el, decl, rank);
  }
  for (const el of doc.querySelectorAll('[style]')) for (const decl of declarations(el.getAttribute('style'))) put(el, decl, 1e8);

  const visit = (el, from) => {
    const props = styled.get(el) || {};
    const get = (name) => (props[name]?.value === 'inherit' ? undefined : props[name]?.value);
    const state = { ...from };
    if (get('display') ? get('display') === 'none' : el.hasAttribute('hidden')) state.gone = true;
    if (get('opacity') && Number(get('opacity')) < 0.05) state.gone = true;
    if (/^(absolute|fixed)$/.test(get('position') || '')
      && (farOff(get('left')) || farOff(get('top')) || /^rect\((0(px)?[\s,]*){4}\)$/.test(get('clip') || ''))) state.gone = true;
    if (/^inset\((50|100)%/.test(get('clip-path') || '')) state.gone = true;
    if (get('visibility')) state.unseen = /^(hidden|collapse)$/.test(get('visibility'));
    if (get('text-indent')) state.pushed = farOff(get('text-indent'));
    const size = cssPoints(get('font-size'));
    if (get('font-size')) state.tiny = size !== null && size <= MIN_POINTS;
    if (get('color')) state.color = cssColor(get('color'));
    if (get('background')) {
      const fill = cssColor(get('background'));
      if (fill !== 'none' && get('background') !== 'none') state.background = fill;
    }
    const hides = state.gone || state.unseen || state.pushed || state.tiny || state.color === 'none' || blends(state.color, state.background);
    for (const node of el.childNodes) {
      if (node.nodeType === 1) visit(node, state);
      else if (node.nodeType === 3 && hides) node.data = mark(node.data);
    }
  };
  for (const node of doc.querySelectorAll('html')) visit(node, { color: null, background: WHITE });
}

// ===== Markdown =====

// Comments outside fenced code: a rendered page leaves them out.
export function markMarkdown(text) {
  return text.replace(MARKS, '')
    .split(/(^```[\s\S]*?^```)/m)
    .map((part) => (part.startsWith('```') ? part : part.replace(/<!--([\s\S]*?)-->/g, (_, inner) => mark(inner.replace(/\n\s*\n/g, '\n')))))
    .join('');
}
