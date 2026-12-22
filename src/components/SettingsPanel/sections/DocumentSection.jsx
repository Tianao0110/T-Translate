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
  const { filters } = doc;
  const DEFAULTS = DEFAULT_SETTINGS.document;
  // An emptied field falls back to its default; the rest is kept in range.
  const numberIn = (e, min, max, fallback) => Math.min(Math.max(parseInt(e.target.value) || fallback, min), max);

  const updateFilter = (key, value) => {
    updateSetting('document', 'filters', {
      ...filters,
      [key]: value
    });
  };

  return (
    <div className="setting-content">
      <h3>{t('settingsNav.document')}</h3>

      {/* How a document is cut, how many pieces run at once, how results show.
          Supported formats are listed on the document page's drop zone. */}
      <div className="setting-group">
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

      {/* Two rows tall on wide windows, so the layout model sits under the
          fields instead of alone in a third row. */}
      <div className="setting-group doc-filter-group">
        <label className="setting-label">
          <Filter size={16} /> {t('documentSettings.smartFilter')}
        </label>
        {/* The length threshold sits on the same line as its switch. */}
        <div className="doc-filter-row">
          <Switch
            checked={filters.skipShort}
            onChange={(on) => updateFilter('skipShort', on)}
            label={t('documentSettings.skipShort')}
          />
          {filters.skipShort && (
            <>
              <span className="input-suffix">{t('documentSettings.minLength')}</span>
              <input
                type="number"
                className="setting-input small"
                value={filters.minLength}
                onChange={(e) => updateFilter('minLength', numberIn(e, 1, 50, DEFAULTS.filters.minLength))}
                min="1"
                max="50"
              />
            </>
          )}
        </div>
        <Switch
          checked={filters.skipNumbers}
          onChange={(on) => updateFilter('skipNumbers', on)}
          label={t('documentSettings.skipNumbers')}
        />
        <Switch
          checked={filters.skipCode}
          onChange={(on) => updateFilter('skipCode', on)}
          label={t('documentSettings.skipCode')}
        />
        <Switch
          checked={filters.skipTargetLang}
          onChange={(on) => updateFilter('skipTargetLang', on)}
          label={t('documentSettings.skipTargetLang')}
        />
      </div>

      <LayoutModelCard notify={notify} confirm={confirm} />
    </div>
  );
};

export default DocumentSection;
