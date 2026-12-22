// The export button and its menu; what each entry writes: export-document.js.

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, Download, FileDown, FileText } from 'lucide-react';

// onExport resolves to true once the file is saved.
const ExportMenu = ({ isSubtitle, onExport }) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const save = async (type) => {
    if (await onExport(type)) setOpen(false);
  };

  return (
    <div className="export-dropdown">
      <button 
        className="dt-btn"
        onClick={() => setOpen(!open)}
      >
        <Download size={16} />
        <span>{t('documentTranslator.actions.export')}</span>
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="export-menu">
          <div className="export-section-title">{t('documentTranslator.export.textFormat')}</div>
          <button onClick={() => save('bilingual-txt')}>
            <FileDown size={14} /> {t('documentTranslator.export.bilingualTxt')}
          </button>
          <button onClick={() => save('bilingual-md')}>
            <FileDown size={14} /> {t('documentTranslator.export.bilingualMd')}
          </button>
          <button onClick={() => save('translated-only')}>
            <FileDown size={14} /> {t('documentTranslator.export.translatedOnlyTxt')}
          </button>
          
          <div className="export-divider" />
          <div className="export-section-title">{t('documentTranslator.export.docFormat')}</div>
          <button onClick={() => save('docx')}>
            <FileText size={14} /> {t('documentTranslator.export.bilingualWord')}
          </button>
          <button onClick={() => save('docx-translated')}>
            <FileText size={14} /> {t('documentTranslator.export.translatedOnlyWord')}
          </button>
          <button onClick={() => save('pdf')}>
            <FileText size={14} /> {t('documentTranslator.export.bilingualPdf')}
          </button>
          <button onClick={() => save('pdf-translated')}>
            <FileText size={14} /> {t('documentTranslator.export.translatedOnlyPdf')}
          </button>
          
          {isSubtitle && (
            <>
              <div className="export-divider" />
              <div className="export-section-title">{t('documentTranslator.export.subtitleFormat')}</div>
              <button onClick={() => save('srt')}>
                <FileDown size={14} /> {t('documentTranslator.export.srtSubtitle')}
              </button>
              <button onClick={() => save('vtt')}>
                <FileDown size={14} /> {t('documentTranslator.export.vttSubtitle')}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
};

export default ExportMenu;
