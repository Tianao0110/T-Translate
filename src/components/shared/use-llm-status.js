// The built-in models' status (llm:status) for a settings page: which files
// are in the folder, what is loaded and on which backend. Kept fresh by the
// model host's events; null while unknown or without a bridge.

import { useState, useEffect, useCallback } from 'react';
import createLogger from '../../core/logger.js';

const logger = createLogger('LlmStatus');

export default function useLlmStatus() {
  const [status, setStatus] = useState(null);
  const [scanning, setScanning] = useState(false);

  const take = useCallback(async (ask) => {
    try {
      const next = await ask();
      if (next) setStatus(next);
    } catch (e) {
      logger.debug('model status failed:', e.message);
    }
  }, []);

  const load = useCallback(() => take(() => window.electron?.llm?.status?.()), [take]);

  // Looks through the model folder again.
  const rescan = useCallback(async () => {
    setScanning(true);
    await take(() => window.electron?.llm?.rescan?.());
    setScanning(false);
  }, [take]);

  useEffect(() => {
    load();
    const off = window.electron?.tengine?.onEvent?.((evt) => {
      if (evt?.engine === 'llm') load();
    });
    return () => off?.();
  }, [load]);

  return { status, load, rescan, scanning };
}
