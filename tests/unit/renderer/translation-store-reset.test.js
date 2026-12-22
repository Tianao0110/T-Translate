// Reset-all preferences while in secure mode: the stashed history and
// statistics come back.

import { describe, it, expect, beforeEach } from 'vitest';
import useTranslationStore from '../../../src/stores/translation-store.js';

const state = () => useTranslationStore.getState();
const sources = () => state().history.map((h) => h.sourceText);

beforeEach(() => {
  useTranslationStore.setState({
    history: [],
    translationMode: 'standard',
    statistics: { totalTranslations: 0, totalCharacters: 0, todayTranslations: 0 },
    _savedHistory: null,
    _savedStatistics: null,
  });
  state().addToHistory({ sourceText: 'kept entry', translatedText: '保留的记录' });
});

describe('resetPreferences and secure mode', () => {
  it('restores the stashed history when leaving secure mode by reset', () => {
    state().setTranslationMode('secure');

    state().resetPreferences();

    expect(state().translationMode).toBe('standard');
    expect(sources()).toEqual(['kept entry']);
    expect(state()._savedHistory).toBeNull();
  });

  it('keeps the entry through a later secure round trip', () => {
    state().setTranslationMode('secure');
    state().resetPreferences();

    state().setTranslationMode('secure');
    state().setTranslationMode('standard');

    expect(sources()).toEqual(['kept entry']);
  });

  it('restores the statistics too', () => {
    const before = { ...state().statistics };
    expect(before.totalTranslations).toBe(1);
    state().setTranslationMode('secure');

    state().resetPreferences();

    expect(state().statistics).toEqual(before);
    expect(state()._savedStatistics).toBeNull();
  });

  it('leaves history alone when reset from standard mode', () => {
    const history = state().history;
    const statistics = state().statistics;

    state().resetPreferences();

    expect(state().history).toBe(history);
    expect(state().statistics).toBe(statistics);
  });
});
