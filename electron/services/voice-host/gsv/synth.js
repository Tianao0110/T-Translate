// One GPT-SoVITS v2ProPlus voice on onnxruntime-node: sentence -> frontend
// phones -> BERT features -> T2S autoregressive decoding -> VITS -> PCM.
// The decoder always runs on the CPU (it is called once per token); BERT and
// VITS take the GPU when the provider is 'webgpu' and fall back to the CPU for
// good if it fails. Design notes: docs/design/listen.md.

const fs = require('fs');
const { splitSentences } = require('./sentences');

const EOS = 1024;
const TOP_K = 15;
const REP_PENALTY = 1.35;
const MIN_TOKENS_BEFORE_EOS = 11;
const MAX_TOKENS = 1500;
const BERT_DIM = 1024;
const DECODER_THREADS = 4;
const SENTENCE_GAP_S = 0.3;
const RE_HAN = /\p{Script=Han}/u;

function readF32(file) {
  const b = fs.readFileSync(file);
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
}

// Top-k 15, repetition penalty 1.35, temperature 1, exponential-race sampling.
function sampleToken(logitsIn, prev, allowEos, random = Math.random) {
  const V = allowEos ? logitsIn.length : logitsIn.length - 1;
  const logits = Float32Array.from(logitsIn.subarray(0, V));
  for (const t of new Set(prev)) {
    if (t >= V) continue;
    logits[t] = logits[t] < 0 ? logits[t] * REP_PENALTY : logits[t] / REP_PENALTY;
  }
  const pivot = Float32Array.from(logits).sort()[V - TOP_K];
  let max = -Infinity;
  for (let i = 0; i < V; i++) {
    if (logits[i] < pivot) logits[i] = -Infinity;
    if (logits[i] > max) max = logits[i];
  }
  const p = new Float64Array(V);
  let sum = 0;
  for (let i = 0; i < V; i++) {
    p[i] = Math.exp(logits[i] - max);
    sum += p[i];
  }
  let best = -1;
  let bestScore = -Infinity;
  for (let i = 0; i < V; i++) {
    if (!p[i]) continue;
    const score = p[i] / sum / -Math.log(1 - random());
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  let argmax = 0;
  for (let i = 1; i < V; i++) if (logitsIn[i] > logitsIn[argmax]) argmax = i;
  return { token: best, argmax };
}

// Scales a chunk down only when it would clip.
function limitPeak(audio) {
  let peak = 0;
  for (let i = 0; i < audio.length; i++) peak = Math.max(peak, Math.abs(audio[i]));
  if (peak <= 1) return audio;
  const out = new Float32Array(audio.length);
  for (let i = 0; i < audio.length; i++) out[i] = audio[i] / peak;
  return out;
}

// paths: { bert, enc, fsdec, sdec, vits, ref, spec, sv, refBert? } (refBert:
// the reference text's BERT features, absent for an English reference);
// provider 'cpu' | 'webgpu'.
function createVoice({ ort, frontend, paths, provider = 'cpu', log = () => {} }) {
  const i64 = (arr, dims) => new ort.Tensor('int64', BigInt64Array.from(arr, (v) => BigInt(v)), dims);
  // logSeverityLevel 3: errors only, not WebGPU's per-load node-placement notice.
  const common = { graphOptimizationLevel: 'all', logSeverityLevel: 3 };
  const cpuDecoder = { ...common, executionProviders: ['cpu'], intraOpNumThreads: DECODER_THREADS };
  const cpuOption = { ...common, executionProviders: ['cpu'] };
  const gpuOption = { ...common, executionProviders: ['webgpu'] };

  let ref = null;
  let spec = null;
  let sv = null;
  let refBert = null; // Float32Array [1024 * refN] or null
  let bert = null;
  let enc = null;
  let fsdec = null;
  let sdec = null;
  let vits = null;
  let layers = 0;
  let runsOn = 'cpu';
  let fallback = null;

  async function bertFeatures(parts, n) {
    const feat = new Float32Array(BERT_DIM * n);
    let col = 0;
    for (const p of parts) {
      if (p.lang === 'zh') {
        const ids = frontend.bertIds(p.norm);
        const L = ids.length;
        const out = await bert.run({
          input_ids: i64(ids, [1, L]),
          attention_mask: i64(new Array(L).fill(1), [1, L]),
          token_type_ids: i64(new Array(L).fill(0), [1, L]),
        });
        const h = out.hidden.data;
        let c = col;
        p.word2ph.forEach((reps, ci) => {
          for (let r = 0; r < reps; r++, c++) {
            for (let d = 0; d < BERT_DIM; d++) feat[d * n + c] = h[(ci + 1) * BERT_DIM + d];
          }
        });
      }
      col += p.phones.length;
    }
    return feat;
  }

  function vitsRun(phones, pred) {
    return vits.run({
      text_seq: i64(phones, [1, phones.length]),
      pred_semantic: i64(pred, [1, 1, pred.length]),
      refer: spec,
      sv_emb: sv,
    });
  }

  // Returns null when cancelled mid-way.
  async function synthSentence(sentence, lang, isCancelled) {
    const fe = await frontend.phonesForText(sentence, lang);
    const phones = fe.ids;
    const n = phones.length;
    const textBert = await bertFeatures(fe.parts, n);
    const refN = ref.refPhones.length;
    const N = refN + n;
    const allBert = new Float32Array(BERT_DIM * N);
    for (let d = 0; d < BERT_DIM; d++) {
      if (refBert) allBert.set(refBert.subarray(d * refN, d * refN + refN), d * N);
      allBert.set(textBert.subarray(d * n, d * n + n), d * N + refN);
    }
    const x = await enc.run({
      phoneme_ids: i64([...ref.refPhones, ...phones], [1, N]),
      bert: new ort.Tensor('float32', allBert, [1, BERT_DIM, N]),
    });
    const prompt = ref.promptSemantic;
    let out = await fsdec.run({ x: x.x, prompts: i64(prompt, [1, prompt.length]) });
    const y = [...prompt];
    const gen = [];
    const xExample = out.x_example;
    for (let idx = 0; idx < MAX_TOKENS; idx++) {
      if (isCancelled()) return null;
      const { token, argmax } = sampleToken(out.logits.data, y, idx >= MIN_TOKENS_BEFORE_EOS);
      y.push(token);
      gen.push(token);
      if (token === EOS || (idx >= MIN_TOKENS_BEFORE_EOS && argmax === EOS)) break;
      const feeds = { iy: i64([token], [1, 1]), iy_emb: out.y_emb, ix_example: xExample };
      for (let l = 0; l < layers; l++) {
        feeds[`k${l}`] = out[`ok${l}`];
        feeds[`v${l}`] = out[`ov${l}`];
      }
      out = await sdec.run(feeds);
    }
    const pred = gen.slice(0, -1);
    if (!pred.length || isCancelled()) return null;
    const a = await vitsRun(phones, pred);
    return { audio: limitPeak(a.audio.data), tokens: pred.length };
  }

  async function createGpuPair() {
    const b = await ort.InferenceSession.create(paths.bert, gpuOption);
    const v = await ort.InferenceSession.create(paths.vits, gpuOption);
    return [b, v];
  }

  // One BERT and one VITS run absorb WebGPU's first-run shader compile.
  async function warmUp() {
    const fe = await frontend.warmUp();
    await bertFeatures(fe.parts, fe.ids.length);
    await vitsRun(fe.ids, ref.promptSemantic.slice(0, 20));
  }

  async function releaseGpuPair() {
    for (const s of [bert, vits]) {
      if (s) await s.release().catch(() => {});
    }
    bert = null;
    vits = null;
  }

  async function load() {
    const t0 = Date.now();
    ref = JSON.parse(fs.readFileSync(paths.ref, 'utf8'));
    spec = new ort.Tensor('float32', readF32(paths.spec), ref.specShape);
    sv = new ort.Tensor('float32', readF32(paths.sv), ref.svEmbShape);
    refBert = paths.refBert ? readF32(paths.refBert) : null;
    if (refBert && refBert.length !== BERT_DIM * ref.refPhones.length) throw new Error('ref_bert.f32 does not match the reference phones');
    enc = await ort.InferenceSession.create(paths.enc, cpuDecoder);
    fsdec = await ort.InferenceSession.create(paths.fsdec, cpuDecoder);
    sdec = await ort.InferenceSession.create(paths.sdec, cpuDecoder);
    layers = sdec.inputNames.filter((name) => /^k\d+$/.test(name)).length;
    if (provider === 'webgpu') {
      try {
        [bert, vits] = await createGpuPair();
        await warmUp();
        runsOn = 'webgpu';
      } catch (e) {
        log('warn', `WebGPU failed (${e.message}), BERT and VITS fall back to CPU`);
        fallback = e.message;
        await releaseGpuPair();
      }
    }
    if (!bert) {
      bert = await ort.InferenceSession.create(paths.bert, cpuOption);
      vits = await ort.InferenceSession.create(paths.vits, cpuOption);
      runsOn = 'cpu';
      await warmUp();
    }
    return { loadMs: Date.now() - t0, provider: runsOn, fallback, sampleRate: ref.sampleRate };
  }

  // Streams one chunk per sentence (with the inter-sentence gap appended)
  // through onChunk; resolves with the totals.
  async function speak(text, { onChunk, isCancelled = () => false }) {
    const lang = RE_HAN.test(text) ? 'zh' : 'en';
    const sentences = splitSentences(text, lang);
    const gap = Math.round(ref.sampleRate * SENTENCE_GAP_S);
    let samples = 0;
    for (let i = 0; i < sentences.length; i++) {
      if (isCancelled()) return { cancelled: true, audioS: samples / ref.sampleRate };
      const r = await synthSentence(sentences[i], lang, isCancelled);
      if (!r) return { cancelled: true, audioS: samples / ref.sampleRate };
      const last = i === sentences.length - 1;
      const chunk = new Float32Array(r.audio.length + (last ? 0 : gap));
      chunk.set(r.audio);
      samples += chunk.length;
      onChunk({ samples: chunk, sampleRate: ref.sampleRate, progress: (i + 1) / sentences.length });
    }
    return { cancelled: false, audioS: samples / ref.sampleRate };
  }

  async function release() {
    const all = [bert, enc, fsdec, sdec, vits];
    bert = enc = fsdec = sdec = vits = null;
    for (const s of all) if (s) await s.release().catch(() => {});
  }

  return { load, speak, release, sampleRate: () => ref?.sampleRate || 0, provider: () => runsOn };
}

module.exports = { createVoice, sampleToken, limitPeak };
