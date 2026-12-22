// The high-accuracy listen tier's models: the whitelisted Qwen3-ASR GGUF
// pairs the user downloads and drops into the model folder. Rows come from
// llm:status; T-Engine's speech host loads the one llm-manager picks.
// Markup reuses the engine card classes (styles/ocr.css). `nested` renders it
// as an indented block inside the tier group instead of a group of its own.

import { useTranslation } from 'react-i18next';
import { FolderOpen, RefreshCw } from 'lucide-react';
import { ModelBadge, ModelFileLines, ModelLinks } from './ModelFiles.jsx';
import { formatSize } from '../../../core/format-size.js';

const SpeechPacks = ({ status, busy, onRescan, nested = false }) => {
  const { t } = useTranslation();
  const packs = (status?.packs?.packs || []).filter((p) => p.role === 'asr');
  const asr = status?.asr || null;
  const next = asr?.selected ? packs.find((p) => p.id === asr.selected) : null;

  const badgeText = {
    ready: t('listen.hq.badge.ready'),
    mismatch: t('listen.hq.badge.mismatch'),
    partial: t('listen.hq.badge.partial'),
    missing: t('listen.hq.badge.missing'),
  };

  return (
    <div className={nested ? 'sub-setting' : 'setting-group'} style={nested ? { marginTop: 14 } : undefined}>
      <label className="setting-label">{t('listen.hq.title')}</label>
      <p className="setting-hint">{t('listen.hq.hint')}</p>
      <div className="ocr-engines-list">
        {packs.map((p) => {
          const ready = p.status === 'ready';
          const size = (p.files || []).reduce((n, f) => n + (f.size || 0), 0);
          return (
            <div key={p.id} className={`ocr-engine-item ${ready ? 'active' : ''}`.trim()}>
              <div className="engine-info">
                <div className="engine-header">
                  <span className="engine-name">{p.name}</span>
                  <ModelBadge status={p.status} text={badgeText} />
                  <span className="engine-size">{formatSize(size)}</span>
                </div>
                <ModelFileLines files={p.files} prefix="listen.hq" />
                {!ready && p.source && <ModelLinks source={p.source} prefix="listen.hq" />}
              </div>
            </div>
          );
        })}
      </div>
      {status?.dir && <p className="setting-hint">{t('listen.hq.folder', { dir: status.dir })}</p>}
      {next && (
        <p className="setting-hint">
          {t('listen.hq.next', { name: next.name, where: t(`listen.hq.where.${asr.provider === 'gpu' ? 'gpu' : 'cpu'}`) })}
        </p>
      )}
      <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
        <button className="btn-small" onClick={() => window.electron?.llm?.openDir?.()}>
          <FolderOpen size={12} /> {t('listen.hq.openFolder')}
        </button>
        <button className="btn-small" onClick={onRescan} disabled={busy}>
          <RefreshCw size={12} className={busy ? 'spinning' : ''} /> {t('listen.hq.rescan')}
        </button>
      </div>
    </div>
  );
};

export default SpeechPacks;
