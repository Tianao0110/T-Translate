// The progress line of a running pack download, with its cancel button.
// Shared by the pack list, the OCR page's own packs and the layout model card.

import { useState } from 'react';
import { useTranslation } from 'react-i18next';

const PackProgress = ({ progress, phaseText, onCancel, style }) => {
  const { t } = useTranslation();
  const [cancelling, setCancelling] = useState(false);

  const cancel = () => {
    setCancelling(true);
    onCancel();
  };

  return (
    <div className="engine-download-progress" style={style}>
      <div className="download-progress-bar">
        <div className="download-progress-fill" style={{ width: `${Math.max(progress, 2)}%` }} />
      </div>
      <span className="download-progress-text">
        {progress}% {phaseText}
      </span>
      <button className="btn-small" disabled={cancelling} onClick={cancel}>
        {t('common.cancel')}
      </button>
    </div>
  );
};

export default PackProgress;
