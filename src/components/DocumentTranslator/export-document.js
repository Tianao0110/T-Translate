// What each entry of the export menu (ExportMenu.jsx) writes, and the save
// dialog it goes through.

import {
  exportBilingual, exportTranslatedOnly, exportSRT, exportVTT, exportDOCX, exportPDFHTML,
} from '../../document/document-parser.js';

const TEXT = { ext: 'txt', filter: 'Text' };
const WORD = { ext: 'docx', filter: 'Word Document' };
const PRINT = { ext: 'html', filter: 'HTML (Print to PDF)' };

const EXPORTS = {
  'bilingual-txt': { ...TEXT, suffix: 'bilingual', write: (segs) => exportBilingual(segs, { style: 'below' }) },
  'bilingual-md': { ext: 'md', filter: 'Markdown', suffix: 'bilingual', write: (segs) => exportBilingual(segs, { style: 'below', format: 'md' }) },
  'translated-only': { ...TEXT, suffix: 'translatedOnly', write: (segs) => exportTranslatedOnly(segs) },
  'srt': { ext: 'srt', filter: 'SRT Subtitle', write: (segs) => exportSRT(segs) },
  'vtt': { ext: 'vtt', filter: 'VTT Subtitle', write: (segs) => exportVTT(segs) },
  'docx': { ...WORD, suffix: 'bilingual', write: (segs, title) => exportDOCX(segs, { style: 'bilingual', title }) },
  'docx-translated': { ...WORD, suffix: 'translatedOnly', write: (segs, title) => exportDOCX(segs, { style: 'translated-only', title }) },
  'pdf': { ...PRINT, suffix: 'bilingual', write: (segs, title) => exportPDFHTML(segs, { style: 'bilingual', title }) },
  'pdf-translated': { ...PRINT, suffix: 'translatedOnly', write: (segs, title) => exportPDFHTML(segs, { style: 'translated-only', title }) },
};

// Resolves to whether a file was written (false: the dialog was canceled);
// throws when writing failed.
export async function exportDocument(type, { segments, filename, t }) {
  const { ext, filter, suffix, write } = EXPORTS[type];
  const data = await write(segments, filename || t('documentTranslator.defaultDocTitle'));
  const base = filename?.replace(/\.[^.]+$/, '') || 'translated';
  const name = `${base}${suffix ? t(`documentTranslator.fileSuffix.${suffix}`) : '_translated'}.${ext}`;

  const saveFile = window.electron?.dialog?.saveFile;
  if (saveFile) {
    const result = await saveFile({
      defaultPath: name,
      filters: [
        { name: filter, extensions: [ext] },
        { name: 'All Files', extensions: ['*'] },
      ],
      data,
      encoding: 'utf8',
    });
    if (!result.success && !result.canceled) throw new Error(result.error || 'Save failed');
    return !!result.success;
  }

  // Without the preload bridge: a plain browser download.
  const url = URL.createObjectURL(new Blob([data], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
  return true;
}
