// The hidden page of bench-guard.js: the app's own document parser in a real
// browser window, bundled by the bench.

import * as pdfjs from 'pdfjs-dist';
import { parseDocument } from '../../../src/document/document-parser.js';

const { ipcRenderer } = globalThis.require('electron');

globalThis.parse = async (name, base64, workerUrl) => {
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const started = performance.now();
  let reads = 0;
  const read = (image) => {
    reads += 1;
    return ipcRenderer.invoke('bench-ocr', image);
  };
  const result = await parseDocument(new File([bytes], name), { ocrRecognize: read, readLocally: read });
  return {
    error: result.success ? null : result.error || 'not read',
    ms: Math.round(performance.now() - started),
    reads,
    pages: result.pageCount || null,
    segments: (result.segments || []).map((s) => ({ text: s.original, hidden: !!s.hidden })),
  };
};
