// Document parsing helpers: format-specific loaders, smart segmentation,
// outline detection, batch grouping, and bilingual export.

import createLogger from '../core/logger.js';
import i18n, { _t } from '../i18n.js';
import { judgeLanguage, mainLanguage, unsure } from '../stack/language-detect.js';
import { readPageLayout, isGarbledPage, buildParagraphs } from './pdf-text.js';
import { splitSentences } from './sentence-breaks.js';
import { htmlToParagraphs } from './html-blocks.js';
import { markDocx, markHtml, markMarkdown, splitHidden } from './hidden-text.js';
import { inspectPage } from './pdf-ink.js';
import { compareLayer, pagesToRead } from './pdf-layer.js';
import { mentionsAi } from '../ai/ai-orders.js';
import { stripInvisible } from '../stack/model-input.js';
import { packDocx, paragraph, run, table } from './docx-writer.js';
import defaults from '../../electron/shared/settings-defaults.json';

const DEFAULT_SEGMENT_CHARS = defaults.document.maxCharsPerSegment;
const logger = createLogger('DocumentParser');

const MAX_FILE_SIZE = 20 * 1024 * 1024;
const MAX_FILE_SIZE_LABEL = '20MB';

// PDF render clamp: the longest canvas side never exceeds this.
export const MAX_PDF_CANVAS_EDGE = 5000;

// Cap on the decompressed total of a zip container (EPUB / DOCX); declared
// sizes can be forged, so the EPUB reader also enforces a runtime cap
// (docs/design/renderer.md §5).
export const MAX_DECOMPRESSED_SIZE_BYTES = 300 * 1024 * 1024;

// Render scale for a page, clamped to the canvas edge cap. Exported for tests.
export function clampedPdfScale(pageWidth, pageHeight, desiredScale = 2) {
  const longestEdge = Math.max(pageWidth, pageHeight) || 1;
  return Math.min(desiredScale, MAX_PDF_CANVAS_EDGE / longestEdge);
}

// Sum the zip's declared uncompressed sizes; throws past the cap. Exported
// for tests.
export function assertZipWithinDecompressedCap(zip) {
  let total = 0;
  for (const entry of Object.values(zip.files || {})) {
    if (entry?.dir) continue;
    const size = entry?._data?.uncompressedSize;
    if (typeof size === 'number' && size > 0) {
      total += size;
      if (total > MAX_DECOMPRESSED_SIZE_BYTES) {
        throw new Error(_t('docParser.tooLargeDecompressed',
          'File content is too large after decompression'));
      }
    }
  }
}

export const SUPPORTED_FORMATS = {
  txt: { name: '纯文本', mime: 'text/plain', parser: 'text' },
  md: { name: 'Markdown', mime: 'text/markdown', parser: 'text' },

  srt: { name: 'SRT 字幕', mime: 'text/plain', parser: 'srt' },
  vtt: { name: 'WebVTT 字幕', mime: 'text/vtt', parser: 'vtt' },

  pdf: { name: 'PDF 文档', mime: 'application/pdf', parser: 'pdf' },
  docx: { name: 'Word 文档', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', parser: 'docx' },

  csv: { name: 'CSV 表格', mime: 'text/csv', parser: 'csv' },

  json: { name: 'JSON 文件', mime: 'application/json', parser: 'json' },

  epub: { name: 'EPUB 电子书', mime: 'application/epub+zip', parser: 'epub' },
};

// Heading patterns tried in order. The first match wins per segment.
const HEADING_PATTERNS = [
  // Markdown ATX headings.
  { regex: /^(#{1,6})\s+(.+)$/m, level: (m) => m[1].length, text: (m) => m[2] },
  // Numeric (1. / 1.1 / 1.1.1 ...) — level = depth of dot chain.
  { regex: /^(\d+(?:\.\d+)*)[.、]\s*(.+)$/m, level: (m) => m[1].split('.').length, text: (m) => m[2] },
  // Chinese chapter markers (e.g. 第一章, 一、).
  { regex: /^(第?[一二三四五六七八九十百千]+[章节篇部])[、.\s]*(.*)$/m, level: () => 1, text: (m) => m[1] + (m[2] ? ' ' + m[2] : '') },
  // English Chapter/Section/Part numbering.
  { regex: /^(Chapter|Section|Part)\s+(\d+)[.:]\s*(.*)$/im, level: (m) => m[1].toLowerCase() === 'chapter' ? 1 : 2, text: (m) => `${m[1]} ${m[2]}${m[3] ? ': ' + m[3] : ''}` },
  // ALL CAPS line at least 11 chars long.
  { regex: /^([A-Z][A-Z\s]{10,})$/m, level: () => 1, text: (m) => m[1].trim() },
];

export function detectHeadings(segments) {
  const headings = [];

  // Parsers that read layout (PDF) mark headings themselves.
  if (segments.some((s) => s.heading)) {
    for (const segment of segments) {
      if (!segment.heading) continue;
      const text = segment.original?.trim() || '';
      headings.push({ segmentId: segment.id, level: segment.heading, text, original: text });
    }
    return headings;
  }

  for (const segment of segments) {
    const text = segment.original?.trim() || '';
    if (segment.hidden) continue;
    if (!text || text.length > 200) continue;  // headings shouldn't be paragraphs

    for (const pattern of HEADING_PATTERNS) {
      const match = text.match(pattern.regex);
      if (match) {
        headings.push({
          segmentId: segment.id,
          level: pattern.level(match),
          text: pattern.text(match),
          original: text,
        });
        break;
      }
    }
  }

  return headings;
}

export function buildOutlineTree(headings) {
  const tree = [];
  const stack = [{ level: 0, children: tree }];

  for (const heading of headings) {
    const node = {
      ...heading,
      children: [],
    };

    while (stack.length > 1 && stack[stack.length - 1].level >= heading.level) {
      stack.pop();
    }

    stack[stack.length - 1].children.push(node);
    stack.push(node);
  }

  return tree;
}

// Token estimate: CJK ≈ 2 tokens/char, Latin ≈ 0.35 tokens/char (~4 chars/word, 1.3 tokens/word).
function estimateTokens(text) {
  if (!text) return 0;
  const chineseChars = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const otherChars = text.length - chineseChars;
  return Math.ceil(chineseChars * 2 + otherChars * 0.35);
}

export function detectLanguage(text) {
  if (!text) return 'unknown';
  return mainLanguage(text) || 'en';
}

export function shouldSkipSegment(text, filters = {}) {
  if (!text || !text.trim()) {
    return { skip: true, reason: _t('docParser.emptySegment', 'Empty segment') };
  }

  const trimmed = text.trim();

  if (filters.skipShort && trimmed.length < (filters.minLength || 10)) {
    return { skip: true, reason: _t('docParser.tooShort', 'Too short') };
  }

  // Nothing to translate without a letter: numbers, table figures, "(3)".
  if (filters.skipNumbers && !/\p{L}/u.test(trimmed)) {
    return { skip: true, reason: _t('docParser.numbersOnly', 'Numbers only') };
  }

  if (filters.skipCode && /^```[\s\S]*```$/.test(trimmed)) {
    return { skip: true, reason: _t('docParser.codeBlock', 'Code block') };
  }

  // Only what the scripts settle; parseDocument asks the stack about the rest.
  if (filters.skipTargetLang && filters.targetLang
      && judgeLanguage(trimmed, filters.targetLang, unsure).inTarget === true) {
    return { skip: true, reason: _t('docParser.alreadyTargetLang', 'Already in target language') };
  }

  if (filters.skipKeywords && filters.skipKeywords.length > 0) {
    for (const keyword of filters.skipKeywords) {
      if (trimmed.toLowerCase().includes(keyword.toLowerCase())) {
        return { skip: true, reason: _t('docParser.containsKeyword', 'Contains keyword') + `: ${keyword}` };
      }
    }
  }

  return { skip: false };
}

// Text the document does not show: listed, but neither translated nor given
// to a model until the user asks for it (showHidden).
function hiddenSegment(id, text, extra = {}) {
  return {
    id,
    original: text,
    translated: '',
    status: 'skipped',
    tokens: 0,
    isFiltered: true,
    hidden: true,
    filterReason: _t('docParser.hiddenText', 'Hidden text'),
    ...extra,
  };
}

// The hidden paragraph as one to translate like any other.
export function showHidden(segment) {
  const { isFiltered: _filtered, filterReason: _reason, ...rest } = segment;
  return { ...rest, status: 'pending', tokens: estimateTokens(segment.original) };
}

// Hidden and still left out.
export const isWithheld = (segment) => !!segment.hidden && segment.status === 'skipped';

// Formats split by splitIntoSegments, so under the paragraph filters.
const SEGMENTED_PARSERS = new Set(['text', 'pdf', 'docx', 'epub']);

// The target-language filter for paragraphs the scripts alone leave open (a
// language sharing the target's script): one batch through
// options.detectLanguages (stack-client, the stack's language detectors).
async function settleTargetLanguage(segments, { filters = {}, detectLanguages } = {}) {
  if (!filters.skipTargetLang || !filters.targetLang || !detectLanguages) return;
  const open = segments.filter((seg) => seg.status === 'pending'
    && judgeLanguage(seg.original, filters.targetLang, unsure).inTarget === null);
  if (!open.length) return;
  try {
    const judged = await detectLanguages(open.map((seg) => seg.original), filters.targetLang);
    open.forEach((seg, i) => {
      if (judged?.[i]?.inTarget !== true) return;
      Object.assign(seg, {
        status: 'skipped',
        tokens: 0,
        isFiltered: true,
        filterReason: _t('docParser.alreadyTargetLang', 'Already in target language'),
      });
    });
  } catch (e) {
    logger.warn('Target-language check failed, paragraphs kept:', e?.message);
  }
}

export function splitIntoSegments(text, options = {}) {
  const {
    maxCharsPerSegment = DEFAULT_SEGMENT_CHARS,
    filters = {},
  } = options;

  const segments = [];
  let segmentId = 0;

  const paragraphs = splitHidden(text.split(/\n\s*\n/).filter(p => p.trim()).map((para) => ({ text: para })));

  for (const { text: para, hidden } of paragraphs) {
    const trimmedPara = para.trim();

    if (hidden) {
      segments.push(hiddenSegment(segmentId++, trimmedPara));
      continue;
    }

    const skipCheck = shouldSkipSegment(trimmedPara, filters);

    if (skipCheck.skip) {
      segments.push({
        id: segmentId++,
        original: trimmedPara,
        translated: '',
        status: 'skipped',
        tokens: 0,
        isFiltered: true,
        filterReason: skipCheck.reason,
      });
      continue;
    }

    if (trimmedPara.length <= maxCharsPerSegment) {
      segments.push({
        id: segmentId++,
        original: trimmedPara,
        translated: '',
        status: 'pending',
        tokens: estimateTokens(trimmedPara),
      });
    } else {
      // Paragraph too long — split on sentence boundaries first.
      const sentences = splitBySentence(trimmedPara, maxCharsPerSegment);
      for (const sentence of sentences) {
        if (sentence.trim()) {
          segments.push({
            id: segmentId++,
            original: sentence.trim(),
            translated: '',
            status: 'pending',
            tokens: estimateTokens(sentence),
          });
        }
      }
    }
  }

  return segments;
}

function splitBySentence(text, maxChars) {
  const parts = splitSentences(text);

  const result = [];
  let current = '';

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];

    if (current.length + part.length <= maxChars) {
      current += part;
    } else {
      if (current.trim()) {
        result.push(current.trim());
      }
      current = part;
    }
  }

  if (current.trim()) {
    result.push(current.trim());
  }

  // Last-resort hard split for sentences that exceed maxChars on their own.
  const finalResult = [];
  for (const segment of result) {
    if (segment.length <= maxChars) {
      finalResult.push(segment);
    } else {
      for (let i = 0; i < segment.length; i += maxChars) {
        finalResult.push(segment.slice(i, i + maxChars));
      }
    }
  }

  return finalResult;
}

export function parseSRT(content) {
  const segments = [];
  const blocks = content.trim().split(/\n\s*\n/);

  // ids are sequential, not the file's cue numbers (kept in `index`).
  let id = 0;
  for (const block of blocks) {
    const lines = block.trim().split('\n');
    if (lines.length < 3) continue;

    const index = parseInt(lines[0]);
    const timecode = lines[1];
    const text = lines.slice(2).join('\n');

    if (!isNaN(index) && timecode.includes('-->')) {
      segments.push({
        id: id++,
        index,
        timecode,
        original: text,
        translated: '',
        status: 'pending',
        tokens: estimateTokens(text),
        type: 'subtitle',
      });
    }
  }

  return segments;
}

export function parseVTT(content) {
  const segments = [];
  const body = content.replace(/^WEBVTT[\s\S]*?\n\n/, '');
  const blocks = body.trim().split(/\n\s*\n/);

  let index = 0;
  for (const block of blocks) {
    const lines = block.trim().split('\n');
    if (lines.length < 2) continue;

    let timecodeIndex = 0;
    if (!lines[0].includes('-->')) {
      timecodeIndex = 1;
    }

    const timecode = lines[timecodeIndex];
    const text = lines.slice(timecodeIndex + 1).join('\n');

    if (timecode && timecode.includes('-->')) {
      segments.push({
        id: index,
        index: index + 1,
        timecode,
        original: text,
        translated: '',
        status: 'pending',
        tokens: estimateTokens(text),
        type: 'subtitle',
      });
      index++;
    }
  }

  return segments;
}

// Off-screen page renders for OCR and layout. 'print' needs no animation
// frames, so parsing keeps going while the window is minimized
// (docs/design/renderer.md §5).
const PARSE_RENDER_INTENT = 'print';

// Render a PDF page to canvas and feed it through the OCR chain. Returns
// null on failure so callers can distinguish "no text" from "failed".
async function ocrPdfPage(page, ocrRecognize) {
  try {
    // Clamp the scale; never scale up past 2.
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: clampedPdfScale(base.width, base.height) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport, intent: PARSE_RENDER_INTENT }).promise;
    const result = await ocrRecognize(canvas.toDataURL('image/png'));
    return result?.success && result.text ? result.text : null;
  } catch {
    return null;
  }
}

// Stray items (page number, watermark) still read as a scanned page;
// real text pages clear this easily.
const SCANNED_PAGE_MAX_CHARS = 20;

// PDF user-space box → [left, top, right, bottom] as fractions of the
// rendered page, the frame a page preview draws highlights in.
function unitBox(viewport, box) {
  if (!viewport || !box) return undefined;
  const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(box);
  const clamp = (v) => Math.round(Math.min(1, Math.max(0, v)) * 10000) / 10000;
  return [
    clamp(Math.min(x1, x2) / viewport.width), clamp(Math.min(y1, y2) / viewport.height),
    clamp(Math.max(x1, x2) / viewport.width), clamp(Math.max(y1, y2) / viewport.height),
  ];
}

// One paragraph → one segment unless it outgrows maxCharsPerSegment; every
// piece carries the paragraph's heading level, table-row mark and, for PDF,
// page locations (loc). Shared by the PDF, Word and EPUB parsers.
// Exported for tests.
export function segmentsFromParagraphs(paragraphs, viewports, { maxCharsPerSegment = DEFAULT_SEGMENT_CHARS, filters = {} } = {}) {
  const segments = [];
  let id = 0;
  for (const para of paragraphs) {
    const extra = {};
    if (para.parts) {
      extra.loc = para.parts.map((part) => {
        const box = unitBox(viewports?.get(part.page), part.box);
        return box ? { page: part.page, box } : { page: part.page };
      });
    }
    if (para.hidden) {
      segments.push(hiddenSegment(id++, para.text, extra));
      continue;
    }
    if (para.heading) extra.heading = para.heading;
    if (para.row) extra.row = true;
    // Short headings ("Methods") still get translated.
    const skipCheck = shouldSkipSegment(para.text, para.heading ? { ...filters, skipShort: false } : filters);
    if (skipCheck.skip) {
      segments.push({
        id: id++,
        original: para.text,
        translated: '',
        status: 'skipped',
        tokens: 0,
        isFiltered: true,
        filterReason: skipCheck.reason,
        ...extra,
      });
      continue;
    }
    const pieces = para.text.length <= maxCharsPerSegment
      ? [para.text]
      : splitBySentence(para.text, maxCharsPerSegment);
    for (const piece of pieces) {
      if (!piece.trim()) continue;
      segments.push({
        id: id++,
        original: piece.trim(),
        translated: '',
        status: 'pending',
        tokens: estimateTokens(piece),
        ...extra,
      });
    }
  }
  return segments;
}

// pdf.js document from a file's bytes. Shared by parsePDF and the document
// panel's page preview (components/DocumentTranslator/PagePreview.jsx).
export async function openPdf(file, password) {
  const pdfjsLib = await import('pdfjs-dist');

  // Prefer the local worker; fall back to main-thread parsing if the
  // URL can't be resolved (slower but always works).
  if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
    try {
      pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
        'pdfjs-dist/build/pdf.worker.min.mjs',
        import.meta.url
      ).toString();
    } catch {
      pdfjsLib.GlobalWorkerOptions.workerPort = null;
    }
  }

  // pdf.js takes ownership of the buffer, so every open reads a fresh one.
  const loadingTask = pdfjsLib.getDocument({
    data: await file.arrayBuffer(),
    password: password || undefined,
    isEvalSupported: false, // the page's security policy forbids it
  });
  return loadingTask.promise;
}

// Long side of the page image sent to the layout model; it resizes to
// 800 × 800 itself.
const LAYOUT_RENDER_EDGE = 1024;

// Layout blocks of one page: render it, hand it to the layout model (the
// OCR host, through options.layoutAnalyze), map the boxes back to PDF user
// space for pdf-text.js. null keeps the page on the rule-based path.
async function layoutPdfPage(page, layoutAnalyze) {
  const base = page.getViewport({ scale: 1 });
  const scale = clampedPdfScale(base.width, base.height, LAYOUT_RENDER_EDGE / Math.max(base.width, base.height));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  await page.render({ canvasContext: canvas.getContext('2d'), viewport, intent: PARSE_RENDER_INTENT }).promise;
  const result = await layoutAnalyze(canvas.toDataURL('image/png'));
  if (!result?.success || !Array.isArray(result.blocks)) return null;
  return result.blocks.map((block) => {
    const [x0, y0] = base.convertToPdfPoint(block.box[0] * base.width, block.box[1] * base.height);
    const [x1, y1] = base.convertToPdfPoint(block.box[2] * base.width, block.box[3] * base.height);
    return {
      label: block.label,
      order: block.order,
      box: [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)],
    };
  });
}

// Puts each page's hidden text after the last paragraph that starts on or
// before that page.
function withHiddenPages(paragraphs, unseen) {
  const out = [...paragraphs];
  for (const [page, { hidden }] of unseen) {
    const found = buildParagraphs([{ page, layout: hidden }]).map(({ text, parts }) => ({ text, parts, hidden: true }));
    let at = out.length;
    while (at > 0 && out[at - 1].parts[0].page > page) at--;
    out.splice(at, 0, ...found);
  }
  return out;
}

// A page whose layer is most of its text is a scan; on any other page text
// behind a picture is odd enough to be read every time.
const SCAN_SHARE = 0.5;
const MAX_LAYER_READS = 20;

// Reads the pictures behind text layers and moves what they do not show from
// the page's shown text to its hidden text. readLocally: OCR on this machine
// only, nobody asked for these pages to be read. Returns whether OCR's text
// replaced a page's own.
async function checkLayers(pdf, { pages, seenByPage, unseen, readLocally, onProgress }) {
  const layered = pages.filter((entry) => entry.layout && seenByPage.get(entry.page)?.layer.length)
    .map((entry) => ({ entry, page: entry.page, seen: seenByPage.get(entry.page) }))
    .map((p) => ({ ...p, text: p.seen.layer.map((item) => item.str).join(' ') }));
  const odd = layered.filter(({ seen }) => seen.layer.length < seen.shown.length * SCAN_SHARE).map((p) => p.page);
  const chosen = [...new Set([...odd, ...pagesToRead(layered, mentionsAi)])].slice(0, MAX_LAYER_READS);
  let replacedAny = false;
  for (const number of chosen) {
    onProgress?.({ page: number, total: pdf.numPages, ocr: true });
    const page = await pdf.getPage(number);
    const read = await ocrPdfPage(page, readLocally);
    const { entry, seen } = layered.find((p) => p.page === number);
    const verdict = read && compareLayer(seen.layer, read);
    if (!verdict?.foreign.length) continue;
    const foreign = new Set(verdict.foreign);
    const shown = seen.shown.filter((item) => !foreign.has(item));
    const hidden = [...seen.hidden, ...verdict.foreign];
    unseen.set(number, { layout: unseen.get(number)?.layout || entry.layout, hidden: readPageLayout(hidden, page.view) });
    if (verdict.replaced) {
      delete entry.layout;
      delete entry.blocks;
      entry.text = read;
      replacedAny = true;
    } else {
      entry.layout = readPageLayout(shown, page.view);
    }
  }
  return replacedAny;
}

async function parsePDF(file, options = {}) {
  const { password, maxCharsPerSegment = DEFAULT_SEGMENT_CHARS, filters = {}, ocrRecognize, readLocally, onProgress } = options;
  let { layoutAnalyze } = options;

  const pdf = await openPdf(file, password);
  const numPages = pdf.numPages;

  const pages = [];
  const viewports = new Map();
  // page -> { layout, hidden }: its whole text layer, and what the page does not show.
  const unseen = new Map();
  const seenByPage = new Map();
  let anyInk = false;
  let usedOcr = false;
  let usedLayout = false;

  for (let i = 1; i <= numPages; i++) {
    onProgress?.({ page: i, total: numPages });
    const page = await pdf.getPage(i);
    const textContent = await page.getTextContent();
    const layout = readPageLayout(textContent.items, page.view);
    viewports.set(i, page.getViewport({ scale: 1 }));
    const seen = await inspectPage(page, textContent.items, { intent: PARSE_RENDER_INTENT, scaleFor: clampedPdfScale })
      .catch((e) => logger.warn(`Page ${i} could not be drawn, its text is taken as shown:`, e?.message));
    if (seen) seenByPage.set(i, seen);
    if (seen?.shown.length) anyInk = true;
    if (seen?.hidden.length) unseen.set(i, { layout, hidden: readPageLayout(seen.hidden, page.view) });
    const shownLayout = seen?.hidden.length ? readPageLayout(seen.shown, page.view) : layout;

    // Image-only or garbled text layer — render it and run the OCR chain.
    if ((layout.chars < SCANNED_PAGE_MAX_CHARS || isGarbledPage(layout)) && ocrRecognize) {
      onProgress?.({ page: i, total: numPages, ocr: true });
      const ocrText = await ocrPdfPage(page, ocrRecognize);
      if (ocrText?.trim()) {
        pages.push({ page: i, text: ocrText });
        usedOcr = true;
        continue;
      }
    }

    let blocks = null;
    if (layoutAnalyze) {
      onProgress?.({ page: i, total: numPages, layout: true });
      blocks = await layoutPdfPage(page, layoutAnalyze).catch(() => null);
      // A refusal (model gone, GPU switched off) holds for every page.
      if (!blocks) {
        logger.warn(`Layout analysis unavailable from page ${i}, rule-based paragraphs from here`);
        layoutAnalyze = null;
      }
    }
    if (blocks) usedLayout = true;
    pages.push(blocks ? { page: i, layout: shownLayout, blocks } : { page: i, layout: shownLayout });
  }

  // Not one word visible in the whole file says more about the drawing than
  // about the text.
  if (!anyInk) {
    for (const entry of pages) if (unseen.has(entry.page)) entry.layout = unseen.get(entry.page).layout;
    unseen.clear();
  } else if (readLocally && await checkLayers(pdf, { pages, seenByPage, unseen, readLocally, onProgress })) {
    usedOcr = true;
  }
  const paragraphs = withHiddenPages(buildParagraphs(pages), unseen);

  const segments = segmentsFromParagraphs(paragraphs, viewports, {
    maxCharsPerSegment,
    filters,
  });

  const result = {
    segments,
    pageCount: numPages,
    isPdf: true,
  };
  if (usedOcr) {
    result.usedOcr = true;
  }
  if (usedLayout) result.usedLayout = true;
  // Nothing extractable and OCR didn't save it — tell the user why the
  // document came back empty instead of showing "0 segments".
  if (segments.length === 0) {
    result.warning = 'scanned_no_ocr';
  }
  return result;
}

async function parseDOCX(file, options = {}) {
  const { maxCharsPerSegment = DEFAULT_SEGMENT_CHARS, filters = {} } = options;

  const mammoth = await import('mammoth');
  let arrayBuffer = await file.arrayBuffer();

  // Pre-check the zip's declared sizes before mammoth runs.
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(arrayBuffer);
  assertZipWithinDecompressedCap(zip);
  if (await markDocx(zip)) arrayBuffer = await zip.generateAsync({ type: 'arraybuffer' });

  // HTML keeps headings, lists and tables; images are dropped instead of
  // inlined as base64.
  // arrayBuffer feeds mammoth's browser build (the app), buffer its Node
  // build (unit tests).
  const result = await mammoth.convertToHtml({ arrayBuffer, buffer: arrayBuffer }, {
    convertImage: mammoth.images.imgElement(async () => ({ src: '' })),
  });
  const segments = segmentsFromParagraphs(splitHidden(htmlToParagraphs(result.value)), null, {
    maxCharsPerSegment,
    filters,
  });

  const warnings = result.messages
    .filter(m => m.type === 'warning')
    .map(m => m.message);

  return {
    segments,
    warnings,
  };
}

// Quote-aware single-line CSV field splitter (handles embedded commas and
// doubled quotes). Multi-line quoted cells are out of scope — rows are
// pre-split on newlines.
export function splitCSVLine(line) {
  const cells = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { current += '"'; i++; }
        else inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current);
  return cells;
}

async function parseCSV(file, options = {}) {
  const { filters = {} } = options;

  const text = await readAsText(file);
  const lines = text.split('\n');
  const segments = [];
  let segmentId = 0;

  // Skip the header row if line 0 looks like comma-delimited.
  const startLine = lines[0]?.includes(',') ? 1 : 0;

  for (let i = startLine; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    // Extracts text-bearing cells joined with " | ".
    const cells = splitCSVLine(line).map(c => c.trim());
    const textContent = cells.filter(c => c.length > 5 && !/^\d+$/.test(c)).join(' | ');

    if (textContent && textContent.length >= (filters.minLength || 5)) {
      segments.push({
        id: segmentId++,
        original: textContent,
        translated: '',
        status: 'pending',
        tokens: estimateTokens(textContent),
      });
    }
  }

  return { segments };
}

// Extracts string leaves from arbitrary JSON, skipping URLs/dates/UUIDs.
async function parseJSON(file, options = {}) {
  const { filters = {} } = options;

  const text = await readAsText(file);
  const data = JSON.parse(text);
  const segments = [];
  let segmentId = 0;

  function extractStrings(obj) {
    if (typeof obj === 'string' && obj.length >= (filters.minLength || 5)) {
      if (!/^(https?:\/\/|[\dT:Z-]+$|[a-f0-9-]{36}$)/i.test(obj)) {
        segments.push({
          id: segmentId++,
          original: obj,
          translated: '',
          status: 'pending',
          tokens: estimateTokens(obj),
        });
      }
    } else if (Array.isArray(obj)) {
      obj.forEach(item => extractStrings(item));
    } else if (obj && typeof obj === 'object') {
      Object.values(obj).forEach(value => extractStrings(value));
    }
  }

  extractStrings(data);

  return { segments };
}

// The style sheets an EPUB page links to, as one text.
async function linkedStyles(zip, pagePath, content) {
  const sheets = [];
  for (const [tag] of content.matchAll(/<link\b[^>]*>/gi)) {
    const href = /stylesheet/i.test(tag) && tag.match(/\bhref=["']([^"']+)["']/i)?.[1];
    if (!href) continue;
    const { pathname } = new URL(href, `file:///${pagePath}`);
    sheets.push(await zip.file(decodeURIComponent(pathname.slice(1)))?.async('text') || '');
  }
  return sheets.join('\n');
}

// EPUB is a ZIP of (X)HTML — we follow container.xml → OPF → spine.
async function parseEPUB(file, options = {}) {
  const { maxCharsPerSegment = DEFAULT_SEGMENT_CHARS, filters = {} } = options;

  const JSZip = (await import('jszip')).default;
  const arrayBuffer = await file.arrayBuffer();
  const zip = await JSZip.loadAsync(arrayBuffer);
  assertZipWithinDecompressedCap(zip);

  const containerXml = await zip.file('META-INF/container.xml')?.async('text');
  if (!containerXml) {
    throw new Error(_t('docParser.epubNoContainer', 'Invalid EPUB: missing container.xml'));
  }

  const rootfileMatch = containerXml.match(/full-path="([^"]+)"/);
  if (!rootfileMatch) {
    throw new Error(_t('docParser.epubNoRootfile', 'Invalid EPUB: rootfile not found'));
  }

  const rootfilePath = rootfileMatch[1];
  const rootfileDir = rootfilePath.substring(0, rootfilePath.lastIndexOf('/') + 1);

  const opfContent = await zip.file(rootfilePath)?.async('text');
  if (!opfContent) {
    throw new Error(_t('docParser.epubNoOpf', 'Invalid EPUB: OPF file not found'));
  }

  const titleMatch = opfContent.match(/<dc:title[^>]*>([^<]+)<\/dc:title>/i);
  const title = titleMatch ? titleMatch[1].trim() : file.name.replace(/\.epub$/i, '');

  const spineMatch = opfContent.match(/<spine[^>]*>([\s\S]*?)<\/spine>/i);
  const itemrefMatches = spineMatch ? spineMatch[1].matchAll(/idref="([^"]+)"/g) : [];
  const spineIds = [...itemrefMatches].map(m => m[1]);

  const manifestMatch = opfContent.match(/<manifest[^>]*>([\s\S]*?)<\/manifest>/i);
  const itemTags = manifestMatch ? (manifestMatch[1].match(/<item\b[^>]*>/gi) || []) : [];

  // Attribute order varies between EPUB generators.
  const manifest = {};
  for (const tag of itemTags) {
    const id = tag.match(/\bid="([^"]+)"/i)?.[1];
    const href = tag.match(/\bhref="([^"]+)"/i)?.[1];
    if (id && href) manifest[id] = href;
  }

  const paragraphs = [];
  let totalChars = 0;
  let chapterCount = 0;

  for (const id of spineIds) {
    const href = manifest[id];
    if (!href) continue;

    if (!/\.(x?html?|xml)$/i.test(href)) continue;

    const filePath = rootfileDir + decodeURIComponent(href);
    const content = await zip.file(filePath)?.async('text');

    if (content) {
      chapterCount++;
      // Runtime backstop against forged declared sizes.
      totalChars += content.length;
      if (totalChars > MAX_DECOMPRESSED_SIZE_BYTES) {
        throw new Error(_t('docParser.tooLargeDecompressed',
          'File content is too large after decompression'));
      }
      const css = await linkedStyles(zip, filePath, content);
      paragraphs.push(...splitHidden(htmlToParagraphs(content, (doc) => markHtml(doc, css))));
    }
  }

  if (!paragraphs.length) {
    throw new Error(_t('docParser.epubNoContent', 'No translatable text found in EPUB'));
  }

  const segments = segmentsFromParagraphs(paragraphs, null, {
    maxCharsPerSegment,
    filters,
  });

  return {
    segments,
    title,
    chapterCount,
  };
}

export async function parseDocument(file, options = {}) {
  const ext = file.name.split('.').pop().toLowerCase();
  const format = SUPPORTED_FORMATS[ext];

  if (!format) {
    // Tagged as a user mistake for the log.
    const err = new Error(_t('docParser.unsupportedFormat', 'Unsupported file format') + `: .${ext}`);
    err.code = 'UNSUPPORTED_FORMAT';
    throw err;
  }

  // Size check before arrayBuffer.
  if (file.size > MAX_FILE_SIZE) {
    return {
      success: false,
      error: _t('documentTranslator.notify.fileTooLarge', `File too large (max ${MAX_FILE_SIZE_LABEL})`),
    };
  }

  try {
    let content;
    let segments;
    const extra = {};

    switch (format.parser) {
      case 'text':
        content = await readAsText(file);
        segments = splitIntoSegments(/^(md|markdown)$/.test(ext) ? markMarkdown(content) : content, options);
        break;

      case 'srt':
        content = await readAsText(file);
        segments = parseSRT(content);
        break;

      case 'vtt':
        content = await readAsText(file);
        segments = parseVTT(content);
        break;

      case 'pdf': {
        const pdfResult = await parsePDF(file, options);
        segments = pdfResult.segments;
        extra.pageCount = pdfResult.pageCount;
        extra.isPdf = true;
        if (pdfResult.usedOcr) extra.usedOcr = true;
        if (pdfResult.usedLayout) extra.usedLayout = true;
        if (pdfResult.warning === 'scanned_no_ocr') {
          extra.isScanned = true;
          extra.warning = 'scanned_no_ocr';
        }
        break;
      }

      case 'docx': {
        const docxResult = await parseDOCX(file, options);
        segments = docxResult.segments;
        if (docxResult.warnings?.length > 0) {
          extra.warnings = docxResult.warnings;
        }
        break;
      }

      case 'csv': {
        const csvResult = await parseCSV(file, options);
        segments = csvResult.segments;
        break;
      }

      case 'json': {
        const jsonResult = await parseJSON(file, options);
        segments = jsonResult.segments;
        break;
      }

      case 'epub': {
        const epubResult = await parseEPUB(file, options);
        segments = epubResult.segments;
        extra.title = epubResult.title;
        extra.chapterCount = epubResult.chapterCount;
        break;
      }

      default:
        throw new Error(_t('docParser.unimplementedParser', 'Unimplemented parser') + ': ' + format.parser);
    }

    for (const segment of segments) segment.original = stripInvisible(segment.original);
    segments = segments.filter((segment) => segment.original.trim());

    if (SEGMENTED_PARSERS.has(format.parser)) {
      await settleTargetLanguage(segments, options);
    }

    const headings = detectHeadings(segments);
    const outline = buildOutlineTree(headings);

    const stats = calculateStats(segments);

    return {
      success: true,
      filename: file.name,
      format: ext,
      formatName: format.name,
      segments,
      stats,
      outline,
      headings,
      ...extra,
    };
  } catch (error) {
    // Say which file and which stage (a pdf.js rejection can carry no message).
    logger.error(
      `Parse failed: ${file?.name || 'unknown file'} (${ext || 'no extension'}, `
      + `${file?.size ?? '?'} bytes, name=${error?.name || 'Error'})`,
      error
    );

    if (error.message?.includes('password') ||
        error.name === 'PasswordException' ||
        error.message?.includes('Incorrect Password')) {
      return {
        success: false,
        needPassword: true,
        message: _t('docParser.passwordRequired', 'File requires a password'),
      };
    }

    return {
      success: false,
      error: error.message,
    };
  }
}

// Decode by evidence: BOM first, then UTF-8 unless GBK produces strictly
// fewer replacement chars.
async function readAsText(file) {
  let buffer;
  try {
    buffer = await file.arrayBuffer();
  } catch {
    throw new Error(_t('docParser.readFailed', 'Failed to read file'));
  }
  const bytes = new Uint8Array(buffer);

  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(buffer);

  const utf8 = new TextDecoder('utf-8').decode(buffer);
  const utf8Bad = (utf8.match(/�/g) || []).length;
  if (utf8Bad === 0) return utf8;

  try {
    const gbk = new TextDecoder('gbk').decode(buffer);
    const gbkBad = (gbk.match(/�/g) || []).length;
    if (gbkBad < utf8Bad) return gbk;
  } catch { /* decoder unavailable */ }
  return utf8;
}

function calculateStats(segments) {
  const total = segments.length;
  const pending = segments.filter(s => s.status === 'pending').length;
  const skipped = segments.filter(s => s.status === 'skipped').length;
  const totalChars = segments.reduce((sum, s) => sum + (s.original?.length || 0), 0);
  const totalTokens = segments.reduce((sum, s) => sum + (s.tokens || 0), 0);

  return {
    total,
    pending,
    skipped,
    totalChars,
    totalTokens,
    estimatedTime: Math.ceil(pending * 1.5),
  };
}

function batchSegments(segments, options = {}) {
  const {
    maxTokensPerBatch = 2000,
    maxSegmentsPerBatch = 5,
    separator = '\n[SEP]\n',
  } = options;

  const batches = [];
  let currentBatch = [];
  let currentTokens = 0;

  for (const segment of segments) {
    if (segment.status !== 'pending') continue;

    const canAdd =
      currentBatch.length < maxSegmentsPerBatch &&
      currentTokens + segment.tokens <= maxTokensPerBatch;

    if (canAdd) {
      currentBatch.push(segment);
      currentTokens += segment.tokens;
    } else {
      if (currentBatch.length > 0) {
        batches.push({
          segments: currentBatch,
          tokens: currentTokens,
          text: currentBatch.map(s => s.original).join(separator),
        });
      }
      currentBatch = [segment];
      currentTokens = segment.tokens;
    }
  }

  if (currentBatch.length > 0) {
    batches.push({
      segments: currentBatch,
      tokens: currentTokens,
      text: currentBatch.map(s => s.original).join(separator),
    });
  }

  return batches;
}

// Headings and table rows stay in every export even when the filters skipped
// them (already target language, figures only): they carry the structure.
function keepInExport(segment, includeSkipped) {
  return includeSkipped || segment.status !== 'skipped' || !!segment.heading || !!segment.row;
}

// Consecutive table rows become one table block; the rest stay one block per
// segment. Feeds the Markdown, Word and print exporters.
function exportBlocks(segments, includeSkipped) {
  const blocks = [];
  for (const segment of segments) {
    if (!keepInExport(segment, includeSkipped)) continue;
    const last = blocks[blocks.length - 1];
    if (segment.row && last?.type === 'table') last.rows.push(segment);
    else if (segment.row) blocks.push({ type: 'table', rows: [segment] });
    else blocks.push({ type: segment.heading ? 'heading' : 'text', segment });
  }
  return blocks;
}

function splitCells(text) {
  return (text || '').split(/\s*[|｜]\s*/).map((cell) => cell.trim());
}

// The translated cells lined up with the original ones: one for one, or, when
// the model left the empty cells out, one per filled cell with the empty ones
// kept empty; null when they do not pair up.
function pairCells(cells, translated) {
  if (!translated) return null;
  if (translated.length === cells.length) return translated;
  if (translated.length !== cells.filter(Boolean).length) return null;
  let next = 0;
  return cells.map((cell) => (cell ? translated[next++] : ''));
}

// Bilingual Markdown: headings as #, table rows as a table (original over
// translation in each cell), paragraphs as quoted original + translation.
// Text for a Markdown file with nothing in it that a viewer loads by itself:
// an image, or a tag that carries an address. A translation could hold one
// made up on the way, with the document's own words in the address
// (docs/design/renderer.md §5). Links stay, they wait for a click.
const LOADS = /<(?=[a-z][\w:-]*[\s/]+[^>\s]|(?:style|script|link|svg|base|meta)\b)/gi;
const inertMarkdown = (text) => (text || '').replace(/!\[/g, '!\\[').replace(LOADS, '&lt;');

function exportMarkdown(source, includeSkipped) {
  const segments = source.map((s) => ({ ...s, original: inertMarkdown(s.original), translated: inertMarkdown(s.translated) }));
  const out = [];
  const oneLine = (text) => (text || '').replace(/\s*\n\s*/g, ' ');
  for (const block of exportBlocks(segments, includeSkipped)) {
    if (block.type === 'table') {
      out.push(markdownTable(block.rows, oneLine));
      continue;
    }
    const { original = '', translated = '', heading } = block.segment;
    if (block.type === 'heading') {
      out.push(`${'#'.repeat(Math.min(6, heading))} ${oneLine(translated || original)}`);
      if (translated) out.push(`*${oneLine(original)}*`);
      continue;
    }
    out.push(original.split('\n').map((line) => `> ${line}`).join('\n'));
    if (translated) out.push(translated);
  }
  return out.join('\n\n') + '\n';
}

function markdownTable(rows, oneLine) {
  const lines = [];
  let width = 0;
  for (const row of rows) {
    const cells = splitCells(row.original).map(oneLine);
    const paired = pairCells(cells, row.translated ? splitCells(row.translated).map(oneLine) : null);
    if (paired) {
      lines.push(cells.map((cell, i) => (cell ? `${cell}<br>${paired[i]}` : '')));
    } else {
      lines.push(cells);
      if (row.translated) lines.push([oneLine(row.translated)]);
    }
    width = Math.max(width, cells.length);
  }
  const render = (cells) => `| ${[...cells, ...Array(width - cells.length).fill('')].join(' | ')} |`;
  return [render(lines[0]), render(Array(width).fill('---')), ...lines.slice(1).map(render)].join('\n');
}

export function exportBilingual(segments, options = {}) {
  const {
    style = 'below',
    format = 'txt',
    includeSkipped = false,
  } = options;

  if (format === 'md') return exportMarkdown(segments, includeSkipped);

  let output = '';

  for (const segment of segments) {
    if (!keepInExport(segment, includeSkipped)) continue;

    const original = segment.original || '';
    const translated = segment.translated || '';

    switch (style) {
      case 'below':
        output += original + '\n';
        if (translated) {
          output += translated + '\n';
        }
        output += '\n';
        break;

      case 'side-by-side':
        output += `| ${original.replace(/\|/g, '\\|').replace(/\n/g, ' ')} | ${translated.replace(/\|/g, '\\|').replace(/\n/g, ' ')} |\n`;
        break;
    }
  }

  if (style === 'side-by-side') {
    output = '| 原文 | 译文 |\n|------|------|\n' + output;
  }

  return output;
}

export function exportTranslatedOnly(segments, options = {}) {
  const { includeSkipped = false } = options;

  return segments
    .filter(s => keepInExport(s, includeSkipped))
    .map(s => s.translated || s.original)
    .join('\n\n');
}

// Timecodes are kept verbatim from the source file; SRT / VTT export
// converts the millisecond separator and pads the hour field.
export function toSRTTimecode(timecode) {
  return timecode.replace(/(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{3})/g, (_, h, m, s, ms) =>
    `${(h || '0').padStart(2, '0')}:${m}:${s},${ms}`);
}

export function toVTTTimecode(timecode) {
  return timecode.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
}

export function exportSRT(segments) {
  // Renumbered sequentially — source cue numbers may restart or duplicate.
  return segments
    .filter(s => s.type === 'subtitle')
    .map((s, i) => `${i + 1}\n${toSRTTimecode(s.timecode)}\n${s.translated || s.original}`)
    .join('\n\n');
}

export function exportVTT(segments) {
  const body = segments
    .filter(s => s.type === 'subtitle')
    .map(s => `${toVTTTimecode(s.timecode)}\n${s.translated || s.original}`)
    .join('\n\n');

  return `WEBVTT\n\n${body}`;
}

// Body of the print export: parser headings become
// <h2>–<h6> under the document title, consecutive table rows one <table>,
// other segments a bilingual pair or a single paragraph.
function htmlBody(segments, style, includeSkipped) {
  // Multi-line text (subtitles) collapses in HTML without explicit breaks.
  const html = (text) => escapeHtml(text || '').replace(/\n/g, '<br>');
  let content = '';
  for (const block of exportBlocks(segments, includeSkipped)) {
    if (block.type === 'table') {
      content += htmlTable(block.rows, style, html);
      continue;
    }
    const original = html(block.segment.original);
    const translated = html(block.segment.translated);
    if (block.type === 'heading') {
      const tag = `h${Math.min(6, block.segment.heading + 1)}`;
      const shown = style === 'bilingual' || style === 'translated-only' ? translated || original : original;
      content += `<${tag}>${shown}</${tag}>`;
      if (style === 'bilingual' && translated) content += `<p class="heading-original">${original}</p>`;
    } else if (style === 'bilingual') {
      content += `<div class="segment"><p class="original">${original}</p>${translated ? `<p class="translated">${translated}</p>` : ''}</div>`;
    } else if (style === 'translated-only') {
      content += `<p class="text">${translated || original}</p>`;
    } else {
      content += `<p class="text">${original}</p>`;
    }
  }
  return content;
}

// The rows of one table for the Word and print exports, each { cells } of
// { original?, text } or { wide }. Cells pair up when the translation kept the
// " | " separators; otherwise the row shows its source cells and the
// translation in one full-width cell.
function tableRows(rows, style) {
  const width = Math.max(...rows.map((row) => splitCells(row.original).length));
  const pad = (cells) => ({ cells: [...cells, ...Array(width - cells.length).fill({ text: '' })] });
  const plain = (texts) => pad(texts.map((text) => ({ text })));
  return rows.flatMap((row) => {
    const cells = splitCells(row.original);
    const paired = pairCells(cells, row.translated ? splitCells(row.translated) : null);
    if (style === 'bilingual' && paired) {
      return [pad(cells.map((cell, i) => (cell ? { original: cell, text: paired[i] } : { text: '' })))];
    }
    if (style === 'translated-only' && paired) return [plain(paired)];
    if (style === 'translated-only' && row.translated) return [{ wide: row.translated }];
    return style === 'bilingual' && row.translated ? [plain(cells), { wide: row.translated }] : [plain(cells)];
  });
}

function htmlTable(rows, style, html) {
  const shown = tableRows(rows, style);
  const width = shown.find((row) => row.cells)?.cells.length || 1;
  const td = ({ original, text }) =>
    `<td>${original ? `<span class="cell-original">${html(original)}</span><br>` : ''}${html(text)}</td>`;
  const body = shown.map((row) => (row.cells
    ? `<tr>${row.cells.map(td).join('')}</tr>`
    : `<tr><td colspan="${width}">${html(row.wide)}</td></tr>`));
  return `<table>${body.join('')}</table>`;
}

// Exports a .docx as bytes. Same structure as the print export; the styles are
// in docx-writer.js.
export async function exportDOCX(segments, options = {}) {
  const {
    style = 'bilingual',
    title = _t('documentTranslator.defaultDocTitle', '翻译文档'),
    includeSkipped = false,
  } = options;

  const now = new Date();
  const body = [
    paragraph('Heading1', run(title)),
    paragraph('ExportInfo', run(`${_t('documentTranslator.exportedAt', 'Exported')}: ${now.toLocaleString(i18n.language)}`)),
  ];
  for (const block of exportBlocks(segments, includeSkipped)) {
    if (block.type === 'table') {
      body.push(docxTable(block.rows, style));
      continue;
    }
    const { original, translated, heading } = block.segment;
    if (block.type === 'heading') {
      body.push(paragraph(`Heading${Math.min(6, heading + 1)}`, run(translated || original)));
      if (style === 'bilingual' && translated) body.push(paragraph('HeadingOriginal', run(original)));
    } else if (style === 'bilingual') {
      body.push(paragraph('Original', run(original)));
      if (translated) body.push(paragraph('Translation', run(translated)));
    } else {
      body.push(paragraph('Text', run(translated || original)));
    }
  }
  return packDocx(body.join(''), { title, created: now });
}

function docxTable(rows, style) {
  const cell = ({ original, text }) =>
    (original ? paragraph('Cell', run(original, 'CellOriginal')) : '') + paragraph('Cell', run(text));
  return table(tableRows(rows, style).map((row) => (row.cells
    ? row.cells.map(cell)
    : paragraph('Cell', run(row.wide)))));
}

// Exports an HTML document for the browser print-to-PDF flow.
export function exportPDFHTML(segments, options = {}) {
  const {
    style = 'bilingual',
    title = _t('documentTranslator.defaultDocTitle', '翻译文档'),
    includeSkipped = false,
  } = options;

  const now = new Date().toLocaleString('zh-CN');

  const content = htmlBody(segments, style, includeSkipped);

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <title>${escapeHtml(title)}</title>
  <style>
    @page {
      margin: 2cm;
      size: A4;
    }
    body {
      font-family: "Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", sans-serif;
      font-size: 12pt;
      line-height: 1.8;
      color: #333;
      max-width: 800px;
      margin: 0 auto;
      padding: 20px;
    }
    h1 {
      text-align: center;
      font-size: 24pt;
      margin-bottom: 10px;
      color: #1a1a1a;
    }
    .meta {
      text-align: center;
      color: #666;
      font-size: 10pt;
      margin-bottom: 30px;
      padding-bottom: 20px;
      border-bottom: 1px solid #ddd;
    }
    .segment {
      margin-bottom: 24px;
      page-break-inside: avoid;
    }
    .original {
      color: #666;
      font-size: 11pt;
      margin-bottom: 8px;
      padding-left: 12px;
      border-left: 3px solid #ddd;
    }
    .translated {
      color: #1a1a1a;
      font-size: 12pt;
    }
    .text {
      margin-bottom: 16px;
    }
    .heading-original {
      color: #666;
      font-size: 10pt;
      margin-top: -6px;
      margin-bottom: 12px;
    }
    table {
      border-collapse: collapse;
      margin: 12px 0 24px;
      font-size: 10.5pt;
    }
    td {
      border: 1px solid #bbb;
      padding: 4px 8px;
      vertical-align: top;
    }
    .cell-original {
      color: #666;
    }
    @media print {
      body { padding: 0; }
      .segment { page-break-inside: avoid; }
      tr { page-break-inside: avoid; }
    }
  </style>
</head>
<body>
  <h1>${escapeHtml(title)}</h1>
  <div class="meta">导出时间: ${now}</div>
  ${content}
</body>
</html>`;
}

function escapeHtml(text) {
  const map = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;',
  };
  return text.replace(/[&<>"']/g, m => map[m]);
}

export default {
  SUPPORTED_FORMATS,
  parseDocument,
  parsePDF,
  parseDOCX,
  parseCSV,
  parseJSON,
  parseEPUB,
  splitIntoSegments,
  batchSegments,
  estimateTokens,
  detectLanguage,
  detectHeadings,
  buildOutlineTree,
  shouldSkipSegment,
  exportBilingual,
  exportTranslatedOnly,
  exportSRT,
  exportVTT,
  exportDOCX,
  exportPDFHTML,
};
