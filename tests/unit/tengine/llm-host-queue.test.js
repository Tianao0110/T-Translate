// @vitest-environment node
// What the runtime thread is given and when: order, lanes, cancels, and the
// watch for generations that went quiet.

import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { createHostQueue } = require('../../../electron/services/llm-host/host-queue.js');

function setup(lanes = 1) {
  const sent = [];
  const flags = {};
  let t = 0;
  const q = createHostQueue({ send: (e) => sent.push([e.reqId, e.lane]), setFlag: (i, v) => { flags[i] = v; }, now: () => t });
  q.setLimits({ firstTokenMs: 60000, stallMs: 15000 });
  q.next(lanes);
  const push = (reqId, type = 'generate', extra = {}) => q.push({ id: 1, reqId, type, msg: extra });
  const done = (reqId, type = 'generate') => { const r = q.take(reqId, type); q.next(lanes); return r; };
  return { q, sent, flags, push, done, wait: (ms) => { t += ms; } };
}

describe('host queue', () => {
  it('without lanes it is one at a time, in order', () => {
    const s = setup(1);
    s.push('a');
    s.push('b');
    expect(s.sent).toEqual([['a', null]]);
    s.done('a');
    expect(s.sent).toEqual([['a', null], ['b', null]]);
  });

  it('with four lanes a fifth text waits and takes the lane that frees up', () => {
    const s = setup(4);
    ['a', 'b', 'c', 'd', 'e'].forEach((r) => s.push(r));
    expect(s.sent.map((x) => x[1])).toEqual([0, 1, 2, 3]);
    s.done('c');
    expect(s.sent.at(-1)).toEqual(['e', 2]);
  });

  it.each([
    ['a load', 'load-model', {}],
    ['a word guess', 'generate', { compose: {} }],
    ['an image', 'generate', { image: 1 }],
    ['audio', 'generate', { audio: 1 }],
  ])('%s runs alone, and later texts do not overtake it', (_what, type, extra) => {
    const s = setup(4);
    s.push('a');
    s.push('x', type, extra);
    s.push('b');
    expect(s.sent).toEqual([['a', 0]]);
    s.done('a');
    expect(s.sent.at(-1)).toEqual(['x', null]);
    s.done('x', type);
    expect(s.sent.at(-1)).toEqual(['b', 0]);
  });

  it('a cancel reaches its own lane; a waiting request is handed back', () => {
    const s = setup(2);
    ['a', 'b', 'c'].forEach((r) => s.push(r));
    expect(s.q.cancel('b')).toBeNull();
    expect(s.flags).toMatchObject({ 0: 0, 1: 0, 2: 1 });
    expect(s.q.cancel('c').reqId).toBe('c');
    expect(s.q.cancel('nope')).toBeNull();
    s.done('b');
    s.push('d');
    expect(s.sent.at(-1)).toEqual(['d', 1]);
    expect(s.flags[2]).toBe(0);
  });

  it('one quiet lane is stopped alone; a lane waiting for room is not counted', () => {
    const s = setup(3);
    ['a', 'b', 'c'].forEach((r) => s.push(r));
    ['a', 'b'].forEach((r) => s.q.touch(r, { token: true }));
    s.q.touch('c', { waiting: true });
    s.wait(16000);
    s.q.touch('a', { token: true });
    expect(s.q.stalled()).toMatchObject([{ entry: { reqId: 'b' }, phase: 'stream' }]);
    expect(s.flags).toMatchObject({ 0: 0, 2: 1 });
    s.wait(70000);
    expect(s.q.stalled().map((x) => x.entry.reqId)).toEqual(['a']);
  });

  it('when all are quiet the whole batch is stopped, and nothing joins until it has ended', () => {
    const s = setup(2);
    ['a', 'b', 'c'].forEach((r) => s.push(r));
    s.wait(61000);
    expect(s.q.stalled()).toHaveLength(2);
    expect(s.flags[0]).toBe(1);
    s.done('a');
    expect(s.sent).toHaveLength(2);
    s.done('b');
    expect(s.sent.at(-1)).toEqual(['c', 0]);
    expect(s.flags[0]).toBe(0);
  });
});
