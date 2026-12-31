// Which text of a PDF page can be seen: the text layer says what is written
// where, the drawn page says whether anything is there. White on white,
// covered, transparent and too small to see all come out as no ink. Over a
// picture ink proves nothing, so such a page is drawn once more without its
// text: what changes nothing is hidden, unless there is a picture behind or
// over it, the way a scan carries its text; that goes on to pdf-layer.js. Used
// by parsePDF in document-parser.js. Why this and not the text attributes:
// docs/design/renderer.md §5.

const RENDER_SCALE = 1.5;
// Smallest difference inside a word's box, per colour channel of 255.
const MIN_INK = 12;
const MIN_POINTS = 2;
const READABLE = /[\p{L}\p{N}]/u;

// pdf.js OPS (tests/unit/renderer/hidden-text.test.js compares them).
export const OPS = {
  dependency: 1, save: 10, restore: 11, setTextRenderingMode: 38, showText: 44, showSpacedText: 45, nextLineShowText: 46, nextLineSetSpacingShowText: 47,
  shadingFill: 62, paintXObject: 66, paintFormXObjectBegin: 74, paintFormXObjectEnd: 75, beginGroup: 76, endGroup: 77,
  paintImageMaskXObject: 83, paintImageMaskXObjectGroup: 84, paintImageXObject: 85, paintInlineImageXObject: 86, paintInlineImageXObjectGroup: 87,
  paintImageXObjectRepeat: 88, paintImageMaskXObjectRepeat: 89, paintSolidColorImageMask: 90,
};
const SHOWS_TEXT = new Set([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);
const PICTURES = new Set([
  OPS.shadingFill, OPS.paintXObject, OPS.paintImageMaskXObject, OPS.paintImageMaskXObjectGroup, OPS.paintImageXObject, OPS.paintInlineImageXObject,
  OPS.paintInlineImageXObjectGroup, OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObjectRepeat, OPS.paintSolidColorImageMask,
]);
const OPENS = new Set([OPS.save, OPS.paintFormXObjectBegin, OPS.beginGroup]);
const CLOSES = new Set([OPS.restore, OPS.paintFormXObjectEnd, OPS.endGroup]);
// Rendering modes that put no paint down: invisible, and clipping only.
const PAINTLESS = new Set([3, 7]);

const compact = (text) => String(text || '').normalize('NFKC').replace(/\s+/g, '');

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

// Runs test(offset) over the pixels of a box until one passes.
function anyPixel({ width, height }, [x0, y0, x1, y1], test) {
  for (let y = Math.max(0, y0); y < Math.min(height, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(width, x1); x++) if (test((y * width + x) * 4)) return true;
  }
  return false;
}

export function hasInk(image, box) {
  const low = [255, 255, 255];
  const high = [0, 0, 0];
  return anyPixel(image, box, (at) => {
    for (let c = 0; c < 3; c++) {
      const v = image.data[at + c];
      if (v < low[c]) low[c] = v;
      if (v > high[c]) high[c] = v;
      if (high[c] - low[c] >= MIN_INK) return true;
    }
    return false;
  });
}

function differs(image, other, box) {
  return anyPixel(image, box, (at) => {
    for (let c = 0; c < 3; c++) if (Math.abs(image.data[at + c] - other.data[at + c]) >= MIN_INK) return true;
    return false;
  });
}

// For each item whether its text is written in a paintless mode: true, false,
// or null when it is not found in the drawing steps. Both run in page order.
export function paintlessItems(items, { fnArray, argsArray }) {
  let written = '';
  const flags = [];
  let mode = 0;
  const outer = [];
  fnArray.forEach((fn, i) => {
    if (OPENS.has(fn)) outer.push(mode);
    else if (CLOSES.has(fn)) mode = outer.pop() ?? mode;
    else if (fn === OPS.setTextRenderingMode) [mode] = argsArray[i];
    else if (SHOWS_TEXT.has(fn)) {
      const glyphs = argsArray[i].find(Array.isArray) || [];
      const text = compact(glyphs.map((g) => g?.unicode || '').join(''));
      written += text;
      for (let k = 0; k < text.length; k++) flags.push(PAINTLESS.has(mode));
    }
  });
  if (!flags.includes(true)) return items.map(() => false);

  let at = 0;
  return items.map((item) => {
    const text = compact(item.str);
    if (!text) return false;
    let found = written.indexOf(text, at);
    let step = text.length;
    if (found < 0 && item.dir === 'rtl') found = written.indexOf([...text].reverse().join(''), at);
    if (found < 0) {
      // Rewritten by pdf.js on the way (ligatures, marks): the start will do.
      step = Math.min(text.length, 4);
      found = written.indexOf(text.slice(0, step), at);
    }
    if (found < 0 || found - at > 2000) return null;
    at = found + step;
    return flags[found];
  });
}

// items: getTextContent().items. image: the page as drawn; bare: drawn without
// its text, or null; paintless: from paintlessItems. Returns { shown, hidden,
// layer }: layer holds the text a picture stands in for and is part of
// shown. What holds no letter or digit goes along with the text before it.
export function splitByInk(items, viewport, image, { bare = null, paintless = [] } = {}) {
  const shown = [];
  const hidden = [];
  const layer = [];
  let last = shown;
  items.forEach((item, i) => {
    if (item.str && READABLE.test(item.str) && Array.isArray(item.transform)) {
      const box = band(item, viewport);
      const size = item.height || Math.hypot(item.transform[2], item.transform[3]);
      const tiny = size < MIN_POINTS && item.width / item.str.length < MIN_POINTS;
      const painted = paintless[i] === true ? false : !bare || !box || differs(image, bare, box);
      const onPicture = !painted && !!box && (!bare || hasInk(bare, box));
      if (tiny || (box && !hasInk(image, box))) last = hidden;
      else if (painted) last = shown;
      else if (onPicture) {
        last = shown;
        layer.push(item);
      } else last = hidden;
    }
    last.push(item);
  });
  return { shown, hidden, layer };
}

// Draws the page; bare leaves the text out. Resolves to { image, steps }.
// pdf.js has no switch for it: the steps are changed as they come in from its
// worker, and steps is null where that is not possible.
async function draw(page, viewport, intent, bare = false) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const canvasContext = canvas.getContext('2d', { willReadFrequently: true });
  if (!canvasContext) return null;
  const task = page.render({ canvasContext, viewport, intent });
  const steps = [...(page._intentStates?.values() || [])].at(-1)?.operatorList || null;
  if (bare) {
    if (!steps || steps.fnArray.length) {
      task.cancel();
      await task.promise.catch(() => {});
      return null;
    }
    const { fnArray, argsArray } = steps;
    const dropped = new Set();
    fnArray.push = (fn) => {
      if (SHOWS_TEXT.has(fn)) dropped.add(fnArray.length);
      return Array.prototype.push.call(fnArray, SHOWS_TEXT.has(fn) ? OPS.dependency : fn);
    };
    argsArray.push = (args) => Array.prototype.push.call(argsArray, dropped.has(argsArray.length) ? [] : args);
  }
  await task.promise;
  return { image: canvasContext.getImageData(0, 0, canvas.width, canvas.height), steps };
}

// Splits the text of a page; null where nothing can be drawn.
export async function inspectPage(page, items, { intent, scaleFor }) {
  if (!items.some((item) => item.str && READABLE.test(item.str))) return null;
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: scaleFor(base.width, base.height, RENDER_SCALE) });
  const drawn = await draw(page, viewport, intent);
  if (!drawn) return null;
  const paintless = drawn.steps ? paintlessItems(items, drawn.steps) : [];
  const pictures = !!drawn.steps?.fnArray.some((fn) => PICTURES.has(fn));
  const bare = pictures || paintless.includes(true) ? (await draw(page, viewport, intent, true))?.image : null;
  return splitByInk(items, viewport, drawn.image, { bare, paintless });
}
