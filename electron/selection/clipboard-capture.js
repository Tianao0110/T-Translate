// Selected-text capture over the clipboard: one mutex, a snapshot / restore
// around the synthetic Ctrl+C, and a short success cache.
// Why each exists: docs/design/selection.md §3.

const { clipboardIO, hasFileFormat, TEXT } = require('../platform/clipboard-io');
const { createSerial } = require('../platform/serial');
const { simulateCtrlC } = require('../platform/native-helper');
const logger = require('../platform/logger')('ClipboardCapture');
const { normalizeCapturedText } = require('./captured-text');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const POLL_MS = 50;
const CACHE_TTL = 500;

// `io` and `copy` are injected for tests.
function createClipboardCapture({ io, copy }) {
  // Mutex: captures run strictly one at a time, each through its restore.
  const serial = createSerial();

  // Success cache: a capture that landed within CACHE_TTL is reused.
  let lastText = null;
  let lastTextAt = 0;

  async function restore(snap) {
    try {
      await io.restore(snap);
    } catch (e) {
      logger.warn('restore failed:', e.message);
    }
  }

  // Polls until the copy lands: text, or a file format (Explorer selections).
  // The formats are read before the restore.
  async function waitForCopy(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let formats = [];
    while (Date.now() < deadline) {
      await sleep(POLL_MS);
      const text = await io.readText();
      formats = await io.formats();
      if ((text && text.trim()) || hasFileFormat(formats)) return { text, formats };
    }
    return { text: '', formats };
  }

  async function run({ isComplexApp = false } = {}) {
    if (lastText && Date.now() - lastTextAt < CACHE_TTL) {
      logger.debug('Reusing cached capture');
      return { text: lastText, formats: [], fromCache: true };
    }

    let snap;
    try {
      snap = await io.snapshot();
    } catch (e) {
      // Nothing is cleared that could not be put back.
      logger.warn('snapshot failed, clipboard left alone:', e.message);
      return { text: null, formats: [] };
    }

    // Copied files are never put at risk: no probe.
    if (hasFileFormat(snap.formats) && !snap.content[TEXT]) {
      return { text: null, formats: snap.formats, fileClipboard: true };
    }

    let landed;
    try {
      await io.clear();
      copy();
      landed = await waitForCopy(isComplexApp ? 1000 : 800);
    } catch (e) {
      logger.error('capture failed:', e);
      return { text: null, formats: [] };
    } finally {
      await restore(snap);
    }

    const { formats } = landed;
    if (!landed.text || !landed.text.trim()) return { text: null, formats };
    lastText = normalizeCapturedText(landed.text.trim());
    lastTextAt = Date.now();
    return { text: lastText, formats };
  }

  // Captures the selected text via a clipboard round-trip, serialized against
  // every other capture, clipboard restored. isComplexApp extends the deadline.
  // Returns { text, formats, fileClipboard?, fromCache? }; fileClipboard means
  // the clipboard held files and no probe ran.
  const captureSelectedText = (options) => serial(() => run(options));

  // Called on each fresh mousedown: a cache never crosses two gestures.
  function invalidateCache() {
    lastText = null;
    lastTextAt = 0;
  }

  // Detection wrapper for the mouseup probe; fileClipboard reads as undetermined.
  async function detectSelectionViaClipboard(options) {
    const res = await captureSelectedText(options);
    if (res.fileClipboard) return { hasSelection: null, text: '' };
    return { hasSelection: res.text ? true : false, text: res.text || '' };
  }

  return { captureSelectedText, detectSelectionViaClipboard, invalidateCache };
}

let shared = null;
function capture() {
  shared ??= createClipboardCapture({ io: clipboardIO(), copy: simulateCtrlC });
  return shared;
}

module.exports = {
  createClipboardCapture,
  captureSelectedText: (options) => capture().captureSelectedText(options),
  detectSelectionViaClipboard: (options) => capture().detectSelectionViaClipboard(options),
  invalidateCache: () => capture().invalidateCache(),
  hasFileFormat,
};
