// @vitest-environment node
// Several texts on one context: who gets into the batch, who waits for room,
// and that stepping back never loses a token. The engine is a fake whose
// next token depends on everything the lane holds, so a wrong or missing
// cell changes the text.

import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { createLanes } = require('../../../electron/tengine/runtime/llama-lanes.js');

function setup({ count = 4, room = 1000, batchSize = 64 } = {}) {
  const cells = Array.from({ length: count }, () => []);
  const batches = [];
  const state = { fail: null, aborted: false };
  let last = [];
  const lanes = createLanes({
    count,
    room,
    batchSize,
    engine: {
      decode(items) {
        if (state.fail) return state.fail;
        batches.push(items);
        for (const it of items) {
          expect(it.pos).toBe(cells[it.seq].length);
          cells[it.seq].push(it.token);
        }
        expect(cells.reduce((n, c) => n + c.length, 0)).toBeLessThanOrEqual(room);
        last = items.map((it) => (it.logits ? cells[it.seq].reduce((h, t) => (h * 31 + t) % 9973, 7) : null));
        return 'ok';
      },
      drop(seq, from) {
        cells[seq].length = Math.min(cells[seq].length, from);
        return true;
      },
      aborted: () => state.aborted,
    },
  });
  const start = (lane, tokens, limit = 10) => {
    const job = { out: [], states: [], reused: null, stop: null, cancel: false };
    lanes.start({
      lane,
      tokens: tokens.slice(),
      limit,
      cancelled: () => job.cancel,
      onState: (waiting, reused) => { job.states.push(waiting); if (job.reused === null) job.reused = reused; },
      sample(index) {
        expect(last[index]).not.toBeNull();
        job.out.push(last[index]);
        return job.out.length >= limit ? 'limit' : { token: last[index] };
      },
      onDone: (stop, error) => { job.stop = stop; job.error = error; },
    });
    return job;
  };
  const drain = () => { let n = 0; while (lanes.step()) if (++n > 5000) throw new Error('never ends'); };
  return { lanes, start, drain, batches, cells, state };
}

const prompt = (seed, n) => Array.from({ length: n }, (_, i) => (seed * 100 + i) % 9973);
const alone = (tokens, limit) => { const s = setup(); const j = s.start(0, tokens, limit); s.drain(); return j.out; };

describe('lanes', () => {
  it('each text comes out as it would alone', () => {
    const s = setup();
    const jobs = [1, 2, 3, 4].map((n, lane) => s.start(lane, prompt(n, 10 * n), 5 + n));
    s.drain();
    jobs.forEach((j, i) => {
      expect(j.stop).toBe('limit');
      expect(j.out).toEqual(alone(prompt(i + 1, 10 * (i + 1)), 6 + i));
    });
    expect(Math.max(...s.batches.map((b) => new Set(b.map((x) => x.seq)).size))).toBe(4);
  });

  it('one that joins midway does not hold up the one that is writing', () => {
    const s = setup({ batchSize: 16 });
    const first = s.start(0, prompt(1, 10), 20);
    s.lanes.step();
    s.start(1, prompt(2, 100), 5);
    const before = first.out.length;
    for (let i = 0; i < 5; i++) s.lanes.step();
    expect(first.out.length).toBe(before + 5);
    expect(s.batches.every((b) => b.length <= 16)).toBe(true);
  });

  it('out of room, the newest steps back and still ends with the right text', () => {
    const s = setup({ room: 100 });
    const jobs = [1, 2, 3].map((n, lane) => s.start(lane, prompt(n, 20), 60));
    s.drain();
    expect(jobs.some((j) => j.states.includes(true))).toBe(true);
    jobs.forEach((j, i) => expect(j.out).toEqual(alone(prompt(i + 1, 20), 60)));
  });

  it('keeps the shared start of the next prompt', () => {
    const s = setup();
    s.start(0, prompt(1, 30), 2);
    s.drain();
    const next = [...prompt(1, 20), ...prompt(9, 5)];
    const j = s.start(0, next, 3);
    s.drain();
    expect(j.reused).toBe(20);
    expect(j.out).toEqual(alone(next, 3));
  });

  it('cancelling one ends only that one, waiting ones included', () => {
    const s = setup({ room: 60 });
    const a = s.start(0, prompt(1, 30), 20);
    const b = s.start(1, prompt(2, 30), 20);
    s.lanes.step();
    b.cancel = true;
    s.drain();
    expect(b.stop).toBe('cancel');
    expect(a.stop).toBe('limit');
    expect(a.out).toEqual(alone(prompt(1, 30), 20));
  });

  it('a failed decode ends all of them and forgets the context', () => {
    const s = setup();
    const jobs = [s.start(0, prompt(1, 10)), s.start(1, prompt(2, 10))];
    s.lanes.step();
    s.state.fail = 'error';
    s.drain();
    expect(jobs.map((j) => j.stop)).toEqual(['error', 'error']);
    expect(s.cells.every((c) => c.length === 0)).toBe(true);
    s.state.fail = null;
    const again = s.start(0, prompt(3, 10));
    s.drain();
    expect(again.out).toEqual(alone(prompt(3, 10), 10));
  });

  it('hands the first lane over and takes it back', () => {
    const s = setup();
    s.start(0, prompt(1, 30), 1);
    s.start(1, prompt(2, 30), 1);
    s.drain();
    expect(s.lanes.release()).toEqual(prompt(1, 30));
    expect(s.cells[1]).toEqual([]);
    s.lanes.adopt(null);
    expect(s.cells[0]).toEqual([]);
    const j = s.start(0, prompt(4, 12), 4);
    s.drain();
    expect(j.out).toEqual(alone(prompt(4, 12), 4));
  });
});
