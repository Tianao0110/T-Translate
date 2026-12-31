// The summary tab (state in use-document-digest.js).

import { useTranslation } from 'react-i18next';
import { ClipboardList, Copy, X } from 'lucide-react';
import SkippedOrders from '../shared/SkippedOrders.jsx';

const DigestPage = ({ digest, wholeDoc, paragraphCount, noteCount, skipped, busy, onKeepSkipped, onCopy, onClose }) => {
  const { t } = useTranslation();
  return (
    <div className="dt-digest-page">
      <div className="dt-digest-head">
        <ClipboardList size={15} />
        <span>{wholeDoc ? t('documentTranslator.view.wholeTitle') : t('aiActions.digest.name')}</span>
        {/* What the summary covers. */}
        <span className="dt-digest-scope">
          {wholeDoc
            ? t('documentTranslator.digestScopeAll', { count: paragraphCount })
            : t('documentTranslator.digestScope', { count: noteCount })}
        </span>
        <span className="dt-digest-tools">
          <button
            className="dt-digest-close"
            onClick={() => onCopy(digest)}
            title={t('translation.copy')}
          >
            <Copy size={14} />
          </button>
          <button
            className="dt-digest-close"
            onClick={onClose}
            title={t('documentTranslator.view.closeDigest')}
          >
            <X size={14} />
          </button>
        </span>
      </div>
      <div className="dt-digest-body">
        {digest}
        <SkippedOrders skipped={skipped} onKeep={onKeepSkipped} disabled={busy} />
      </div>
    </div>
  );
};

export default DigestPage;
