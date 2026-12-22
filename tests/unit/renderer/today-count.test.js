// The status-bar "today" count comes from history and rolls over at midnight
// without a new translation.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import useTodayCount, { countTranslationsOn } from '../../../src/stores/today-count.js';

const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();

afterEach(() => {
  vi.useRealTimers();
});

describe('countTranslationsOn', () => {
  it('counts the translations of that day and leaves explanations out', () => {
    const history = [
      { timestamp: at(21, 0) },
      { timestamp: at(21, 23, 59) },
      { timestamp: at(21, 12), kind: 'understand' },
      { timestamp: at(20, 23, 59) },
    ];

    expect(countTranslationsOn(history, new Date(at(21, 8)).toDateString())).toBe(2);
    expect(countTranslationsOn([], new Date(at(21, 8)).toDateString())).toBe(0);
  });
});

describe('useTodayCount', () => {
  it('drops to 0 after midnight and clears its timer on unmount', () => {
    vi.useFakeTimers();
    vi.setSystemTime(at(21, 23, 59));
    const history = [{ timestamp: at(21, 23, 58) }];
    let renders = 0;
    const { result, unmount } = renderHook(() => {
      renders += 1;
      return useTodayCount(history);
    });
    expect(result.current).toBe(1);

    const before = renders;
    act(() => vi.advanceTimersByTime(30000));
    expect(renders).toBe(before);

    act(() => vi.advanceTimersByTime(60000));
    expect(result.current).toBe(0);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
