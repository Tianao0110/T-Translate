// Voice host: GPT-SoVITS voices (./gsv + onnxruntime-node) in their own
// utilityProcess. The main process resolves the base pack and the voice pack
// to absolute paths; this side loads one voice at a time and streams speech.
// Its adapter is tengine/engines/voice.js. Design notes: docs/design/listen.md.
//
// Protocol (main -> host):
//   {type:'init', provider:'cpu'|'webgpu'}
//   {type:'load', id, pack}                   load (or keep) the voice, reply with its info
//   {type:'generate', id, ttsId, text, pack}  stream tts-chunk events, then reply with totals
//   {type:'cancel', ttsId}
//   {type:'unload'}                           drop the voice's sessions
//   {type:'set-provider', provider}           drops the voice, the next load uses it
//   {type:'shutdown'}
// pack: {id, base:{ids, bert, g2pw, frontend}, voice:{enc, fsdec, sdec, vits, ref, spec, sv, refBert?}}
// (host -> main):
//   {type:'ready'}
//   {type:'result', id, ok, value?, error?:{message, code}}
//   {type:'tts-chunk', ttsId, samples, sampleRate, progress}
//   {type:'log', level, message}

const port = process.parentPort;
const log = (level, message) => port.postMessage({ type: 'log', level, message });

let provider = 'cpu';
let ort = null;
let frontend = null;
let frontendDir = null;
let voice = null; // { packId, voice, info } once loaded
let chain = Promise.resolve();
const cancelled = new Set();

function ensureFrontend(base) {
  if (frontend) {
    if (frontendDir !== base.frontend) throw Object.assign(new Error('base pack changed'), { code: 'VOICE_BASE_CHANGED' });
    return frontend;
  }
  ort = ort || require('onnxruntime-node');
  const { createFrontend } = require('./gsv/frontend');
  frontend = createFrontend({ dataDir: base.frontend, ort, g2pwModel: base.g2pw });
  frontendDir = base.frontend;
  return frontend;
}

async function dropVoice() {
  const v = voice;
  voice = null;
  if (v) await v.voice.release();
}

// Runs inside the queue only.
async function ensureVoice(pack) {
  if (!pack?.id || !pack.base || !pack.voice) throw Object.assign(new Error('bad voice pack'), { code: 'VOICE_BAD_PACK' });
  if (voice && voice.packId === pack.id) return voice;
  const fe = ensureFrontend(pack.base);
  await dropVoice();
  const { createVoice } = require('./gsv/synth');
  const v = createVoice({ ort, frontend: fe, provider, log, paths: { bert: pack.base.bert, ...pack.voice } });
  try {
    const info = await v.load();
    log('info', `voice ${pack.id} loaded in ${info.loadMs} ms on ${info.provider}`);
    voice = { packId: pack.id, voice: v, info };
    return voice;
  } catch (e) {
    await v.release();
    throw e;
  }
}

// Loads, swaps and syntheses share one queue, so a swap never frees a voice mid-sentence.
function queued(fn) {
  const run = chain.then(fn);
  chain = run.catch(() => {});
  return run;
}

function generate(msg) {
  const ttsId = String(msg.ttsId || '');
  const text = typeof msg.text === 'string' ? msg.text.trim() : '';
  if (!ttsId || !text) return Promise.reject(Object.assign(new Error('empty request'), { code: 'VOICE_EMPTY' }));
  return queued(async () => {
    if (cancelled.delete(ttsId)) return { cancelled: true, audioS: 0, genMs: 0 };
    const v = await ensureVoice(msg.pack);
    const t0 = Date.now();
    const r = await v.voice.speak(text, {
      isCancelled: () => cancelled.has(ttsId),
      onChunk: (c) => port.postMessage({ type: 'tts-chunk', ttsId, ...c }),
    });
    cancelled.delete(ttsId);
    const genMs = Date.now() - t0;
    log('info', `tts ${v.packId} ${r.audioS.toFixed(2)}s in ${genMs}ms${r.cancelled ? ' (cancelled)' : ''}`);
    return { ...r, genMs };
  });
}

async function reply(id, fn) {
  try {
    const value = await fn();
    port.postMessage({ type: 'result', id, ok: true, value });
  } catch (e) {
    port.postMessage({ type: 'result', id, ok: false, error: { message: e.message, code: e.code || 'VOICE_FAILED' } });
  }
}

async function handle(msg) {
  switch (msg.type) {
    case 'init':
      provider = msg.provider === 'webgpu' ? 'webgpu' : 'cpu';
      port.postMessage({ type: 'ready' });
      return;
    case 'set-provider': {
      const next = msg.provider === 'webgpu' ? 'webgpu' : 'cpu';
      if (next !== provider) {
        provider = next;
        queued(dropVoice).catch(() => {});
      }
      return;
    }
    case 'load':
      return reply(msg.id, () => queued(async () => (await ensureVoice(msg.pack)).info));
    case 'generate':
      return reply(msg.id, () => generate(msg));
    case 'cancel':
      if (msg.ttsId) cancelled.add(String(msg.ttsId));
      return;
    case 'unload':
      queued(dropVoice).catch(() => {});
      return;
    case 'shutdown':
      process.exit(0);
      return;
    default:
      log('warn', `unknown message ${msg.type}`);
  }
}

port.on('message', (e) => {
  handle(e.data).catch((err) => log('error', `handler failed: ${err.message}`));
});
