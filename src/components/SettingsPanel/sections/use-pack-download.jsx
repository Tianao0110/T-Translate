// Downloading model packs from a settings page: which pack is busy, its
// progress line, and the message for each way a download can end. Shared by
// the pack list, the OCR page's own packs and the layout model card.

import { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import PackProgress from './PackProgress.jsx';

// bridge: the preload surface (window.electron.ocr / audioPacks / ttsPacks)
// owns(packId): whether a progress event is for this page; channels are shared
// prefix: the i18n namespace holding downloadFailed / offlineBlocked / phase.*
const usePackDownload = ({ bridge, owns, prefix, notify }) => {
  const { t } = useTranslation();
  const [busyPackId, setBusyPackId] = useState(null);
  const [current, setCurrent] = useState(null); // { packId, progress, phase }
  const ownsRef = useRef(owns);
  ownsRef.current = owns;

  useEffect(() => {
    const cleanup = bridge?.onPackProgress?.((data) => {
      if (!ownsRef.current(data.packId)) return;
      setCurrent(data.progress >= 100 || data.progress < 0 ? null : data);
    });
    return () => cleanup?.();
  }, [bridge]);

  // minApp: the app version to name if the pack turns out to need a newer one.
  const download = useCallback(async (packId, { onSuccess, minApp = '' } = {}) => {
    setBusyPackId(packId);
    try {
      const result = await bridge?.downloadPack?.(packId);
      if (result?.success) {
        await onSuccess?.();
      } else if (result?.errorCode === 'OFFLINE_BLOCKED') {
        notify(t(`${prefix}.offlineBlocked`), 'warning');
      } else if (result?.errorCode === 'APP_TOO_OLD') {
        notify(t(`${prefix}.needsApp`, { version: minApp }), 'warning');
      } else if (result?.errorCode === 'DOWNLOAD_STALLED') {
        notify(t('ocr.packs.stalled'), 'error');
      } else if (result?.errorCode !== 'DOWNLOAD_CANCELLED') {
        notify(result?.error || t(`${prefix}.downloadFailed`), 'error');
      }
    } catch (e) {
      notify(t(`${prefix}.downloadFailed`) + ': ' + e.message, 'error');
    } finally {
      setBusyPackId(null);
      setCurrent(null);
    }
  }, [bridge, prefix, notify, t]);

  const progressBar = (packId, style) => (current?.packId === packId ? (
    <PackProgress
      progress={current.progress}
      phaseText={t(`${prefix}.phase.${current.phase}`, '')}
      onCancel={() => bridge?.cancelPack?.(packId)}
      style={style}
    />
  ) : null);

  return { busyPackId, download, progressBar };
};

export default usePackDownload;
