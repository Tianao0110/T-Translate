import { useTranslation } from 'react-i18next';
import { Filter } from 'lucide-react';
import { Seg, Switch } from './shared';
import LayoutModelCard from './LayoutModelCard.jsx';
import { DEFAULT_SETTINGS } from '../constants.js';

const DocumentSection = ({
  settings,
  updateSetting,
  notify,
  confirm
}) => {
  const { t } = useTranslation();

  const doc = settings.document;
  const DEFAULTS = DEFAULT_SETTINGS.document;
  // An emptied field falls back to its default; the rest is kept in range.
  const numberIn = (e, min, max, fallback) => Math.min(Math.max(parseInt(e.target.value) || fallback, min), max);

  return (
    <div className="setting-content">
      <h3>{t('settingsNav.document')}</h3>

      {/* How a document is cut, how many pieces run at once, how results show.
          Supported formats are listed on the document page's drop zone. */}
      <div className="setting-group doc-fields-group">
        <div className="field-grid doc-fields">
          <span>{t('documentSettings.maxCharsPerSegment')}</span>
          <input
            type="number"
            className="setting-input small"
            value={doc.maxCharsPerSegment}
            onChange={(e) => updateSetting('document', 'maxCharsPerSegment', numberIn(e, 200, 2000, DEFAULTS.maxCharsPerSegment))}
            min="200"
            max="2000"
            step="100"
          />
          <span>{t('documentSettings.concurrency')}</span>
          <input
            type="number"
            className="setting-input small"
            value={doc.concurrency}
            onChange={(e) => updateSetting('document', 'concurrency', numberIn(e, 1, 6, DEFAULTS.concurrency))}
            min="1"
            max="6"
          />
          <span>{t('documentSettings.displayStyle')}</span>
          <Seg
            value={doc.displayStyle}
            onChange={(v) => updateSetting('document', 'displayStyle', v)}
            options={[
              { value: 'below', label: t('documentSettings.styleBelow') },
              { value: 'side-by-side', label: t('documentSettings.styleSideBySide') },
            ]}
          />
        </div>
      </div>

      <div className="setting-group">
        <label className="setting-label">
          <Filter size={16} /> {t('documentSettings.smartFilter')}
        </label>
        <Switch
          checked={doc.smartFilter}
          onChange={(on) => updateSetting('document', 'smartFilter', on)}
          label={t('documentSettings.smartFilterLabel')}
        />
      </div>

      <LayoutModelCard notify={notify} confirm={confirm} />
    </div>
  );
};

export default DocumentSection;
