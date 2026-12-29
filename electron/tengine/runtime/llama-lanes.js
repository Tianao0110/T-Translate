// Several generations sharing one context: every step decodes one batch that
// carries the next token of each lane plus as much waiting prompt as fits.
// A lane is a llama sequence id; the lanes draw on one pool of `room` cells.
// Knows nothing about FFI: `engine` (llama-session.js) decodes and samples.
//
// engine = {
//   decode(items)      items [{ token, pos, seq, logits }] -> 'ok' | 'aborted' | 'error'
//   drop(seq, from)    forgets seq from that position on -> false when it can only forget all
//   aborted()          true once the whole step loop has to stop
// }
// job = { lane, tokens, limit, sample(batchIndex) -> stop reason or { token },
//         cancelled(), onState(waiting), onDone(stop, error) }

// Shared prompt prefixes shorter than this are not worth keeping.
const MIN_REUSE_TOKENS = 8;
// Cells a lane wants free beyond its prompt before it joins.
const HEADROOM_TOKENS = 256;

function commonPrefixLength(a, b) {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  return i;
}

function createLanes({ count, room, batchSize, engine }) {
  const held = Array.from({ length: count }, () => []); // tokens in the context, per lane
  let active = []; // jobs in the step loop, oldest first
  let waiting = []; // jobs without room yet, in order

  const forget = (lane) => {
    if (!held[lane].length) return;
    engine.drop(lane, 0);
    held[lane] = [];
  };
  // Cells taken: what the active jobs hold or are about to, plus the rest.
  const used = () => active.reduce((n, j) => n + j.tokens.length, 0)
    + held.reduce((n, h, lane) => n + (active.some((j) => j.lane === lane) ? 0 : h.length), 0);

  // Forgets lanes that are not working until `need` more cells fit.
  function makeRoom(need, except = -1) {
    for (let lane = 0; lane < count && used() + need > room; lane++) {
      if (lane !== except && !active.some((j) => j.lane === lane)) forget(lane);
    }
    return used() + need <= room;
  }

  function admit() {
    while (waiting.length) {
      const job = waiting[0];
      const { lane, tokens } = job;
      const keep = Math.min(commonPrefixLength(held[lane], tokens), tokens.length - 1);
      const extra = tokens.length - held[lane].length + Math.min(job.limit, HEADROOM_TOKENS);
      if (!makeRoom(extra, lane) && active.length) return;
      if (keep >= MIN_REUSE_TOKENS && engine.drop(lane, keep)) held[lane] = held[lane].slice(0, keep);
      else forget(lane);
      waiting.shift();
      active.push(job);
      job.onState(false, held[lane].length);
    }
  }

  // The newest job gives its cells back and re-reads its text later.
  function preempt() {
    while (active.length > 1 && !makeRoom(0)) {
      const job = active.pop();
      forget(job.lane);
      waiting.unshift(job);
      job.onState(true, 0);
    }
  }

  function finish(job, stop, error = null) {
    active = active.filter((j) => j !== job);
    waiting = waiting.filter((j) => j !== job);
    job.onDone(stop, error);
  }

  // One token each for the lanes that are writing, then prompts, in order.
  function buildBatch() {
    const items = [];
    const ends = [];
    const pending = (j) => j.tokens.length - held[j.lane].length;
    const order = [...active].sort((a, b) => (pending(a) === 1 ? 0 : 1) - (pending(b) === 1 ? 0 : 1));
    for (const job of order) {
      const from = held[job.lane].length;
      const to = Math.min(job.tokens.length, from + batchSize - items.length);
      for (let pos = from; pos < to; pos++) {
        items.push({ token: job.tokens[pos], pos, seq: job.lane, logits: pos === job.tokens.length - 1 });
      }
      if (to === job.tokens.length && to > from) ends.push({ job, index: items.length - 1 });
      if (items.length === batchSize) break;
    }
    return { items, ends };
  }

  // One round. Returns true while there is work left.
  function step() {
    for (const job of [...active, ...waiting]) if (engine.aborted() || job.cancelled()) finish(job, 'cancel');
    admit();
    preempt();
    if (!active.length) return waiting.length > 0;

    const { items, ends } = buildBatch();
    const outcome = engine.decode(items);
    if (outcome !== 'ok') {
      for (const job of [...active]) finish(job, outcome === 'aborted' ? 'cancel' : 'error', outcome);
      if (outcome === 'error') held.forEach((_, lane) => { engine.drop(lane, 0); held[lane] = []; });
      return waiting.length > 0;
    }
    for (const it of items) held[it.seq].push(it.token);
    for (const { job, index } of ends) {
      const next = job.sample(index);
      if (typeof next === 'string') finish(job, next);
      else job.tokens.push(next.token);
    }
    return active.length + waiting.length > 0;
  }

  return {
    // At most one job per lane at a time; the caller picks a free one.
    start(job) {
      waiting.push(job);
    },
    step,
    busy: () => active.length,
    // Hands lane 0 to a caller that works alone: the tokens it holds, with
    // every other lane forgotten.
    release() {
      for (let lane = 1; lane < count; lane++) forget(lane);
      const tokens = held[0];
      held[0] = [];
      return tokens.length ? tokens : null;
    },
    // Takes lane 0 back with what it holds now; null = unknown.
    adopt(tokens) {
      if (!tokens) engine.drop(0, 0);
      held[0] = tokens ? tokens.slice() : [];
    },
    close() {
      for (const job of [...active, ...waiting]) finish(job, 'cancel');
    },
  };
}

module.exports = { createLanes, commonPrefixLength, MIN_REUSE_TOKENS };
