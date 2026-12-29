// Jobs registered for the last moment run on unload and when the main process
// asks, and the main process is answered only after they are done.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let ask;
let onQuitFlush;
beforeEach(async () => {
  vi.resetModules();
  window.electron = { app: { onQuitFlush: (cb) => { ask = cb; } } };
  ({ onQuitFlush } = await import('../../../src/core/quit-flush.js'));
});
afterEach(() => { delete window.electron; });

describe('onQuitFlush', () => {
  it('waits for every job, a failing one included', async () => {
    const order = [];
    onQuitFlush(() => { throw new Error('full disk'); });
    onQuitFlush(async () => { await new Promise((r) => setTimeout(r, 10)); order.push('saved'); });
    await ask();
    expect(order).toEqual(['saved']);
  });

  it('runs on unload too, and not after removal', () => {
    const job = vi.fn();
    const remove = onQuitFlush(job);
    window.dispatchEvent(new Event('beforeunload'));
    expect(job).toHaveBeenCalledTimes(1);
    remove();
    window.dispatchEvent(new Event('beforeunload'));
    expect(job).toHaveBeenCalledTimes(1);
  });
});
