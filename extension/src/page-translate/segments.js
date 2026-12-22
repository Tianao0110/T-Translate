// Finds the text of a page worth translating, as runs: consecutive text
// nodes on one line of thought inside one block (a <br> or a block element
// ends a run). page-translator.js puts one translation after each run.

export const TAG = 'tc-translation';

const SKIP = [
  'script,style,noscript,template,svg,math,canvas,video,audio,iframe,object,pre',
  'input,textarea,select,button,nav',
  '[role="button"],[role="textbox"],[role="combobox"],[role="listbox"],[role="navigation"],[role="menu"],[role="menubar"],[role="tablist"],[role="toolbar"]',
  '[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]',
  '[class*="material-icons"],[class*="material-symbols"]',
  `${TAG},[class^="tc-"]`,
].join(',');
const CODE = 'code,kbd,samp,var';
const PROSE = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,figcaption,caption,dd,dt,td,th,summary';
const MIN_WORDS = 3;
const MIN_CJK = 5;

const TEXT = 3;
const ELEMENT = 1;
const FRAGMENT = 11;
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g;

const styleOf = (el) => el.ownerDocument.defaultView.getComputedStyle(el);
const isInline = (display) => display === 'inline' || display === 'inline-block' || display === 'contents' || display === 'ruby';

// Text kept for screen readers only: clipped to a pixel.
function isClipped(s) {
  if (s.position !== 'absolute' && s.position !== 'fixed') return false;
  return (s.clip && s.clip !== 'auto') || /inset\((50|100)%/.test(s.clipPath || '') || (s.width === '1px' && s.height === '1px');
}

// The nearest ancestor (or the element itself) that lays its text out as a block.
export function blockOf(node) {
  let el = node.nodeType === ELEMENT ? node : node.parentNode;
  while (el) {
    if (el.nodeType === FRAGMENT) return el.host || null;
    if (el.nodeType !== ELEMENT) return null;
    if (!isInline(styleOf(el).display)) return el;
    el = el.parentNode;
  }
  return null;
}

export function textOf(nodes) {
  const keepLines = /^(pre|break-spaces)/.test(nodes[0].parentElement ? styleOf(nodes[0].parentElement).whiteSpace : '');
  const raw = nodes.map((n) => n.data).join('');
  if (!keepLines) return raw.replace(/\s+/g, ' ').trim();
  return raw.replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Real words once links, mentions and tags are taken out.
export function hasWords(text) {
  const rest = text.replace(/(https?:\/\/|www\.)\S+/gi, ' ').replace(/[@#][\p{L}\p{N}_-]+/gu, ' ');
  return /\p{L}{2,}/u.test(rest);
}

// One or two words standing alone: a name, a label, a counter.
function isLabel(text) {
  const cjk = (text.match(CJK) || []).length;
  if (cjk) return cjk < MIN_CJK;
  return text.split(/\s+/).filter((w) => /\p{L}/u.test(w)).length < MIN_WORDS;
}

const inCode = (node, block) => {
  const code = node.parentElement?.closest(CODE);
  return !!code && (code === block || block.contains(code));
};

// Runs in root's block, in page order: { block, nodes, text }.
// onRoot(shadowRoot) for every open shadow root met on the way.
export function findRuns(root, { onRoot = () => {} } = {}) {
  const found = [];
  let run = null;

  const flush = () => {
    if (run) found.push(run);
    run = null;
  };
  // A block, or something hidden for now, inside the line: its own runs; the line around a hidden one goes on.
  const apart = (el, keepsLine) => {
    const outer = keepsLine ? run : null;
    if (keepsLine) run = null;
    else flush();
    visit(el, el);
    flush();
    run = outer;
  };
  function visit(parent, block) {
    if (parent.shadowRoot) {
      onRoot(parent.shadowRoot);
      visit(parent.shadowRoot, block);
      flush();
    }
    for (const child of parent.childNodes) {
      if (child.nodeType === TEXT) {
        if (!run && !child.data.trim()) continue;
        run ??= { block, nodes: [] };
        run.nodes.push(child);
      } else if (child.nodeType === ELEMENT) {
        if (child.localName === 'br') flush();
        else if (!child.matches(SKIP)) {
          const s = styleOf(child);
          if (isClipped(s)) continue;
          if (s.display === 'none') apart(child, true);
          else if (isInline(s.display)) visit(child, block);
          else apart(child, false);
        } else if (child.localName !== TAG && !isInline(styleOf(child).display)) flush();
      }
    }
  }

  const start = blockOf(root);
  if (!start || start.closest(SKIP)) return [];
  visit(start, start);
  flush();

  const perBlock = new Map();
  for (const r of found) perBlock.set(r.block, (perBlock.get(r.block) || 0) + 1);
  return found.filter((r) => {
    while (r.nodes.length && !r.nodes[r.nodes.length - 1].data.trim()) r.nodes.pop();
    r.text = textOf(r.nodes);
    if (!hasWords(r.text) || r.nodes.every((n) => !n.data.trim() || inCode(n, r.block))) return false;
    return perBlock.get(r.block) > 1 || r.block.matches(PROSE) || !isLabel(r.text);
  });
}

const isEmpty = (n) => (n.nodeType === TEXT ? !n.data.trim() : n.nodeType !== ELEMENT);
function nextContent(node) {
  let n = node.nextSibling;
  while (n && isEmpty(n)) n = n.nextSibling;
  return n;
}

// Where a run's translation goes: out of a link or bold around the last
// words only, but inside whatever holds the whole run, so it looks like the
// original. beforeBreak: a <br> follows.
export function placeOf(run) {
  let node = run.nodes[run.nodes.length - 1];
  while (!node.parentNode.contains(run.nodes[0]) && !nextContent(node)) node = node.parentNode;
  return { after: node, beforeBreak: nextContent(node)?.localName === 'br' };
}

// Splits text longer than max at line ends, then sentence ends, then anywhere.
export function pieces(text, max) {
  const out = [];
  let rest = text;
  while (rest.length > max) {
    const head = rest.slice(0, max);
    const line = head.lastIndexOf('\n');
    const sentence = Math.max(...['. ', '! ', '? ', '。', '！', '？'].map((m) => head.lastIndexOf(m) + (m.length > 1 ? 1 : 0)));
    const space = head.lastIndexOf(' ');
    const at = [line, sentence, space].find((i) => i > max / 3) ?? max - 1;
    out.push(rest.slice(0, at + 1));
    rest = rest.slice(at + 1);
  }
  if (rest) out.push(rest);
  return out;
}
