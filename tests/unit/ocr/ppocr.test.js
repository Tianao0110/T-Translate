// The forked PP-OCR pipeline's pure pieces: binary-map components, the
// rotated rectangle, tensor layout, CTC decoding and the 90-degree turn.
// The model-bound path is covered by scripts/smoke/smoke-ocr.js.

import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { findComponents, minAreaRect } = require('../../../electron/services/ocr-host/ppocr/cv.js');
const { normalizeCHW } = require('../../../electron/services/ocr-host/ppocr/tensor.js');
const { parseDict, decode, decodeTopTwo } = require('../../../electron/services/ocr-host/ppocr/rec.js');
const image = require('../../../electron/services/ocr-host/ppocr/image.js');
const { detInputSize, DET_MAX_SIDE } = require('../../../electron/services/ocr-host/ppocr/det.js');

describe('ppocr cv', () => {
  it('groups 8-connected pixels and keeps only boundary pixels', () => {
    // 6x4: a 3x2 block joined diagonally to (3,2); (5,3) stands alone.
    const rows = ['111000', '111000', '000100', '000001'];
    const bit = Uint8Array.from(rows.join(''), (c) => Number(c));
    const comps = findComponents(bit, 6, 4);
    expect(comps).toHaveLength(2);
    // Interior/edge-only pixels (0,0) and (1,0) have no background
    // 4-neighbour inside the image and are not boundary pixels.
    const byRaster = (a, b) => a.y - b.y || a.x - b.x;
    expect([...comps[0]].sort(byRaster)).toEqual([
      { x: 2, y: 0 },
      { x: 0, y: 1 },
      { x: 1, y: 1 },
      { x: 2, y: 1 },
      { x: 3, y: 2 },
    ]);
    expect(comps[1]).toEqual([{ x: 5, y: 3 }]);
  });

  it('minAreaRect of an axis-aligned rectangle', () => {
    const pts = [];
    for (let x = 0; x <= 9; x++) for (let y = 0; y <= 3; y++) pts.push({ x, y });
    const r = minAreaRect(pts);
    expect(r.size.width).toBeCloseTo(9);
    expect(r.size.height).toBeCloseTo(3);
    expect(r.center.x).toBeCloseTo(4.5);
    expect(r.center.y).toBeCloseTo(1.5);
    expect(r.angle).toBeCloseTo(0);
  });

  it('minAreaRect recovers a 45-degree square', () => {
    const r = minAreaRect([
      { x: 0, y: 2 },
      { x: 2, y: 0 },
      { x: 4, y: 2 },
      { x: 2, y: 4 },
    ]);
    expect(r.size.width).toBeCloseTo(Math.SQRT2 * 2);
    expect(r.size.height).toBeCloseTo(Math.SQRT2 * 2);
    expect(r.angle).toBeCloseTo(135);
  });
});

describe('ppocr tensor', () => {
  it('lays out blue, green, red planes with per-channel normalisation', () => {
    const img = { width: 2, height: 1, data: new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 255]) };
    const out = normalizeCHW(img, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]);
    expect(Array.from(out)).toEqual([-1, 1, -1, -1, 1, -1]);
  });
});

describe('ppocr rec', () => {
  it('parseDict maps the trailing newline to the space class', () => {
    expect(parseDict('a\nb')).toEqual(['a', 'b', ' ']);
    expect(parseDict('a\r\nb\n')).toEqual(['a', 'b', ' ']);
  });

  describe('decode', () => {
    const dict = ['a', 'b', ' '];
    const steps = [
      [0.1, 0.8, 0.1, 0], // a
      [0.1, 0.8, 0.1, 0], // repeat of a: dropped
      [0.9, 0.05, 0.05, 0], // blank
      [0.1, 0.7, 0.2, 0], // a again after a blank: kept
      [0.2, 0.1, 0.7, 0], // b
      [0.2, 0.1, 0.3, 0.4], // the space class, below one half
    ];
    const output = { data: Float32Array.from(steps.flat()), dims: [1, 6, 4] };

    it('drops blanks and repeats', () => {
      const out = decode(output, dict);
      expect(out.map((c) => c[0].t)).toEqual(['a', 'a', 'b', ' ']);
      expect(out[3][0].mean).toBeCloseTo(0.4);
    });

    it('decodeTopTwo reads the same and keeps the runner-up per step', () => {
      const out = decodeTopTwo(output, dict);
      expect(out.map((c) => c[0])).toEqual(decode(output, dict).map((c) => c[0]));
      // Ties between the two 0.1 classes go to the earlier one (blank ->
      // the space class), as upstream.
      expect(out[0][1].t).toBe(' ');
      expect(out[2][1].t).toBe(' ');
      expect(out[2][1].mean).toBeCloseTo(0.2);
    });
  });
});

describe('ppocr image', () => {
  it('rotateImg turns a 3x1 strip into a 1x3 column', () => {
    class ImageData {
      constructor(data, w, h) {
        this.data = data;
        this.width = w;
        this.height = h;
      }
    }
    image.setCanvasKit({ ImageData });
    const src = new ImageData(new Uint8ClampedArray([1, 1, 1, 255, 2, 2, 2, 255, 3, 3, 3, 255]), 3, 1);
    const out = image.rotateImg(src, -90);
    expect([out.width, out.height]).toEqual([1, 3]);
    expect([out.data[0], out.data[4], out.data[8]]).toEqual([3, 2, 1]);
    expect(image.rotateImg(src, 0)).toBe(src);
  });
});

// The detector input: large captures are capped on the longer side (the
// recognizer still crops from the full image); a small capture enlarged by
// the caller keeps its enlargement.
describe('ppocr detector input size', () => {
  const size = (w, h, upscale = 1) => detInputSize(w, h, 1, DET_MAX_SIDE * upscale);

  it('caps a 4K capture at 1280 on the longer side', () => {
    expect(DET_MAX_SIDE).toBe(1280);
    expect(size(3840, 2160)).toEqual({ resizeW: 1280, resizeH: 736 });
    expect(size(2160, 3840)).toEqual({ resizeW: 736, resizeH: 1280 });
  });

  it('leaves a capture under the cap at its own size, rounded to 32', () => {
    expect(size(800, 500)).toEqual({ resizeW: 800, resizeH: 512 });
  });

  it('keeps an enlarged small capture enlarged', () => {
    expect(size(2000, 1200, 2)).toEqual({ resizeW: 2016, resizeH: 1216 });
  });

  it('never goes below one 32-pixel cell', () => {
    expect(size(10, 5)).toEqual({ resizeW: 32, resizeH: 32 });
  });
});
