// Says that the open document holds text its pages do not show, with the
// ways on: step through it, translate it after all, or put the notice away.

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EyeOff } from 'lucide-react';
import { isWithheld } from '../../document/document-parser.js';

// Keyed by document in index.jsx, so each file starts with the notice shown.
const HiddenNotice = ({ segments, onReveal, onTranslate }) => {
  const { t } = useTranslation();
  const [closed, setClosed] = useState(false);
  const [at, setAt] = useState(-1);
  const withheld = segments.filter(isWithheld);
  if (closed || !withheld.length) return null;

  const showNext = () => {
    const next = (at + 1) % withheld.length;
    setAt(next);
    onReveal(withheld[next].id);
  };

  return (
    <div className="dt-restore-banner">
      <div className="restore-info">
        <EyeOff size={16} />
        <span>{t('documentTranslator.hidden.found', { count: withheld.length })}</span>
      </div>
      <div className="restore-actions">
        <button className="restore-btn primary" onClick={showNext}>
          {t('documentTranslator.hidden.show')}{at >= 0 && withheld.length > 1 ? ` ${Math.min(at, withheld.length - 1) + 1}/${withheld.length}` : ''}
        </button>
        <button className="restore-btn secondary" onClick={() => onTranslate()}>{t('documentTranslator.hidden.translate')}</button>
        <button className="restore-btn secondary" onClick={() => setClosed(true)}>{t('documentTranslator.hidden.close')}</button>
      </div>
    </div>
  );
};

export default HiddenNotice;
