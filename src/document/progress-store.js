// Reads and writes the document panel's resume data, kept encrypted by the
// main process (electron/ipc/doc-progress.js). What the blob holds:
// components/DocumentTranslator; which entries still fit: progress-guard.js.

import { PROGRESS_VERSION } from './progress-guard.js';

const LEGACY_KEY = 'dt_progress_';
const TTL_MS = 7 * 86400000;

const bridge = () => window.electron?.docProgress;
const fresh = (data) => data?.v === PROGRESS_VERSION && Date.now() - data.ts <= TTL_MS;

const parse = (raw) => {
  try { return JSON.parse(raw); } catch { return null; }
};

// The request leaves before the first await, so a closing window can call it.
export async function writeProgress(key, data) {
  try {
    return (await bridge()?.save(key, JSON.stringify(data))) || { success: false, reason: 'unavailable' };
  } catch (e) {
    return { success: false, reason: e.message };
  }
}

export async function removeProgress(key) {
  try { await bridge()?.remove(key); } catch { /* swept after a week */ }
}

export async function readProgress(key) {
  await moveLegacyProgress();
  try {
    const raw = await bridge()?.load(key);
    if (!raw) return null;
    const data = parse(raw);
    if (fresh(data)) return data;
    await removeProgress(key);
  } catch { /* nothing to resume */ }
  return null;
}

// Up to v0.5.11 the blobs sat unencrypted in localStorage. Each leaves it once
// the encrypted copy is on disk, or when it is past use.
export async function moveLegacyProgress() {
  let keys = [];
  try {
    keys = Object.keys(localStorage).filter((k) => k.startsWith(LEGACY_KEY));
  } catch { /* localStorage unavailable */ }
  for (const key of keys) {
    const data = parse(localStorage.getItem(key));
    if (!fresh(data) || (await writeProgress(key.slice(LEGACY_KEY.length), data)).success) {
      localStorage.removeItem(key);
    }
  }
}
