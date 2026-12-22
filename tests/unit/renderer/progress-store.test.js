// Resume data moves out of localStorage only once the encrypted copy exists.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readProgress, moveLegacyProgress } from '../../../src/document/progress-store.js';
import { PROGRESS_VERSION } from '../../../src/document/progress-guard.js';

const DAY = 86400000;
const blob = (over = {}) => ({ v: PROGRESS_VERSION, ts: Date.now(), segs: [], ...over });

let files;
let save;
beforeEach(() => {
  localStorage.clear();
  files = new Map();
  save = vi.fn(async (key, json) => { files.set(key, json); return { success: true }; });
  window.electron = {
    docProgress: {
      load: async (key) => files.get(key) ?? null,
      save: (...args) => save(...args),
      remove: async (key) => { files.delete(key); return { success: true }; },
    },
  };
});
afterEach(() => { delete window.electron; });

describe('progress store', () => {
  it('a file started in an older version still resumes', async () => {
    const saved = blob();
    localStorage.setItem('dt_progress_a.pdf_1_2', JSON.stringify(saved));
    localStorage.setItem('theme', 'dark');

    expect(await readProgress('a.pdf_1_2')).toEqual(saved);
    expect(Object.keys(localStorage)).toEqual(['theme']);
  });

  it('keeps the old copy while the encrypted one cannot be written', async () => {
    save = vi.fn(async () => ({ success: false, reason: 'secure' }));
    localStorage.setItem('dt_progress_a', JSON.stringify(blob()));
    await moveLegacyProgress();
    expect(localStorage.getItem('dt_progress_a')).not.toBeNull();
  });

  it('drops expired and unreadable old copies without saving them', async () => {
    localStorage.setItem('dt_progress_old', JSON.stringify(blob({ ts: Date.now() - 8 * DAY })));
    localStorage.setItem('dt_progress_v1', JSON.stringify(blob({ v: 1 })));
    localStorage.setItem('dt_progress_bad', '{');
    await moveLegacyProgress();
    expect(localStorage).toHaveLength(0);
    expect(save).not.toHaveBeenCalled();
  });

  it('an expired file is removed instead of offered', async () => {
    files.set('a', JSON.stringify(blob({ ts: Date.now() - 8 * DAY })));
    expect(await readProgress('a')).toBeNull();
    expect(files.has('a')).toBe(false);
  });
});
