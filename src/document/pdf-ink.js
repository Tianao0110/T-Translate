// Which text of a PDF page can be seen: the text layer says what is written
// where, the drawn page says whether anything is there. White on white,
// covered, transparent and too small to see all come out as no ink; the
// invisible text layer of a scan has the scan's own ink under it and stays.
// Used by parsePDF in document-parser.js. Why this and not the text
// attributes or OCR: docs/design/renderer.md §5.

const RENDER_SCALE = 1.5;
// Smallest difference inside a word's box, per colour channel of 255.
const MIN_INK = 12;
const MIN_POINTS = 2;
const READABLE = /[\p{L}\p{N}]/u;

// The x-height band of an item in canvas pixels: ink is there for any
// letter, and the lines above and below stay out of it.
function band(item, viewport) {
  const [a, b, c, d, e, f] = item.transform;
  const along = Math.hypot(a, b) || 1;
  const across = Math.hypot(c, d) || 1;
  const size = item.height || across;
  if (!(item.width > 0) || !(size > 0)) return null;
  const xs = [];
  const ys = [];
  for (const [w, h] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const u = (w * item.width) / along;
    const v = (h * size * 0.5) / across;
    const [x, y] = viewport.convertToViewportPoint(e + a * u + c * v, f + b * u + d * v);
    xs.push(x);
    ys.push(y);
  }
  return [Math.floor(Math.min(...xs)), Math.floor(Math.min(...ys)), Math.ceil(Math.max(...xs)), Math.ceil(Math.max(...ys))];
}

export function hasInk({ data, width, height }, [x0, y0, x1, y1]) {
  const low = [255, 255, 255];
  const high = [0, 0, 0];
  for (let y = Math.max(0, y0); y < Math.min(height, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(width, x1); x++) {
      const at = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) {
        const v = data[at + c];
        if (v < low[c]) low[c] = v;
        if (v > high[c]) high[c] = v;
        if (high[c] - low[c] >= MIN_INK) return true;
      }
    }
  }
  return false;
}

// items: getTextContent().items. image: the page as drawn (ImageData).
// Returns { shown, hidden }; what holds no letter or digit goes along with
// the text before it.
export function splitByInk(items, viewport, image) {
  const shown = [];
  const hidden = [];
  let last = shown;
  for (const item of items) {
    if (item.str && READABLE.test(item.str) && Array.isArray(item.transform)) {
      const box = band(item, viewport);
      const size = item.height || Math.hypot(item.transform[2], item.transform[3]);
      const tiny = size < MIN_POINTS && item.width / item.str.length < MIN_POINTS;
      last = tiny || (box && !hasInk(image, box)) ? hidden : shown;
    }
    last.push(item);
  }
  return { shown, hidden };
}

// Draws the page and splits its text; null where nothing can be drawn.
export async function inspectPage(page, items, { intent, scaleFor }) {
  if (!items.some((item) => item.str && READABLE.test(item.str))) return null;
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: scaleFor(base.width, base.height, RENDER_SCALE) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const canvasContext = canvas.getContext('2d', { willReadFrequently: true });
  if (!canvasContext) return null;
  await page.render({ canvasContext, viewport, intent }).promise;
  return splitByInk(items, viewport, canvasContext.getImageData(0, 0, canvas.width, canvas.height));
}
