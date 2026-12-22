// The numbers behind the file bar: paragraphs by state, characters, tokens.

import { useTranslation } from 'react-i18next';
import { BarChart3, Database, X } from 'lucide-react';
import { formatElapsed } from './use-document-run.js';

const StatsPopup = ({ stats, totalChars, elapsedTime, cacheSize, onClearCache, onClose }) => {
  const { t } = useTranslation();
  return (
    <>
      <div className="stats-overlay" onClick={onClose} />
      <div className="stats-popup">
        <div className="stats-popup-header">
          <span className="stats-popup-title"><BarChart3 size={15} /> {t('documentTranslator.stats.title')}</span>
          <button className="close-btn" onClick={onClose}>
            <X size={14} />
          </button>
        </div>
        <div className="stats-popup-content">
          <div className="stats-grid">
            <div className="stat-card">
              <span className="stat-number">{stats.total}</span>
              <span className="stat-desc">{t('documentTranslator.stats.totalSegments')}</span>
            </div>
            <div className="stat-card completed">
              <span className="stat-number">{stats.completed}</span>
              <span className="stat-desc">{t('documentTranslator.stats.translated')}</span>
            </div>
            <div className="stat-card">
              <span className="stat-number">{stats.pending}</span>
              <span className="stat-desc">{t('documentTranslator.stats.pending')}</span>
            </div>
            <div className="stat-card skipped">
              <span className="stat-number">{stats.skipped}</span>
              <span className="stat-desc">{t('documentTranslator.stats.skipped')}</span>
            </div>
            {stats.failed > 0 && (
              <div className="stat-card error">
                <span className="stat-number">{stats.failed}</span>
                <span className="stat-desc">{t('documentTranslator.stats.failed')}</span>
              </div>
            )}
            {stats.cacheHits > 0 && (
              <div className="stat-card cache">
                <span className="stat-number">{stats.cacheHits}</span>
                <span className="stat-desc">{t('documentTranslator.stats.cacheHits')}</span>
              </div>
            )}
            {stats.edited > 0 && (
              <div className="stat-card edited">
                <span className="stat-number">{stats.edited}</span>
                <span className="stat-desc">{t('documentTranslator.stats.edited')}</span>
              </div>
            )}
          </div>
          
          <div className="stats-detail">
            <div className="detail-row">
              <span>{t('documentTranslator.stats.totalChars')}</span>
              <span>{totalChars?.toLocaleString() || 0}</span>
            </div>
            <div className="detail-row">
              <span>{t('documentTranslator.stats.estimatedTokens')}</span>
              <span>{stats.totalTokens?.toLocaleString()}</span>
            </div>
            <div className="detail-row">
              <span>{t('documentTranslator.stats.usedTokens')}</span>
              <span>{stats.usedTokens?.toLocaleString()}</span>
            </div>
            {elapsedTime > 0 && (
              <div className="detail-row">
                <span>{t('documentTranslator.stats.elapsedTime')}</span>
                <span>{formatElapsed(elapsedTime)}</span>
              </div>
            )}
          </div>
          
          <div className="stats-footer">
            <button className="cache-btn" onClick={onClearCache}>
              <Database size={12} /> {t('documentTranslator.stats.clearCache')} ({cacheSize})
            </button>
          </div>
        </div>
      </div>
    </>
  );
};

export default StatsPopup;
