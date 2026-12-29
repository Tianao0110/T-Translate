// What the runtime thread works on: strictly in order, one request at a
// time, except that text generations run side by side when the loaded model
// has lanes. Also says which running ones have gone quiet. Messages and
// flags leave through the callbacks; nothing here touches a process.

const MAX_LANES = 8;

// Image, audio and compose requests need the context to themselves.
const canShare = ({ type, msg }) => type === 'generate' && msg.image === undefined && msg.audio === undefined && !msg.compose;

// send(entry): entry.lane is the lane to use, null = alone.
// setFlag(index, value): 0 stops everything, 1 + lane stops that lane.
function createHostQueue({ send, setFlag, now = Date.now }) {
  const waiting = [];
  const running = new Map(); // reqId -> entry
  let lanes = 1;
  let halting = false; // flag 0 is up: nothing joins until all have ended
  let firstTokenMs = 60000;
  let stallMs = 15000;

  function freeLane() {
    const taken = new Set([...running.values()].map((r) => r.lane));
    if (taken.has(null)) return -1;
    for (let i = 0; i < lanes; i++) if (!taken.has(i)) return i;
    return -1;
  }

  function pump() {
    if (halting && running.size) return;
    halting = false;
    while (waiting.length) {
      const shares = lanes > 1 && canShare(waiting[0]);
      const lane = shares ? freeLane() : null;
      if (shares ? lane < 0 : running.size > 0) return;
      const entry = { ...waiting.shift(), lane, lastTokenAt: now(), tokens: 0, waiting: false, stalled: false };
      if (!running.size) setFlag(0, 0);
      if (lane !== null) setFlag(1 + lane, 0);
      running.set(entry.reqId, entry);
      send(entry);
    }
  }

  return {
    setLimits(limits) {
      if (limits.firstTokenMs) firstTokenMs = limits.firstTokenMs;
      if (limits.stallMs) stallMs = limits.stallMs;
    },
    // entry: { id, reqId, type, msg }
    push(entry) {
      waiting.push(entry);
      pump();
    },
    // A sign of life; null when the request is not running.
    touch(reqId, { token = false, waiting: isWaiting } = {}) {
      const r = running.get(reqId);
      if (!r) return null;
      if (token) r.tokens++;
      if (isWaiting !== undefined) r.waiting = isWaiting;
      r.lastTokenAt = now();
      return r;
    },
    // Ends a running request; null when none of that type runs by that id.
    take(reqId, type) {
      const r = running.get(reqId);
      if (!r || r.type !== type) return null;
      running.delete(reqId);
      return r;
    },
    // After a reply: how many lanes the model has now, and on with the rest.
    next(laneCount = 1) {
      lanes = Math.max(1, Math.min(MAX_LANES, laneCount));
      pump();
    },
    // Stops a running request, or takes a waiting one out and returns it.
    cancel(reqId) {
      const r = running.get(reqId);
      if (r) {
        setFlag(r.lane === null ? 0 : 1 + r.lane, 1);
        return null;
      }
      const i = waiting.findIndex((q) => q.reqId === reqId);
      return i >= 0 ? waiting.splice(i, 1)[0] : null;
    },
    // Generations with no first token within firstTokenMs (prompt processing
    // on a slow CPU included), or none for stallMs after that: stopped, and
    // their result will say 'stall'. A lane waiting for room is not counted.
    // Loads are covered by the timeouts on the main side.
    stalled() {
      const out = [];
      const live = [...running.values()].filter((r) => r.type === 'generate' && !r.waiting);
      for (const r of live) {
        if (r.stalled || now() - r.lastTokenAt <= (r.tokens === 0 ? firstTokenMs : stallMs)) continue;
        r.stalled = true;
        setFlag(r.lane === null ? 0 : 1 + r.lane, 1);
        out.push({ entry: r, phase: r.tokens === 0 ? 'first-token' : 'stream' });
      }
      // All of them quiet: the batch itself hangs, and only this reaches it.
      if (out.length && live.every((r) => r.stalled)) {
        halting = true;
        setFlag(0, 1);
      }
      return out;
    },
  };
}

module.exports = { createHostQueue, MAX_LANES };
