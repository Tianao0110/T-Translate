// LLM host: the llama.cpp runtime in its own utilityProcess. This process
// keeps one worker_thread (tengine/runtime/worker.js) where every FFI call
// runs synchronously; this thread only relays messages, decides what the
// worker runs next (host-queue.js: one request at a time, or several text
// generations side by side when the loaded model has lanes), owns the shared
// abort flags, and runs the stall watchdog. A native fault takes this process, not the app; the host
// manager rejects in-flight requests and respawns on demand.
//
// Protocol (main -> host):
//   {type:'init', runtimeDir, firstTokenMs?, stallMs?}
//   {type:'load-model', id, reqId, file, options}      progress events, then result {info}
//   {type:'generate', id, reqId, system?, user?, prompt?, maxTokens?, sampler?}
//                                                     token events, then result {text, stop, ...numbers}
//   {type:'generate', id, reqId, image | audio, ...}  the vision / speech slots (runtime/worker.js)
//   {type:'cancel', reqId}                            aborts that request (running or queued)
//   {type:'unload-model', id}                         result {}
//   {type:'probe', id, reqId, file, options}          result {report}
//   {type:'health', id, reqId, file, options}         result {ok, provider, device, fallback, loadMs, firstMs, tokPerSec}
//   {type:'metrics', id}                              result {rss, model, devices}
//   {type:'shutdown'}
// (host -> main):
//   {type:'ready', info}                              runtime loaded: build, version, devices
//   {type:'result', id, ok, value?, error?:{message, code}}
//   {type:'progress', id, reqId, value}   {type:'token', id, reqId, text}   {type:'stall', id, reqId, phase}
//   {type:'log', level, message}

const path = require('path');
const { Worker } = require('worker_threads');
const { createHostQueue, MAX_LANES } = require('./host-queue');

const port = process.parentPort;
const post = (m) => port.postMessage(m);
const log = (level, message) => post({ type: 'log', level, message });

const WORKER_REQUEST_TYPES = new Set(['load-model', 'generate', 'unload-model', 'probe', 'health', 'metrics']);
// Worker reply type -> request type it answers.
const REPLY_OF = { model: 'load-model', done: 'generate', unloaded: 'unload-model', probed: 'probe', health: 'health', metrics: 'metrics' };

let worker = null;
// [0] stops whatever the worker is doing, [1 + lane] only that lane.
const abortFlag = new SharedArrayBuffer(4 * (1 + MAX_LANES));
const flag = new Int32Array(abortFlag);
let watchdog = null;

const queue = createHostQueue({
  send: (entry) => {
    const { id, ...msg } = entry.msg;
    worker.postMessage({ ...msg, reqId: entry.reqId, ...(entry.lane === null ? {} : { lane: entry.lane }) });
  },
  setFlag: (index, value) => Atomics.store(flag, index, value),
});

function fail(id, code, message) {
  post({ type: 'result', id, ok: false, error: { message, code } });
}

function startWorker() {
  worker = new Worker(path.join(__dirname, '..', '..', 'tengine', 'runtime', 'worker.js'), { workerData: { abortFlag } });
  worker.on('message', onWorkerMessage);
  worker.on('error', (e) => {
    log('error', `runtime thread failed: ${e.message}`);
    process.exit(3);
  });
  worker.on('exit', (code) => {
    if (code !== 0) {
      log('error', `runtime thread exited with ${code}`);
      process.exit(3);
    }
  });
}

// Answers the request the reply belongs to.
function relay(r, reply) {
  if (reply.ok === false || (reply.type === 'probed' && !reply.report)) {
    fail(r.id, reply.error?.code || 'LLM_FAILED', reply.error?.message || `${r.type} failed`);
    return;
  }
  let value = reply.value !== undefined ? reply.value : reply.result !== undefined ? reply.result : reply.info !== undefined ? reply.info : reply.report !== undefined ? { report: reply.report } : reply;
  if (reply.type === 'metrics') {
    const { type, reqId, lanes, ...rest } = reply;
    value = rest;
  }
  if (r.type === 'generate' && r.stalled && value && value.stop === 'cancel') value = { ...value, stop: 'stall' };
  post({ type: 'result', id: r.id, ok: true, value });
}

function onWorkerMessage(m) {
  if (m.type === 'log') {
    log(m.level, m.message);
    return;
  }
  // Answered by the init listener.
  if (m.type === 'runtime') return;
  if (m.type === 'token') {
    const r = queue.touch(m.reqId, { token: true });
    if (r) post({ type: 'token', id: r.id, reqId: m.reqId, text: m.text });
    return;
  }
  if (m.type === 'progress') {
    const r = queue.touch(m.reqId);
    if (r) post({ type: 'progress', id: r.id, reqId: m.reqId, value: m.value });
    return;
  }
  if (m.type === 'lane') {
    queue.touch(m.reqId, { waiting: m.waiting });
    return;
  }
  if (m.type === 'shutdown-ack') {
    process.exit(0);
    return;
  }
  const answers = REPLY_OF[m.type];
  if (!answers) {
    log('warn', `unexpected runtime message ${m.type}`);
    return;
  }
  const r = queue.take(m.reqId, answers);
  if (!r) {
    log('warn', `stray ${m.type} reply`);
    return;
  }
  relay(r, m);
  queue.next(m.lanes);
}

function checkStall() {
  for (const { entry, phase } of queue.stalled()) post({ type: 'stall', id: entry.id, reqId: entry.reqId, phase });
}

function cancel(reqId) {
  const q = queue.cancel(reqId);
  if (q) fail(q.id, 'LLM_CANCELLED', 'cancelled before it started');
}

function handle(msg) {
  if (!msg || !msg.type) return;
  switch (msg.type) {
    case 'init': {
      queue.setLimits(msg);
      startWorker();
      const onRuntime = (m) => {
        if (m.type !== 'runtime') return;
        worker.off('message', onRuntime);
        if (!m.ok) {
          log('error', `runtime failed: ${m.error.message}`);
          process.exit(2);
          return;
        }
        watchdog = setInterval(checkStall, 1000);
        post({ type: 'ready', info: m.info });
      };
      worker.on('message', onRuntime);
      worker.postMessage({ type: 'load-runtime', dir: msg.runtimeDir });
      return;
    }
    case 'cancel':
      cancel(msg.reqId);
      return;
    case 'shutdown':
      if (watchdog) clearInterval(watchdog);
      if (worker) {
        worker.postMessage({ type: 'shutdown' });
        setTimeout(() => process.exit(0), 2000).unref();
      } else {
        process.exit(0);
      }
      return;
    default:
      if (!WORKER_REQUEST_TYPES.has(msg.type)) {
        log('warn', `unknown message ${msg.type}`);
        return;
      }
      if (!worker) {
        fail(msg.id, 'LLM_RUNTIME_NOT_LOADED', 'host not initialised');
        return;
      }
      queue.push({ id: msg.id, reqId: msg.reqId || `r${msg.id}`, type: msg.type, msg });
  }
}

port.on('message', (e) => {
  try {
    handle(e.data);
  } catch (err) {
    log('error', `handler failed: ${err.message}`);
  }
});
