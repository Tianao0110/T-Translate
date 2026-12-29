// settings.document as saved, bounded. Read at action time (mount, parse,
// translate), not subscribed: docs/design/renderer.md §5.

import defaults from '../../../electron/shared/settings-defaults.json';
import { SMART_FILTERS, smartFilterOn } from '../../document/smart-filter.js';

const { document: DEFAULTS } = defaults;

const clampInt = (value, min, max, fallback) =>
  Number.isFinite(value) ? Math.min(Math.max(Math.round(value), min), max) : fallback;

export async function readDocumentSettings() {
  let saved = null;
  try {
    if (window.electron?.store) {
      saved = await window.electron.store.get('settings.document');
    } else {
      saved = JSON.parse(localStorage.getItem('settings') || '{}')?.document;
    }
  } catch { /* fall back to defaults */ }

  return {
    maxCharsPerSegment: clampInt(saved?.maxCharsPerSegment, 200, 2000, DEFAULTS.maxCharsPerSegment),
    concurrency: clampInt(saved?.concurrency, 1, 6, DEFAULTS.concurrency),
    displayStyle: ['below', 'side-by-side'].includes(saved?.displayStyle)
      ? saved.displayStyle
      : DEFAULTS.displayStyle,
    filters: smartFilterOn(saved) ? { ...SMART_FILTERS } : {},
  };
}
