// Selection-translate settings section.

import { useTranslation } from 'react-i18next';
import createLogger from '../../../core/logger.js';
import { useConfirm } from '../../shared/ConfirmDialog.jsx';
import { Switch, Slider } from './shared';
import { DEFAULT_SETTINGS } from '../constants.js';

const logger = createLogger('Settings:Selection');

const SelectionSection = ({
  settings,
  updateSetting,
  notify
}) => {
  const { t } = useTranslation();
  const [confirm, confirmDialog] = useConfirm();

  const handleToggleSelection = async () => {
    try {
      const result = await window.electron?.selection?.toggle?.();
      logger.debug('Selection toggle result:', result);
      // result is { enabled, error } (legacy boolean tolerated).
      const enabled = typeof result === 'object' ? result?.enabled : result;
      const error = typeof result === 'object' ? result?.error : null;

      if (error) {
        // e.g. the native hook failed to start — surface it, don't claim success.
        notify(t('selection.enableFailed'), 'error');
        updateSetting('selection', 'enabled', false);
        return;
      }
      if (typeof enabled === 'boolean') {
        updateSetting('selection', 'enabled', enabled);
        notify(enabled ? t('selection.enabled') : t('selection.disabledDesc'), 'success');
      }
    } catch (e) {
      logger.error('Selection toggle error:', e);
      notify(t('selection.toggleFailed'), 'error');
    }
  };

  // First-time opt-in shows a warning; later toggles are silent.
  const handleToggleSticky = async () => {
    const current = !!settings.selection.stickyViaCapsLock;
    if (current) {
      updateSetting('selection', 'stickyViaCapsLock', false);
      return;
    }
    if (settings.selection.stickyWarningShown) {
      updateSetting('selection', 'stickyViaCapsLock', true);
      return;
    }
    const ok = await confirm(
      `${t('selection.stickyWarningTitle')}\n\n${t('selection.stickyWarningBody')}`,
      { danger: false }
    );
    if (ok) {
      updateSetting('selection', 'stickyViaCapsLock', true);
      updateSetting('selection', 'stickyWarningShown', true);
    }
  };

  const sel = settings.selection;
  const opacity = sel.windowOpacity;

  return (
    <div className="setting-content">
      <h3>{t('settingsNav.selection')}</h3>

      {/* Triggering: on/off, CapsLock direct mode, which selections count and
          how long the button waits. Screenshot output lives on the translation
          page — it is about where a translation lands, not about selecting. */}
      <div className="setting-group">
        <Switch
          checked={!!sel.enabled}
          onChange={() => handleToggleSelection()}
          label={t('selection.enableSelection')}
        />
        {sel.enabled && (
          <Switch
            checked={!!sel.stickyViaCapsLock}
            onChange={() => handleToggleSticky()}
            label={t('selection.stickyCapsLockLabel')}
          />
        )}
        <div className="setting-row" style={{ marginTop: '16px' }}>
          <span>{t('selection.charLimit')}</span>
          <span className="input-suffix">{t('selection.minChars')}</span>
          <input
            type="number"
            className="setting-input small"
            value={sel.minChars}
            onChange={(e) => updateSetting('selection', 'minChars', parseInt(e.target.value) || DEFAULT_SETTINGS.selection.minChars)}
            min="1"
            max="10"
          />
          <span className="input-suffix">{t('selection.maxChars')}</span>
          <input
            type="number"
            className="setting-input small"
            value={sel.maxChars}
            onChange={(e) => updateSetting('selection', 'maxChars', parseInt(e.target.value) || DEFAULT_SETTINGS.selection.maxChars)}
            min="50"
            max="5000"
          />
        </div>
        <div className="sliders solo" style={{ marginTop: '16px' }}>
          <Slider
            label={t('selection.triggerTimeout')}
            display={`${sel.triggerTimeout / 1000}${t('selection.seconds')}`}
            min={2000}
            max={10000}
            step={1000}
            value={sel.triggerTimeout}
            onChange={(v) => updateSetting('selection', 'triggerTimeout', Math.round(v))}
          />
        </div>
      </div>

      {/* The translation card itself. */}
      <div className="setting-group">
        <label className="setting-label">{t('selection.bubble')}</label>
        <Switch
          checked={!!sel.showSourceByDefault}
          onChange={(on) => updateSetting('selection', 'showSourceByDefault', on)}
          label={t('selection.showSourceByDefault')}
        />
        <Switch
          checked={!!sel.autoCloseOnCopy}
          onChange={(on) => updateSetting('selection', 'autoCloseOnCopy', on)}
          label={t('selection.autoCloseOnCopy')}
        />
        <Switch
          checked={sel.autoExplain !== false}
          onChange={(on) => updateSetting('selection', 'autoExplain', on)}
          label={t('selection.autoExplain')}
        />
        <Switch
          checked={!!sel.rainbowWindow}
          onChange={(on) => updateSetting('selection', 'rainbowWindow', on)}
          label={t('selection.rainbowWindow')}
        />
        <div className="sliders solo" style={{ marginTop: '16px' }}>
          <Slider
            label={t('selection.windowOpacity')}
            display={`${opacity}%`}
            min={60}
            max={100}
            value={opacity}
            onChange={(v) => updateSetting('selection', 'windowOpacity', Math.round(v))}
          />
        </div>
      </div>

      {confirmDialog}
    </div>
  );
};

export default SelectionSection;
