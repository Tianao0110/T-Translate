// Shows a translation under every paragraph of the page: takes the runs
// segments.js finds, translates the ones on or near the screen a few at a
// time, and follows the page as it scrolls, loads more and rewrites itself.
// translate(texts) resolves one string per text (null: that one failed) and
// throws { code } when nothing can be translated now: the page then waits
// for resume(). stop() takes everything off the page again.

import { TAG, findRuns, placeOf, textOf, blockOf } from './segments.js';

const BATCH = 4;
const BATCH_CHARS = 1500;
const LANES = 2;
const AHEAD = 0.75; // screens translated below the visible one
const BEHIND = 0.25;
const SETTLE_MS = 300;
const SETTLE_MAX_MS = 1500;
const MAX_REMOVED = 3; // the page took a translation off this often: leave it
const CLAMP_DEPTH = 3;
const LOOK = ['color', 'font-size', 'font-weight'];

function runRect(run) {
  const range = run.block.ownerDocument.createRange();
  range.setStartBefore(run.nodes[0]);
  range.setEndAfter(run.nodes[run.nodes.length - 1]);
  return range.getBoundingClientRect();
}

export function createPageTranslator({ translate, onStatus = () => {}, doc = document, rectOf = runRect, logger = console }) {
  const win = doc.defaultView;
  const known = new Map(); // text → translation, kept between stop and start
  let lang = null;
  let on = false;
  let paused = null; // the code translate() threw
  let generation = 0;
  let lanes = 0;
  let emptyBatches = 0;
  let runs = new Set(); // { block, nodes, text, state: idle | busy | done | same | failed, el, readyAt }
  let claims = new WeakMap(); // text node → its run
  let byBlock = new Map();
  let churn = new WeakMap(); // block → times its text changed
  let removed = new Map(); // text → times the page took its translation off
  let unclamped = [];
  let visible = new Set();
  let roots = new Set();
  let dirty = new Set();
  let settleTimer = null;
  let dirtySince = 0;
  let laterTimer = null;
  let scrollTimer = null;
  let intersections = null;
  let mutations = null;

  function report() {
    const count = (state) => [...runs].filter((r) => r.state === state).length;
    onStatus({ working: lanes > 0, paused, found: runs.size, translated: count('done'), failed: count('failed') });
  }

  // ---- translations on the page

  // A line clamp would hide the text pushed down by the translation.
  function unclamp(block) {
    for (let el = block, i = 0; el && i < CLAMP_DEPTH; el = el.parentElement, i++) {
      const s = win.getComputedStyle(el);
      const props = [];
      if (s.webkitLineClamp && s.webkitLineClamp !== 'none') props.push(['-webkit-line-clamp', 'none']);
      if (s.overflowY === 'hidden' && s.maxHeight && s.maxHeight !== 'none') props.push(['max-height', 'none']);
      if (props.length) unclamped.push({ el, style: el.getAttribute('style') });
      for (const [name, value] of props) el.style.setProperty(name, value, 'important');
    }
  }

  // The look of the run's longest piece, where the place it goes to has another.
  function matchLook(el, run) {
    const longest = run.nodes.reduce((a, b) => (b.data.trim().length > a.data.trim().length ? b : a));
    if (!longest.parentElement || !el.parentElement) return;
    const want = win.getComputedStyle(longest.parentElement);
    const has = win.getComputedStyle(el.parentElement);
    for (const name of LOOK) if (want.getPropertyValue(name) !== has.getPropertyValue(name)) el.style.setProperty(name, want.getPropertyValue(name), 'important');
  }

  function show(run, text) {
    const { after, beforeBreak } = placeOf(run);
    const el = doc.createElement(TAG);
    el.lang = lang;
    el.dir = 'auto';
    el.setAttribute('translate', 'no');
    el.style.setProperty('display', beforeBreak ? 'inline' : 'block', 'important');
    el.style.setProperty('white-space', 'pre-line', 'important');
    if (beforeBreak) el.append(doc.createElement('br'));
    else el.style.setProperty('margin', '0.25em 0 0.35em', 'important');
    el.append(text);
    after.parentNode.insertBefore(el, after.nextSibling);
    matchLook(el, run);
    run.el = el;
    unclamp(run.block);
  }

  function settle(run, text) {
    if (text === null || text === undefined) {
      run.state = 'failed';
      return;
    }
    known.set(run.text, text);
    if (!runs.has(run)) return;
    if (!text.trim() || text.trim() === run.text) {
      run.state = 'same';
      return;
    }
    run.state = 'done';
    show(run, text);
  }

  // ---- what to translate next

  // Runs on screen first, then the ones coming up, in reading order.
  function takeBatch() {
    const h = win.innerHeight;
    const near = [];
    let wait = Infinity;
    const t = Date.now();
    for (const block of visible) {
      for (const run of byBlock.get(block) || []) {
        if (run.state !== 'idle') continue;
        if (run.readyAt > t) {
          wait = Math.min(wait, run.readyAt - t);
          continue;
        }
        const r = rectOf(run);
        if ((r.width || r.height) && r.bottom > -BEHIND * h && r.top < (1 + AHEAD) * h) near.push({ run, above: r.bottom < 0, top: r.top });
      }
    }
    if (!near.length && wait < Infinity) {
      clearTimeout(laterTimer);
      laterTimer = setTimeout(pump, wait);
    }
    near.sort((a, b) => a.above - b.above || a.top - b.top);
    const batch = [];
    let chars = 0;
    for (const { run } of near) {
      if (batch.length && (batch.length >= BATCH || chars + run.text.length > BATCH_CHARS)) break;
      batch.push(run);
      chars += run.text.length;
    }
    return batch;
  }

  async function translateBatch(batch) {
    const gen = generation;
    for (const run of batch) run.state = 'busy';
    let out;
    try {
      out = await translate(batch.map((run) => run.text));
    } catch (e) {
      if (gen !== generation) return;
      for (const run of batch) run.state = 'idle';
      paused = e?.code || 'translate-failed';
      return;
    }
    if (gen !== generation) return;
    batch.forEach((run, i) => settle(run, out[i]));
    // Nothing comes back at all: the source is down, stop asking.
    emptyBatches = batch.every((run) => run.state === 'failed') ? emptyBatches + 1 : 0;
    if (emptyBatches >= LANES) paused = 'translate-failed';
  }

  function pump() {
    if (!on) return;
    while (!paused && lanes < LANES) {
      const batch = takeBatch();
      if (!batch.length) break;
      const gen = generation;
      lanes += 1;
      translateBatch(batch)
        .catch((e) => logger.warn?.(`[T-Caption] page translation: ${e.message}`))
        .finally(() => {
          if (gen !== generation) return;
          lanes -= 1;
          pump();
        });
    }
    report();
  }

  // ---- following the page

  function drop(run) {
    runs.delete(run);
    for (const n of run.nodes) if (claims.get(n) === run) claims.delete(n);
    run.el?.remove();
    const rest = byBlock.get(run.block);
    rest?.delete(run);
    if (rest && !rest.size) {
      byBlock.delete(run.block);
      visible.delete(run.block);
      intersections.unobserve(run.block);
    }
  }

  function add(found) {
    const run = { ...found, state: 'idle', el: null, readyAt: 0 };
    const changes = churn.get(run.block) || 0;
    if (changes > 2) run.readyAt = Date.now() + Math.min(30000, 500 * 2 ** changes);
    if ((removed.get(run.text) || 0) >= MAX_REMOVED) run.state = 'same';
    runs.add(run);
    for (const n of run.nodes) claims.set(n, run);
    if (!byBlock.has(run.block)) {
      byBlock.set(run.block, new Set());
      intersections.observe(run.block);
    }
    byBlock.get(run.block).add(run);
    if (run.state === 'idle' && known.has(run.text)) settle(run, known.get(run.text));
  }

  function scan(root) {
    for (const found of findRuns(root, { onRoot: watch })) {
      const had = new Set(found.nodes.map((n) => claims.get(n)).filter(Boolean));
      if (had.size === 1 && [...had][0].text === found.text && [...had][0].nodes.length === found.nodes.length) continue;
      if (had.size) churn.set(found.block, (churn.get(found.block) || 0) + 1);
      for (const run of had) drop(run);
      add(found);
    }
  }

  const intact = (run) => run.nodes.every((n) => n.isConnected) && textOf(run.nodes) === run.text && (!run.el || run.el.isConnected);

  function rescan() {
    clearTimeout(settleTimer);
    settleTimer = null;
    dirtySince = 0;
    if (!on) return;
    const blocks = new Set();
    for (const node of dirty) {
      const block = node.isConnected ? (node.nodeType === 1 ? blockOf(node) : node.host || blockOf(node)) : null;
      if (block) blocks.add(block);
    }
    dirty = new Set();
    for (const run of [...runs]) {
      if (intact(run)) continue;
      if (run.el && !run.el.isConnected && run.block.isConnected) removed.set(run.text, (removed.get(run.text) || 0) + 1);
      else if (run.block.isConnected) churn.set(run.block, (churn.get(run.block) || 0) + 1);
      drop(run);
      if (run.block.isConnected) blocks.add(run.block);
    }
    for (const block of blocks) {
      let inside = false;
      for (let p = block.parentElement; p && !inside; p = p.parentElement) inside = blocks.has(p);
      if (!inside) scan(block);
    }
    pump();
  }

  const ours = (n) => n.localName === TAG;
  // One of our own elements, taken off by the page rather than by drop().
  const isLost = (n) => ours(n) && [...runs].some((run) => run.el === n);

  function onMutations(records) {
    for (const m of records) {
      if (m.type === 'characterData') {
        if (m.target.parentNode) dirty.add(m.target.parentNode);
        continue;
      }
      if (ours(m.target)) continue;
      const added = [...m.addedNodes].filter((n) => (n.nodeType === 1 || n.nodeType === 3) && !ours(n));
      // A block added to a list: only it is read, not the whole list again.
      for (const n of added) dirty.add(n.nodeType === 1 ? n : m.target);
      if (!added.length && [...m.removedNodes].some((n) => !ours(n) || isLost(n))) dirty.add(m.target);
    }
    if (!dirty.size) return;
    const t = Date.now();
    dirtySince ||= t;
    clearTimeout(settleTimer);
    settleTimer = setTimeout(rescan, Math.max(0, Math.min(SETTLE_MS, dirtySince + SETTLE_MAX_MS - t)));
  }
  function watch(root) {
    if (roots.has(root)) return;
    roots.add(root);
    mutations.observe(root, { childList: true, characterData: true, subtree: true });
  }

  function onScroll() {
    scrollTimer ??= setTimeout(() => {
      scrollTimer = null;
      pump();
    }, 150);
  }

  // How many paragraphs there are to translate so far.
  function start(targetLang) {
    if (on) return runs.size;
    on = true;
    if (lang !== targetLang) known.clear();
    lang = targetLang;
    paused = null;
    emptyBatches = 0;
    const margin = `${BEHIND * 100}% 0px ${AHEAD * 100}% 0px`;
    intersections = new win.IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting && byBlock.has(e.target)) visible.add(e.target);
          else visible.delete(e.target);
        }
        pump();
      },
      { rootMargin: margin, scrollMargin: margin }
    );
    mutations = new win.MutationObserver(onMutations);
    watch(doc.body);
    doc.addEventListener('scroll', onScroll, { capture: true, passive: true });
    scan(doc.body);
    return runs.size;
  }

  function stop() {
    if (!on) return;
    on = false;
    generation += 1;
    lanes = 0;
    for (const t of [settleTimer, laterTimer, scrollTimer]) clearTimeout(t);
    settleTimer = laterTimer = scrollTimer = null;
    mutations.disconnect();
    intersections.disconnect();
    doc.removeEventListener('scroll', onScroll, { capture: true });
    for (const run of runs) run.el?.remove();
    for (const { el, style } of unclamped.reverse()) {
      if (style === null) el.removeAttribute('style');
      else el.setAttribute('style', style);
    }
    unclamped = [];
    runs = new Set();
    claims = new WeakMap();
    byBlock = new Map();
    churn = new WeakMap();
    removed = new Map();
    visible = new Set();
    roots = new Set();
    dirty = new Set();
  }

  // Goes on after a pause; what failed is tried again.
  function resume() {
    if (!on) return;
    paused = null;
    emptyBatches = 0;
    for (const run of runs) if (run.state === 'failed') run.state = 'idle';
    pump();
  }

  return {
    start,
    stop,
    resume,
    get on() {
      return on;
    },
  };
}
