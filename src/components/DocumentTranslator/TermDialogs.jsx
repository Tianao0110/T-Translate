// Glossary fixes on screen (state in use-term-fixes.js): the list to confirm
// before anything changes, and the popover on a marked word.

import { useTranslation } from 'react-i18next';
import { BookMarked } from 'lucide-react';

export const TermReport = ({ fixable, onApply, onClose }) => {
  const { t } = useTranslation();
  return (
    <div className="password-modal-overlay" onClick={onClose}>
      <div className="password-modal dt-term-modal" onClick={e => e.stopPropagation()}>
        {/* The list is the explanation. */}
        <div className="password-modal-header">
          <BookMarked size={24} />
          <h3>{t('documentTranslator.terms.check')}</h3>
          <span className="dt-term-modal-count">
            {t('documentTranslator.terms.count', {
              count: fixable.reduce((n, f) => n + f.replacements.length, 0),
            })}
          </span>
        </div>
        <ul className="dt-term-modal-list">
          {[...new Map(
            fixable.flatMap((f) => f.replacements.map((r) => [`${r.from}|${r.to}`, r]))
          ).values()].map((r) => (
            <li key={`${r.from}|${r.to}`}>
              <span className="dt-term-pair">
                {r.from} <span className="dt-term-arrow">→</span> {r.to}
              </span>
            </li>
          ))}
        </ul>
        <div className="password-modal-actions">
          <button className="dt-btn" onClick={onClose}>
            {t('documentTranslator.password.cancel')}
          </button>
          <button className="dt-btn primary" onClick={onApply}>
            {t('documentTranslator.terms.applyAll')}
          </button>
        </div>
      </div>
    </div>
  );
};

// Fixed under the mark that was clicked.
export const TermPopover = ({ at, onUndo, onClose }) => {
  const { t } = useTranslation();
  return (
    <>
      <div className="dt-term-popover-scrim" onClick={onClose} />
      <div
        className="dt-term-popover"
        style={{ left: at.x, top: at.y }}
      >
        <div className="dt-term-pair">
          {at.from} <span className="dt-term-arrow">→</span> {at.to}
        </div>
        <button
          className="dt-term-action small"
          onClick={() => onUndo(at.segmentId, at.from)}
        >
          {t('documentTranslator.terms.undoOne')}
        </button>
      </div>
    </>
  );
};
