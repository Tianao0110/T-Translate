// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fadeOutAndClose } from '../../../electron/platform/window-fade.js';

const fakeWindow = () => {
  const w = { gone: false, isDestroyed: () => w.gone, setOpacity: vi.fn(), close: vi.fn(() => { w.gone = true; }) };
  return w;
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('fadeOutAndClose', () => {
  it('goes down step by step, then closes once, however often it is asked', () => {
    const w = fakeWindow();
    fadeOutAndClose(w);
    fadeOutAndClose(w);
    vi.advanceTimersByTime(1000);
    const steps = w.setOpacity.mock.calls.map(([v]) => v);
    expect(steps).toEqual([...steps].sort((a, b) => b - a));
    expect(steps.length).toBeGreaterThan(3);
    expect(w.close).toHaveBeenCalledTimes(1);
  });

  it('stops when the window is destroyed on the way', () => {
    const w = fakeWindow();
    fadeOutAndClose(w);
    vi.advanceTimersByTime(40);
    w.gone = true;
    const calls = w.setOpacity.mock.calls.length;
    vi.advanceTimersByTime(1000);
    expect(w.setOpacity).toHaveBeenCalledTimes(calls);
    expect(w.close).not.toHaveBeenCalled();
  });
});
