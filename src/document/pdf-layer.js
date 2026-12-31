// The text layer behind a picture in a PDF page against what the page shows:
// OCR reads the page, and a line of the layer that nothing in that text comes
// close to is hidden text (parsePDF in document-parser.js). Numbers behind the
// thresholds: docs/design/renderer.md §5.

// Lines shorter than this say too little to be judged.
const MIN_LINE = 12;
// A line is on the page when its closest stretch of the read text agrees with
// at least this share of its letters. Scanners misread, so does OCR.
const MIN_LIKENESS = 0.6;
// OCR that read far less than the layer holds cannot judge it.
const MIN_READ = 0.4;
// Below this share of confirmed lines the layer as a whole is not this page's.
const MIN_CONFIRMED = 0.3;

const IDEOGRAPH = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/u;
const LATIN = /\p{Script=Latin}/u;
const letters = (text) => (String(text || '').normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]/gu) || []);

// How much of `line` the best matching stretch of `read` agrees with, 0 to 1:
// edit distance with a free start and end in `read`.
export function likeness(line, read) {
  let row = new Uint16Array(line.length + 1).map((_, i) => i);
  let best = line.length;
  for (const letter of read) {
    const next = new Uint16Array(line.length + 1);
    for (let i = 1; i <= line.length; i++) {
      next[i] = Math.min(row[i - 1] + (line[i - 1] === letter ? 0 : 1), row[i] + 1, next[i - 1] + 1);
    }
    if (next[line.length] < best) best = next[line.length];
    row = next;
  }
  return 1 - best / line.length;
}

// Items on one baseline next to each other; a wide gap starts a new line, as
// between two columns.
function linesOf(items) {
  const lines = [];
  for (const item of items) {
    const [, , c, d, x, y] = item.transform;
    const size = item.height || Math.hypot(c, d) || 1;
    const last = lines.at(-1);
    if (last && Math.abs(last.y - y) < size / 2 && Math.abs(x - last.end) < size * 2) last.items.push(item);
    else lines.push({ y, items: [item] });
    lines.at(-1).end = x + (item.width || 0);
  }
  return lines;
}

// layer: the items from splitByInk. read: what OCR found on the page. Returns
// { foreign, replaced }: the items the page does not show, and whether OCR's
// text should stand in for the page (nearly nothing of the layer is on it).
// null when OCR cannot judge this page.
export function compareLayer(layer, read) {
  const seen = letters(read);
  const written = layer.flatMap((item) => letters(item.str));
  if (seen.length < Math.max(MIN_LINE, written.length * MIN_READ)) return null;
  // Another script than OCR came back with: a language it does not read.
  const share = (chars, script) => chars.filter((c) => script.test(c)).length / (chars.length || 1);
  if (![IDEOGRAPH, LATIN].some((script) => share(written, script) > 0.3 && share(seen, script) > 0.1)) return null;

  const foreign = [];
  let judged = 0;
  for (const line of linesOf(layer)) {
    const chars = line.items.flatMap((item) => letters(item.str));
    if (chars.length < MIN_LINE) continue;
    judged += 1;
    if (likeness(chars, seen) < MIN_LIKENESS) foreign.push(line);
  }
  const confirmed = judged - foreign.length;
  const replaced = judged > 2 && confirmed / judged < MIN_CONFIRMED;
  return { foreign: replaced ? [...layer] : foreign.flatMap((line) => line.items), replaced };
}

// Which pages with a layer to read: every one that speaks to an AI, and a few
// spread over the rest. pages: [{ page, text }]. Returns page numbers.
export function pagesToRead(pages, speaksToAi, spread = 5) {
  const wanted = new Set(pages.filter((p) => speaksToAi(p.text)).map((p) => p.page));
  const rest = pages.filter((p) => !wanted.has(p.page));
  const step = Math.max(1, rest.length / spread);
  for (let i = 0; i < rest.length && i < spread * step; i += step) wanted.add(rest[Math.floor(i)].page);
  return [...wanted].sort((a, b) => a - b);
}
