// Where a document comes in: dropped, or picked from a dialog.

import { useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader, Upload } from 'lucide-react';
import { SUPPORTED_FORMATS } from '../../document/document-parser.js';

const EXTENSIONS = Object.keys(SUPPORTED_FORMATS).map((ext) => `.${ext}`);
const ACCEPT = EXTENSIONS.join(',');
const FORMAT_LIST = EXTENSIONS.join(', ');

const Dropzone = ({ isLoading, parseProgress, onFile }) => {
  const { t } = useTranslation();
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef(null);

  const drag = (over) => (e) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(over);
  };
  const handleDragOver = drag(true);
  const handleDragLeave = drag(false);
  const handleDrop = (e) => {
    drag(false)(e);
    const file = e.dataTransfer.files?.[0];
    if (file) onFile(file);
  };
  const handleSelect = (e) => {
    const file = e.target.files?.[0];
    if (file) onFile(file);
    e.target.value = null;
  };

  return (
    <div 
      className={`dt-dropzone ${dragOver ? 'drag-over' : ''}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onClick={() => fileInputRef.current?.click()}
    >
      {isLoading ? (
        <div className="loading-state">
          <Loader size={32} className="spinning" />
          <p>
            {parseProgress?.ocr
              ? t('documentTranslator.upload.ocrProgress', { page: parseProgress.page, total: parseProgress.total })
              : parseProgress?.layout
                ? t('documentTranslator.upload.layoutProgress', { page: parseProgress.page, total: parseProgress.total })
                : t('documentTranslator.upload.parsing')}
          </p>
        </div>
      ) : (
        <>
          <div className="dropzone-icon">
            <Upload size={32} />
          </div>
          <h3>{t('documentTranslator.upload.dropHere')}</h3>
          <p>{t('documentTranslator.upload.orClick')}</p>
          <p className="format-hint">{t('documentTranslator.upload.supported', { formats: FORMAT_LIST })}</p>
          <input
            ref={fileInputRef}
            type="file"
            accept={ACCEPT}
            onChange={handleSelect}
            style={{ display: 'none' }}
          />
        </>
      )}
    </div>
  );
};

export default Dropzone;
