// Downloadable model pack list shared by the listen (ASR) and TTS (voice)
// settings sections. `bridge` is the preload surface for the domain
// (window.electron.audioPacks / ttsPacks) and `prefix` the i18n namespace.
// Row markup reuses the OCR pack classes (styles/ocr.css).

import { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, RefreshCw, Trash2, AlertTriangle, ExternalLink } from 'lucide-react';
import usePackDownload from './use-pack-download.jsx';
import { isPackInstalled } from './pack-status.js';
import { formatSize } from '../../../core/format-size.js';
import createLogger from '../../../core/logger.js';
const logger = createLogger('PackList');

// `filter` narrows the rows shown (the OCR page lists only language packs
// here; its base and high-accuracy packs have their own controls) while
// `onPacks` hands the caller the full list so those controls can read status.
const PackList = ({ bridge, prefix, notify, confirm, onChanged, onPacks, filter, children }) => {
  const { t } = useTranslation();
  const [packs, setPacks] = useState([]);
  const [manifestError, setManifestError] = useState(null);
  const [packsLoading, setPacksLoading] = useState(false);
  const packsRef = useRef([]);
  packsRef.current = packs;
  const onPacksRef = useRef(onPacks);
  onPacksRef.current = onPacks;
  const { busyPackId, download, progressBar } = usePackDownload({
    bridge, prefix, notify, owns: (packId) => packsRef.current.some((p) => p.id === packId),
  });

  const loadPacks = useCallback(async (refresh = false) => {
    if (!bridge?.listPacks) return;
    setPacksLoading(true);
    try {
      const res = await bridge.listPacks({ refresh });
      if (res?.success) {
        setPacks(res.packs || []);
        setManifestError(res.manifestError || null);
        onPacksRef.current?.(res.packs || [], res.manifestError || null);
      } else {
        setManifestError(res?.error || 'unknown');
      }
    } catch (e) {
      logger.debug('pack list failed:', e.message);
      setManifestError(e.message);
    } finally {
      setPacksLoading(false);
    }
  }, [bridge]);

  useEffect(() => {
    loadPacks(false);
  }, [loadPacks]);

  const handleDownload = useCallback(async (pack) => {
    // A pack made for a newer app: ask for the update instead of downloading.
    if (pack.needsApp) {
      notify(t(`${prefix}.needsApp`, { version: pack.needsApp }), 'warning');
      return;
    }
    // A voice whose base packs are missing asks once; they download with it.
    const baseMissing = pack.requires?.missing?.length > 0;
    const baseMB = Math.round((pack.requires?.size || 0) / 1024 / 1024);
    if (baseMissing && !(await confirm(t(`${prefix}.downloadWithBase`, { size: baseMB }), { danger: false }))) return;
    await download(pack.id, {
      minApp: pack.minApp,
      onSuccess: async () => {
        notify(t(`${prefix}.downloaded`), 'success');
        await loadPacks(false);
        onChanged?.();
      },
    });
  }, [prefix, notify, t, confirm, download, loadPacks, onChanged]);

  const handleRemove = useCallback(async (pack) => {
    const packId = pack.id;
    // A pack may carry its own question; the generic one otherwise. A voice
    // whose base goes with it says so.
    const question = pack.requires?.removesWith?.length
      ? t(`${prefix}.removeConfirmWithBase`)
      : t(`${prefix}.removeConfirmFor.${packId}`, t(`${prefix}.removeConfirm`));
    if (!(await confirm(question))) return;
    try {
      const result = await bridge?.removePack?.(packId);
      if (result?.success) {
        notify(t(`${prefix}.removed`), 'success');
        await loadPacks(false);
        onChanged?.();
      } else {
        notify(result?.error || t(`${prefix}.removeFailed`), 'error');
      }
    } catch (e) {
      notify(t(`${prefix}.removeFailed`) + ': ' + e.message, 'error');
    }
  }, [bridge, prefix, notify, t, confirm, loadPacks, onChanged]);

  const statusBadge = (pack) => {
    if (pack.requires?.missing?.length && pack.status !== 'not-installed') {
      return <span className="engine-badge download">{t(`${prefix}.needsBase`)}</span>;
    }
    switch (pack.status) {
      case 'installed':
      case 'orphaned':
        return <span className="engine-badge installed">{t(`${prefix}.installed`)}</span>;
      case 'update-available':
        return <span className="engine-badge download">{t(`${prefix}.updateAvailable`)}</span>;
      default:
        return <span className="engine-badge unavailable">{t(`${prefix}.notInstalled`)}</span>;
    }
  };

  const renderPackRow = (pack) => {
    const busy = busyPackId === pack.id;
    const installed = isPackInstalled(pack);
    const needsBase = installed && pack.requires?.missing?.length > 0;
    const canDownload = (pack.file && (pack.status === 'not-installed' || pack.status === 'update-available')) || needsBase;
    // Per-pack description first (voice packs differ by pack), type-level as
    // the fallback (ASR packs are described by role).
    const desc = t(`${prefix}.desc.${pack.id}`, t(`${prefix}.desc.${pack.type}`, ''));

    return (
      <div key={pack.id} className="ocr-pack-row">
        <div className="pack-info">
          <div className="pack-header">
            <span className="pack-name">{t(`${prefix}.names.${pack.id}`, pack.model || pack.id)}</span>
            {statusBadge(pack)}
            {pack.size > 0 && <span className="engine-size">{formatSize(pack.size)}</span>}
          </div>
          {desc && <p className="setting-hint">{desc}</p>}
          {/* Link-only packs: the upstream link and the target folder. */}
          {pack.manual && !installed && (
            <div className="sub-setting" style={{ marginTop: 6 }}>
              <p className="setting-hint">{t(`${prefix}.manualHint`)}</p>
              <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 4 }}>
                <button className="link-button" onClick={() => window.electron?.shell?.openExternal?.(pack.manual.url)}>
                  <ExternalLink size={14} /> {t(`${prefix}.manualLink`)}
                </button>
                {pack.manual.mirror && (
                  <button className="link-button" onClick={() => window.electron?.shell?.openExternal?.(pack.manual.mirror)}>
                    <ExternalLink size={14} /> {t(`${prefix}.manualMirror`)}
                  </button>
                )}
              </div>
              {pack.targetDir && <p className="setting-hint">{t(`${prefix}.manualDir`, { dir: pack.targetDir })}</p>}
            </div>
          )}
          {progressBar(pack.id, { marginTop: 6 })}
        </div>
        <div className="pack-actions">
          {pack.manual && !installed && (
            <button
              className="btn-small"
              disabled={busyPackId !== null || packsLoading}
              onClick={() => loadPacks(true)}
              title={t(`${prefix}.manualRecheck`)}
            >
              <RefreshCw size={12} className={packsLoading ? 'spinning' : ''} /> {t(`${prefix}.manualRecheck`)}
            </button>
          )}
          {canDownload && (
            <button
              className="btn-small download"
              disabled={busyPackId !== null}
              onClick={() => handleDownload(pack)}
              title={pack.status === 'update-available' ? t(`${prefix}.update`) : t(`${prefix}.download`)}
            >
              {busy
                ? <RefreshCw size={12} className="spinning" />
                : <><Download size={12} /> {pack.status === 'update-available' ? t(`${prefix}.update`) : t(`${prefix}.download`)}</>}
            </button>
          )}
          {installed && (
            <button
              className="btn-small uninstall"
              disabled={busyPackId !== null}
              onClick={() => handleRemove(pack)}
              title={t(`${prefix}.uninstall`)}
            >
              <Trash2 size={12} />
            </button>
          )}
        </div>
      </div>
    );
  };

  const shown = filter ? packs.filter(filter) : packs;

  return (
    <div className="setting-group">
      {/* .ocr-pack-section-header only; this list does not fold. */}
      <div className="ocr-pack-section-header">
        <h4 className="listen-packs-title">{t(`${prefix}.title`)}</h4>
        <button
          className="btn-small"
          onClick={() => loadPacks(true)}
          disabled={packsLoading || busyPackId !== null}
          title={t(`${prefix}.refresh`)}
        >
          <RefreshCw size={12} className={packsLoading ? 'spinning' : ''} />
          <span style={{ marginLeft: 4 }}>{t(`${prefix}.refresh`)}</span>
        </button>
      </div>

      {manifestError && (
        <p className="pack-manifest-error">
          <AlertTriangle size={13} />
          {manifestError === 'OFFLINE_BLOCKED'
            ? t(`${prefix}.manifestOffline`)
            : t(`${prefix}.manifestError`)}
        </p>
      )}

      {shown.length === 0
        ? <p className="setting-hint">{packsLoading ? t(`${prefix}.loading`) : t(`${prefix}.empty`)}</p>
        : shown.map(renderPackRow)}

      {children}
    </div>
  );
};

export default PackList;
