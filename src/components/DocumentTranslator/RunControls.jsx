// The footer that starts, pauses and stops a run (use-document-run.js).

import { useTranslation } from 'react-i18next';
import { BookOpen, Loader, Pause, Play, RefreshCw, X, Zap } from 'lucide-react';

const RunControls = ({ run, stats }) => {
  const { t } = useTranslation();
  return (
    <div className="dt-footer">
      <div className="control-left">
        {/* Parallel mode toggle */}
        <label className="batch-mode-toggle" title={run.parallelMode ? t('documentTranslator.footer.parallelOnHint', { count: run.concurrency }) : t('documentTranslator.footer.parallelOffHint')}>
          <input
            type="checkbox"
            checked={run.parallelMode}
            onChange={(e) => run.setParallelMode(e.target.checked)}
            disabled={run.isTranslating}
          />
          <Zap size={14} />
          <span>{t('documentTranslator.footer.parallel')}</span>
        </label>
        {/* Glossary toggle */}
        <label 
          className="batch-mode-toggle glossary-toggle" 
          title={run.useGlossary ? t('documentTranslator.footer.glossaryEnabledHint') : t('documentTranslator.footer.glossaryDisabledHint')}
        >
          <input 
            type="checkbox" 
            checked={run.useGlossary}
            onChange={(e) => run.setUseGlossary(e.target.checked)}
            disabled={run.isTranslating}
          />
          <BookOpen size={14} />
          <span>{t('documentTranslator.footer.glossary')}</span>
        </label>
      </div>
      
      <div className="control-center">
        {!run.isTranslating ? (
          <button 
            className="btn-primary"
            onClick={run.start}
            disabled={stats.pending === 0 && stats.failed === 0}
          >
            <Play size={16} />
            <span>{t('documentTranslator.actions.startTranslation')}</span>
          </button>
        ) : (
          <>
            <button 
              className={`btn-secondary ${run.isPaused ? 'paused' : ''}`}
              onClick={run.togglePause}
            >
              {run.isPaused ? <Play size={16} /> : <Pause size={16} />}
              <span>{run.isPaused ? t('documentTranslator.actions.resume') : t('documentTranslator.actions.pause')}</span>
            </button>
            <button 
              className="btn-danger"
              onClick={run.stop}
            >
              <X size={16} />
              <span>{t('documentTranslator.actions.stop')}</span>
            </button>
          </>
        )}
        
        {stats.failed > 0 && !run.isTranslating && (
          <button 
            className="btn-secondary"
            onClick={run.retryAllFailed}
          >
            <RefreshCw size={16} />
            <span>{t('documentTranslator.actions.retryFailed', { count: stats.failed })}</span>
          </button>
        )}
      </div>
      
      <div className="control-right">
        {run.isTranslating && (
          <span className="translating-status">
            <Loader size={14} className="spinning" />
            {t('documentTranslator.footer.translatingStatus')} {stats.translating > 0 && `(${stats.completed + 1}/${stats.total - stats.skipped})`}
          </span>
        )}
      </div>
    </div>
  );
};

export default RunControls;
