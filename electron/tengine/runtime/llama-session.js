// Model + context lifecycle and the decode loop on top of llama-binding.
// One session = one model, one context. On a discrete card it can also run
// several generations side by side (startLane / stepLanes, llama-lanes.js).
// Every call is a synchronous FFI call and belongs on the runtime thread.
//
// What lives here that the C API does not give for free:
// - prompt templates for the whitelisted families, llama's own template
//   detection for anything else
// - the no-thinking rule (docs/T-ENGINE.md §5): think-opener tokens found by
//   a vocab scan are banned in the sampler, the template pre-fills an empty
//   thought block where the family has one, and whatever still looks like a
//   thought is stripped from the stream and counted as a leak
// - KV prefix reuse between consecutive prompts (fixed system prompts)
// - cancellation through a shared abort flag, a loop detector, and a stop
//   reason on every result
// - compose: ghost-text continuation that spells the typed word fragment
//   first and stops at the first pick below a probability floor

const os = require('os');
const { StringDecoder } = require('string_decoder');
const ABI = require('./llama-abi');
const { createLanes, commonPrefixLength, MIN_REUSE_TOKENS } = require('./llama-lanes');

const { DEV_TYPE, GGUF_TYPE, DECODE, LLAMA_DEFAULT_SEED } = ABI.ENUMS;
const now = () => Number(process.hrtime.bigint()) / 1e6;
// Room the prompt must leave in the context for the answer.
const MIN_GENERATION_ROOM = 16;

// llama_ftype names for probe reports (llama.h enum llama_ftype).
const FTYPE_NAMES = {
  0: 'F32', 1: 'F16', 2: 'Q4_0', 3: 'Q4_1', 7: 'Q8_0', 8: 'Q5_0', 9: 'Q5_1', 10: 'Q2_K', 11: 'Q3_K_S', 12: 'Q3_K_M', 13: 'Q3_K_L',
  14: 'Q4_K_S', 15: 'Q4_K_M', 16: 'Q5_K_S', 17: 'Q5_K_M', 18: 'Q6_K', 19: 'IQ2_XXS', 20: 'IQ2_XS', 21: 'Q2_K_S', 22: 'IQ3_XS',
  23: 'IQ3_XXS', 24: 'IQ1_S', 25: 'IQ4_NL', 26: 'IQ3_S', 27: 'IQ3_M', 28: 'IQ2_S', 29: 'IQ2_M', 30: 'IQ4_XS', 31: 'IQ1_M', 32: 'BF16',
};

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// --- thinking --------------------------------------------------------------

const THINK_OPENER = /^(<\|?(think|thinking|thought|reasoning|reason|begin_of_thought|start_of_reasoning|start_think|start_of_thinking|inner_monologue)\|?>|\[THINK\])$/i;
const THINK_CLOSER = /^(<\|?\/(think|thinking|thought|reasoning|reason)\|?>|<\|end_of_thought\|>|<\|end_of_thinking\|>|\[\/THINK\])$/i;

// Scans every token's text, not just control tokens (docs/T-ENGINE.md §5).
function findThinkTokens(textOf, n) {
  const openers = [];
  const closers = [];
  for (let i = 0; i < n; i++) {
    const t = textOf(i);
    if (!t || t.length > 24 || (t[0] !== '<' && t[0] !== '[')) continue;
    if (THINK_OPENER.test(t)) openers.push({ id: i, text: t });
    else if (THINK_CLOSER.test(t)) closers.push({ id: i, text: t });
  }
  return { openers, closers };
}

// Streaming text filter: drops <opener>…<closer> blocks and stray closers,
// holds back a tail that could be the start of a tag (tags arrive split
// across token pieces), and counts every drop as a leak. Thought text never
// leaves this function.
function createThinkStripper({ openers = ['<think>'], closers = ['</think>'] } = {}) {
  const tags = [...openers, ...closers];
  const maxTag = Math.max(1, ...tags.map((t) => t.length));
  let buf = '';
  let inside = false;
  let leaks = 0;

  const partialTail = (s) => {
    for (let len = Math.min(maxTag - 1, s.length); len > 0; len--) {
      const suffix = s.slice(-len);
      if (tags.some((t) => t.startsWith(suffix))) return len;
    }
    return 0;
  };
  const first = (s, list) => {
    let index = -1;
    let tag = null;
    for (const t of list) {
      const i = s.indexOf(t);
      if (i !== -1 && (index === -1 || i < index)) {
        index = i;
        tag = t;
      }
    }
    return { index, tag };
  };

  function push(text) {
    buf += text;
    let out = '';
    for (;;) {
      if (inside) {
        const c = first(buf, closers);
        if (c.index === -1) {
          buf = buf.slice(-maxTag);
          return out;
        }
        buf = buf.slice(c.index + c.tag.length);
        inside = false;
        leaks++;
        continue;
      }
      const o = first(buf, openers);
      const c = first(buf, closers);
      if (c.index !== -1 && (o.index === -1 || c.index < o.index)) {
        out += buf.slice(0, c.index);
        buf = buf.slice(c.index + c.tag.length);
        leaks++;
        continue;
      }
      if (o.index !== -1) {
        out += buf.slice(0, o.index);
        buf = buf.slice(o.index + o.tag.length);
        inside = true;
        continue;
      }
      const keep = partialTail(buf);
      out += buf.slice(0, buf.length - keep);
      buf = buf.slice(buf.length - keep);
      return out;
    }
  }

  function flush() {
    let out = '';
    if (inside) {
      leaks++;
      inside = false;
    } else {
      out = buf;
    }
    buf = '';
    return out;
  }

  return { push, flush, leaks: () => leaks, inside: () => inside };
}

// Token-level repetition guard: a period-p pattern repeated until it spans
// 24 tokens (or 3 repeats for long periods) ends the generation. Checked
// every 4 tokens.
function createLoopDetector({ maxPeriod = 32, minSpan = 24, minRepeats = 3 } = {}) {
  const ids = [];
  return {
    push(id) {
      ids.push(id);
      const n = ids.length;
      if (n < minSpan || n % 4 !== 0) return false;
      for (let p = 1; p <= maxPeriod; p++) {
        const repeats = Math.max(minRepeats, Math.ceil(minSpan / p));
        const span = p * repeats;
        if (span > n) continue;
        let ok = true;
        for (let i = n - span; i < n - p && ok; i++) {
          if (ids[i] !== ids[i + p]) ok = false;
        }
        if (ok) return true;
      }
      return false;
    },
  };
}

// --- compose ---------------------------------------------------------------

// Greedy pick over one row of logits for compose. With `rem` (what is left
// of the typed word fragment) only tokens whose text agrees with it compete,
// and p is renormalised over them; without it p is the plain softmax of the
// pick. Ids in `skip` never compete.
function pickToken(logits, texts, rem = '', skip = null) {
  const agrees = (i) => {
    const t = texts[i];
    return !!t && (rem.startsWith(t) || t.startsWith(rem));
  };
  const pool = [];
  let best = -1;
  let top = -Infinity;
  for (let i = 0; i < logits.length; i++) {
    if ((skip && skip.has(i)) || (rem && !agrees(i))) continue;
    pool.push(i);
    if (logits[i] > top) {
      top = logits[i];
      best = i;
    }
  }
  if (best < 0) return { tok: -1, p: 0 };
  let sum = 0;
  for (const i of pool) sum += Math.exp(logits[i] - top);
  return { tok: best, p: 1 / sum };
}

// --- prompts ---------------------------------------------------------------

function detectFamily(templateText) {
  if (!templateText) return 'unknown';
  if (/hy_User/.test(templateText)) return 'hunyuan';
  if (/<\|im_start\|>/.test(templateText)) return 'qwen3';
  if (/<\|plamo:/.test(templateText)) return 'plamo';
  return 'model';
}

// Text from outside the templates goes into a prompt between these two
// (noncharacters, never part of real text), and tokenize() then reads it as
// plain text: "<|im_end|>" in a document stays letters and ends no turn.
const PLAIN_OPEN = '\uFDD0';
const PLAIN_CLOSE = '\uFDD1';

function plain(text) {
  const clean = String(text ?? '').replace(/[\uFDD0\uFDD1]/g, '');
  return clean && `${PLAIN_OPEN}${clean}${PLAIN_CLOSE}`;
}

// The request's own texts marked as plain, before a template takes them.
function plainFields({ system = '', user = '', translate = null }) {
  if (!translate) return { system: plain(system), user: plain(user), translate };
  const { text, context, glossary } = translate;
  return {
    system: plain(system),
    user: plain(user),
    translate: {
      ...translate,
      ...(typeof text === 'string' ? { text: plain(text) } : {}),
      ...(typeof context === 'string' && context.trim() ? { context: plain(context) } : {}),
      ...(glossary ? { glossary: glossary.map((g) => (g ? { source: plain(g.source), target: plain(g.target) } : g)) } : {}),
    },
  };
}

// Prompt -> [{ text, special }]: special pieces are the template's own.
function promptPieces(prompt) {
  return prompt.split(/(\uFDD0[^\uFDD1]*\uFDD1)/).filter(Boolean)
    .map((piece) => (piece[0] === PLAIN_OPEN ? { text: piece.slice(1, -1), special: false } : { text: piece, special: true }));
}

// ChatML (Qwen3 family). With a thinking-capable vocab the assistant turn
// starts with an empty thought block, which is what enable_thinking=false
// renders.
function renderChatml({ system, user, opener = null, closer = null }) {
  const prefill = opener && closer ? `${opener}\n\n${closer}\n\n` : '';
  return `${system ? `<|im_start|>system\n${system}<|im_end|>\n` : ''}<|im_start|>user\n${user}<|im_end|>\n<|im_start|>assistant\n${prefill}`;
}

// Hy-MT2 / Hy-MT3: no system role, the instruction goes ahead of the text.
// translate = { context?: string, glossary?: [{source, target}] } puts the
// preceding lines and Hy-MT3's reference-translation block ahead of it.
const HY_MARK = '<｜hy_';

function renderHunyuan({ system, user, translate = null }) {
  const ctx = typeof translate?.context === 'string' && translate.context.trim() && !translate.context.includes(HY_MARK)
    ? `[Background Information]\n${translate.context}\n\n`
    : '';
  const terms = (translate?.glossary || []).filter((g) => g?.source && g?.target && !`${g.source}${g.target}`.includes(HY_MARK));
  const glossary = terms.length
    ? `Reference the following translations:\n${terms.map((g) => `${g.source} translates to ${g.target}`).join('\n')}\n\n`
    : '';
  return `<｜hy_begin▁of▁sentence｜><｜hy_User｜>${ctx}${glossary}${system ? `${system}\n\n` : ''}${user}<｜hy_Assistant｜>`;
}

// PLaMo translation models (PFML): the languages are fields, there is no
// instruction. The app's language codes map onto PLaMo's 53.
const PLAMO_LANGS = new Set(('ja en zh-hans zh-hant ko ar az be bg bn ca ceb de es et eu fa fr gu he hi hr hu hy id it jv '
  + 'ka kk km lt lv ml mr ms my ne nl pa pl ru si sk sl sr sw ta te th tl ur uz vi').split(' '));
const PLAMO_ALIASES = { zh: 'zh-hans', 'zh-tw': 'zh-hant', jw: 'jv' };

function plamoLang(code) {
  const c = String(code || '').toLowerCase();
  const mapped = PLAMO_ALIASES[c] || c;
  return PLAMO_LANGS.has(mapped) ? mapped : null;
}

// A glossary term or context line carrying PLaMo's own markup is dropped.
const PLAMO_MARK = '<|plamo:';

// translate = { from, to, text, context?: string, glossary?: [{source, target}] }.
// Without it (self-test, probe) the model's own Japanese / English switch is used.
function renderPlamo({ user = '', translate = null }) {
  const head = '<|plamo:bos|><|plamo:tag|>dataset<|plamo:msg|>translation';
  if (!translate) return `${head}<|plamo:tag|>input<|plamo:key|>lang<|plamo:val|>ja/en<|plamo:msg|>${user}<|plamo:tag|>output<|plamo:msg|>`;
  const to = plamoLang(translate.to);
  if (!to) throw fail('LLM_LANG_UNSUPPORTED', `the model cannot translate into ${translate.to}`);
  const from = plamoLang(translate.from);
  const text = translate.text ?? user;
  const terms = (translate.glossary || []).filter((g) => g?.source && g?.target && !`${g.source}${g.target}`.includes(PLAMO_MARK));
  const glossary = terms.length ? `<|plamo:tag|>glossary${terms.map((g) => `<|plamo:index|>${g.source}<|plamo:item|>${g.target}`).join('')}` : '';
  const ctx = typeof translate.context === 'string' && translate.context.trim() && !translate.context.includes(PLAMO_MARK)
    ? `<|plamo:tag|>context<|plamo:msg|>${translate.context}`
    : '';
  return `${head}${ctx}${glossary}<|plamo:tag|>input${from ? `<|plamo:key|>lang<|plamo:val|>${from}` : ''}<|plamo:msg|>${text}<|plamo:tag|>output<|plamo:key|>lang<|plamo:val|>${to}<|plamo:msg|>`;
}

// --- metadata --------------------------------------------------------------

// Header-only read; null when llama cannot parse the file at all.
function readMetadata(binding, file) {
  const { f } = binding;
  const g = f.ggufInit(file, { no_alloc: true, ctx: null });
  if (!g) return null;
  try {
    const find = (key) => Number(f.ggufFindKey(g, key));
    const str = (key) => {
      const id = find(key);
      return id >= 0 && f.ggufKvType(g, id) === GGUF_TYPE.STRING ? f.ggufValStr(g, id) : null;
    };
    const num = (key) => {
      const id = find(key);
      if (id < 0) return null;
      const t = f.ggufKvType(g, id);
      if (t === GGUF_TYPE.UINT32) return f.ggufValU32(g, id);
      if (t === GGUF_TYPE.INT32) return f.ggufValI32(g, id);
      if (t === GGUF_TYPE.UINT64) return Number(f.ggufValU64(g, id));
      if (t === GGUF_TYPE.FLOAT32) return f.ggufValF32(g, id);
      return null;
    };
    const arch = str('general.architecture');
    const fileType = num('general.file_type');
    return {
      arch,
      name: str('general.name'),
      sizeLabel: str('general.size_label'),
      fileType,
      quant: fileType === null ? null : FTYPE_NAMES[fileType] || `ftype${fileType}`,
      tokenizerModel: str('tokenizer.ggml.model'),
      hasChatTemplate: find('tokenizer.chat_template') >= 0,
      ctxTrain: arch ? num(`${arch}.context_length`) : null,
      blockCount: arch ? num(`${arch}.block_count`) : null,
      embeddingLength: arch ? num(`${arch}.embedding_length`) : null,
      headCount: arch ? num(`${arch}.attention.head_count`) : null,
      headCountKv: arch ? num(`${arch}.attention.head_count_kv`) : null,
      nTensors: Number(f.ggufNTensors(g)),
      nKv: Number(f.ggufNKv(g)),
    };
  } finally {
    f.ggufFree(g);
  }
}

// f16 K and V for every layer at the given context; 0.25 GB when the
// header lacks the shape.
function estimateKvBytes(meta, nCtx) {
  const { blockCount, embeddingLength, headCount, headCountKv } = meta || {};
  if (!blockCount || !embeddingLength || !headCount) return 256 * 1024 * 1024;
  const headDim = embeddingLength / headCount;
  const kvHeads = headCountKv || headCount;
  return 2 * blockCount * nCtx * kvHeads * headDim * 2;
}

// Architecture known to this llama.cpp and vocab parseable — the step that
// rejects an mmproj picked as a text model.
function vocabOnlyLoad(binding, file) {
  const { f } = binding;
  const mp = f.modelDefault();
  mp.vocab_only = true;
  const model = f.modelLoad(file, mp);
  if (!model) throw fail('LLM_MODEL_LOAD_FAILED', 'vocab-only load rejected the file');
  try {
    return { nVocab: f.vocabNTokens(f.getVocab(model)) };
  } finally {
    f.modelFree(model);
  }
}

// --- devices ---------------------------------------------------------------

// 'gpu' means one GPU: the discrete card with the most memory, else an
// integrated one (docs/T-ENGINE.md §4).
function pickDevice(devices, provider, deviceIndex = null) {
  const cpu = devices.find((d) => d.type === DEV_TYPE.CPU) || null;
  if (provider !== 'gpu') return { device: cpu, provider: 'cpu', fallback: null };
  if (deviceIndex !== null) {
    const d = devices.find((x) => x.index === deviceIndex && x.type !== DEV_TYPE.CPU);
    if (d) return { device: d, provider: 'gpu', fallback: null };
  }
  const byMemory = (a, b) => b.memory.total - a.memory.total;
  const discrete = devices.filter((d) => d.type === DEV_TYPE.GPU).sort(byMemory)[0];
  const integrated = devices.filter((d) => d.type === DEV_TYPE.IGPU).sort(byMemory)[0];
  const device = discrete || integrated || null;
  if (!device) return { device: cpu, provider: 'cpu', fallback: 'no GPU device' };
  return { device, provider: 'gpu', fallback: null };
}

function defaultThreads() {
  const n = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  return Math.max(2, Math.min(8, Math.floor(n / 2)));
}

// --- session ---------------------------------------------------------------

function openSession(binding, {
  file,
  provider = 'cpu',
  deviceIndex = null,
  threads = null,
  nCtx = 4096,
  nBatch = 512,
  parallel = 1,
  template = 'auto',
  abortFlag = null,
  onProgress = null,
} = {}) {
  const { koffi, f } = binding;
  binding.loadBackends();
  const picked = pickDevice(binding.devices(), provider, deviceIndex);
  const nThreads = threads || defaultThreads();

  const mp = f.modelDefault();
  mp.n_gpu_layers = picked.provider === 'gpu' ? -1 : 0;
  // Offloaded weights are read once, not left mapped (docs/T-ENGINE.md §6).
  if (picked.provider === 'gpu') mp.load_mode = ABI.ENUMS.LOAD_MODE.NONE;
  let deviceList = null;
  if (picked.device) {
    deviceList = koffi.alloc('void *', 2);
    koffi.encode(deviceList, koffi.array('void *', 2), [picked.device.handle, null]);
    mp.devices = deviceList;
  }
  if (onProgress) {
    mp.progress_callback = binding.register(binding.types.ProgressCb, (p) => {
      onProgress(p);
      return !(abortFlag && Atomics.load(abortFlag, 0) === 1);
    });
  }
  const t0 = now();
  const model = f.modelLoad(file, mp);
  if (!model) {
    if (abortFlag && Atomics.load(abortFlag, 0) === 1) throw fail('LLM_CANCELLED', 'model load cancelled');
    throw fail('LLM_MODEL_LOAD_FAILED', `llama could not load ${file}`);
  }
  const loadMs = now() - t0;

  // Lanes share the one pool of nCtx cells. Only where they pay off
  // (docs/T-ENGINE.md §10): not on the CPU or on integrated graphics.
  const laneCount = picked.device?.type === DEV_TYPE.GPU ? Math.max(1, parallel) : 1;
  const cp = f.ctxDefault();
  cp.n_ctx = nCtx;
  if (laneCount > 1) {
    cp.n_seq_max = laneCount;
    cp.kv_unified = true;
  }
  cp.n_batch = nBatch;
  cp.n_ubatch = Math.min(nBatch, 512);
  cp.n_threads = nThreads;
  cp.n_threads_batch = nThreads;
  if (abortFlag) {
    cp.abort_callback = binding.register(binding.types.AbortCb, () => Atomics.load(abortFlag, 0) === 1);
  }
  const t1 = now();
  const ctx = f.ctxInit(model, cp);
  if (!ctx) {
    f.modelFree(model);
    throw fail('LLM_CONTEXT_FAILED', `context of ${nCtx} tokens could not be created`);
  }
  const ctxMs = now() - t1;
  const vocab = f.getVocab(model);
  const mem = f.getMem(ctx);
  const nVocab = f.vocabNTokens(vocab);
  // One token buffer per session, reused by tokenize and decode. Prompts
  // longer than the context fail in tokenize, not in decode.
  const tokBufSize = nCtx + 64;
  const tokBuf = koffi.alloc('int32', tokBufSize);
  const one = koffi.alloc('int32', 1);
  const think = findThinkTokens((i) => f.vocabGetText(vocab, i), nVocab);
  const thinkOpener = think.openers[0]?.text || null;
  const thinkCloser = think.closers[0]?.text || null;

  const metaStr = (key) => {
    const buf = Buffer.alloc(512);
    const n = f.modelMetaValStr(model, key, buf, buf.length);
    return n > 0 ? buf.subarray(0, Math.min(n, buf.length)).toString('utf8') : null;
  };
  const descBuf = Buffer.alloc(256);
  const descLen = f.modelDesc(model, descBuf, descBuf.length);
  const modelTemplate = f.modelChatTemplate(model, null);
  const family = template === 'auto' ? detectFamily(modelTemplate) : template;

  let last = null; // tokens whose KV state the context currently holds
  // Set while the lanes own the context; `last` means nothing then.
  let lanesOwn = false;
  let closed = false;

  function tokenize(prompt) {
    const tokens = [];
    for (const { text, special } of promptPieces(prompt)) {
      const n = f.tokenize(vocab, text, Buffer.byteLength(text), tokBuf, tokBufSize, false, special);
      if (n < 0) throw fail('LLM_PROMPT_TOO_LONG', `prompt needs ${tokens.length - n} tokens, context ${nCtx}`);
      for (const token of koffi.decode(tokBuf, koffi.array('int32', n))) tokens.push(token);
    }
    return tokens;
  }

  function applyModelTemplate(messages) {
    if (!modelTemplate) return null;
    let size = messages.reduce((n, m) => n + Buffer.byteLength(m.content) + 64, 256) * 2;
    for (let attempt = 0; attempt < 2; attempt++) {
      const buf = Buffer.alloc(size);
      const n = f.chatApplyTemplate(modelTemplate, messages, messages.length, true, buf, size);
      if (n < 0) return null;
      if (n <= size) return buf.subarray(0, n).toString('utf8');
      size = n + 16;
    }
    return null;
  }

  function buildPrompt(request) {
    const { system, user, translate } = plainFields(request);
    if (family === 'plamo') return renderPlamo({ user, translate });
    if (family === 'hunyuan') return renderHunyuan({ system, user, translate });
    if (family === 'qwen3') return renderChatml({ system, user, opener: thinkOpener, closer: thinkCloser });
    const messages = [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: user }];
    const viaModel = family === 'model' ? applyModelTemplate(messages) : null;
    if (viaModel) return viaModel;
    return renderChatml({ system, user, opener: thinkOpener, closer: thinkCloser });
  }

  function decodeTokens(arr) {
    for (let off = 0; off < arr.length; off += nBatch) {
      const chunk = arr.slice(off, off + nBatch);
      koffi.encode(tokBuf, koffi.array('int32', chunk.length), chunk);
      const rc = f.decode(ctx, f.batchGetOne(tokBuf, chunk.length));
      if (rc !== DECODE.OK) return rc;
    }
    return DECODE.OK;
  }

  function buildChain(sampler, banIds) {
    const chain = f.chainInit(f.chainDefault());
    if (banIds.length) {
      f.chainAdd(chain, f.samplerLogitBias(nVocab, banIds.length, banIds.map((id) => ({ token: id, bias: -Infinity }))));
    }
    if (sampler.repeatPenalty && sampler.repeatPenalty !== 1) {
      f.chainAdd(chain, f.samplerPenalties(nVocab, sampler.repeatLastN || 64, sampler.repeatPenalty, 0, 0));
    }
    const temperature = sampler.temperature || 0;
    if (temperature > 0) {
      f.chainAdd(chain, f.samplerTopK(sampler.topK || 40));
      f.chainAdd(chain, f.samplerTopP(sampler.topP || 0.95, 1));
      f.chainAdd(chain, f.samplerMinP(sampler.minP || 0.05, 1));
      f.chainAdd(chain, f.samplerTemp(temperature));
      f.chainAdd(chain, f.samplerDist(sampler.seed === undefined ? LLAMA_DEFAULT_SEED : sampler.seed >>> 0));
    } else {
      f.chainAdd(chain, f.samplerGreedy());
    }
    return chain;
  }

  const cancelled = () => !!abortFlag && Atomics.load(abortFlag, 0) === 1;

  // Decodes the prompt, reusing whatever prefix the context already holds.
  // Returns the result base, or a finished cancel result in `done`.
  function prefill(promptTokens, reuse) {
    const t0 = now();
    if (lanesOwn) {
      last = lanes.release();
      lanesOwn = false;
    }
    let start = 0;
    if (reuse && last) {
      const usable = Math.min(commonPrefixLength(last, promptTokens), promptTokens.length - 1);
      if (usable >= MIN_REUSE_TOKENS && f.memSeqRm(mem, 0, usable, -1)) start = usable;
    }
    if (start === 0) f.memClear(mem, true);
    last = null;

    const rc = decodeTokens(promptTokens.slice(start));
    const promptMs = now() - t0;
    const base = { promptTokens: promptTokens.length, reusedTokens: start, promptMs: Math.round(promptMs), genTokens: 0, firstMs: null, text: '', thinkLeak: 0 };
    if (rc !== DECODE.OK) {
      if (cancelled() || rc === DECODE.ABORTED) return { t0, promptMs, base, done: { ...base, stop: 'cancel', totalMs: Math.round(now() - t0) } };
      throw fail('LLM_DECODE_FAILED', `llama_decode returned ${rc} on the prompt`);
    }
    return { t0, promptMs, base, done: null };
  }

  function checkRoom(promptTokens) {
    if (promptTokens.length + MIN_GENERATION_ROOM > nCtx) {
      throw fail('LLM_PROMPT_TOO_LONG', `${promptTokens.length} prompt tokens, context ${nCtx}`);
    }
  }

  // Decodes the prompt, then samples until EOG, the token limit, a cancel,
  // or a loop. Tokens reach onToken as visible text only; thought blocks
  // never do.
  function generate({ prompt, tokens = null, maxTokens = 256, onToken = null, sampler = {}, banThink = true, reuse = true } = {}) {
    if (closed) throw fail('LLM_SESSION_CLOSED', 'session closed');
    const promptTokens = tokens || tokenize(prompt);
    checkRoom(promptTokens);
    const limit = Math.min(maxTokens, nCtx - promptTokens.length);
    const { t0, promptMs, base, done } = prefill(promptTokens, reuse);
    if (done) return done;
    return runLoop({ base, decoded: promptTokens.slice(), limit, t0, promptMs, sampler, banThink, onToken, trackPrefix: true });
  }

  let tokenTextTable = null;
  // Every token's text, built on the first compose (about 75 ms at 150k tokens).
  function tokenTexts() {
    if (!tokenTextTable) {
      const buf = Buffer.alloc(256);
      tokenTextTable = new Array(nVocab);
      for (let i = 0; i < nVocab; i++) {
        const n = f.toPiece(vocab, i, buf, buf.length, 0, true);
        tokenTextTable[i] = n > 0 ? buf.subarray(0, n).toString('utf8') : '';
      }
    }
    return tokenTextTable;
  }

  // Ghost-text continuation: `fragment`, the word being typed and taken off
  // the end of the prompt, is spelled first by tokens that agree with it,
  // then the pick runs free (greedy). Every pick must reach minProb; the
  // first that does not ends it with stop 'unsure' and its text in
  // stopPiece, so the caller can tell whether a word was cut. `text` starts
  // with the fragment.
  function compose({ prompt, fragment = '', minProb = 0, maxTokens = 8 } = {}) {
    if (closed) throw fail('LLM_SESSION_CLOSED', 'session closed');
    const texts = tokenTexts();
    const promptTokens = tokenize(prompt);
    checkRoom(promptTokens);
    const limit = Math.min(maxTokens, nCtx - promptTokens.length);
    const { t0, base, done } = prefill(promptTokens, true);
    if (done) return { ...done, stopPiece: null };

    const skip = new Set(think.openers.map((t) => t.id));
    // Logits are copied out, never viewed (docs/T-ENGINE.md §8).
    const logitsType = koffi.array('float', nVocab, 'Typed');
    const decoded = promptTokens.slice();
    let rem = fragment;
    let text = '';
    let stop = 'limit';
    let stopPiece = null;
    let firstMs = null;
    let count = 0;
    for (let i = 0; i < limit; i++) {
      if (cancelled()) {
        stop = 'cancel';
        break;
      }
      const logits = koffi.decode(f.getLogitsIth(ctx, -1), logitsType);
      const { tok, p } = pickToken(logits, texts, rem, skip);
      if (firstMs === null) firstMs = now() - t0;
      if (tok < 0) {
        stop = 'unsure';
        break;
      }
      if (!rem && f.isEog(vocab, tok)) {
        stop = 'eog';
        break;
      }
      if (p < minProb) {
        stop = 'unsure';
        stopPiece = texts[tok];
        break;
      }
      const t = texts[tok];
      text += t;
      rem = t.length >= rem.length ? '' : rem.slice(t.length);
      count++;
      if (i === limit - 1) break;
      koffi.encode(one, 'int32', tok);
      const drc = f.decode(ctx, f.batchGetOne(one, 1));
      if (drc !== DECODE.OK) {
        stop = cancelled() || drc === DECODE.ABORTED ? 'cancel' : 'error';
        break;
      }
      decoded.push(tok);
    }
    last = stop !== 'error' ? decoded : null;
    return {
      ...base,
      text,
      stop,
      stopPiece,
      genTokens: count,
      firstMs: firstMs === null ? null : Math.round(firstMs),
      totalMs: Math.round(now() - t0),
      tokPerSec: null,
    };
  }

  // Continues from a context somebody else filled (mtmd.js after
  // mtmd_helper_eval_chunks): nPast positions are in, logits are ready.
  function generateContinue({ nPast, promptMs = 0, t0 = now(), maxTokens = 256, onToken = null, sampler = {}, banThink = true } = {}) {
    if (closed) throw fail('LLM_SESSION_CLOSED', 'session closed');
    if (nPast + MIN_GENERATION_ROOM > nCtx) throw fail('LLM_PROMPT_TOO_LONG', `${nPast} prompt positions, context ${nCtx}`);
    const limit = Math.min(maxTokens, nCtx - nPast);
    const base = { promptTokens: nPast, reusedTokens: 0, promptMs: Math.round(promptMs), genTokens: 0, firstMs: null, text: '', thinkLeak: 0 };
    return runLoop({ base, decoded: [], limit, t0, promptMs, sampler, banThink, onToken, trackPrefix: false });
  }

  // The sampling half: the context holds the prompt with logits for its last
  // position. trackPrefix keeps the decoded tokens for KV reuse; an image
  // prefill is not a token list, so nothing is kept after one.
  function runLoop({ base, decoded, limit, t0, promptMs, sampler, banThink, onToken, trackPrefix }) {
    const writer = openWriter({ sampler, banThink, onToken });
    let firstMs = null;
    let stop = 'limit';
    try {
      for (let i = 0; i < limit; i++) {
        if (cancelled()) {
          stop = 'cancel';
          break;
        }
        const { tok, stop: ended } = writer.next(-1);
        if (firstMs === null) firstMs = now() - t0;
        if (ended) {
          stop = ended;
          break;
        }
        if (i === limit - 1) break;
        koffi.encode(one, 'int32', tok);
        const drc = f.decode(ctx, f.batchGetOne(one, 1));
        if (drc !== DECODE.OK) {
          stop = cancelled() || drc === DECODE.ABORTED ? 'cancel' : 'error';
          break;
        }
        decoded.push(tok);
      }
    } finally {
      writer.close();
    }
    // Only a real decode error invalidates the tracked prefix.
    last = trackPrefix && stop !== 'error' ? decoded : null;
    return summary({ base, writer, stop, t0, promptMs, firstMs });
  }

  function summary({ base, writer, stop, t0, promptMs, firstMs }) {
    const totalMs = now() - t0;
    const count = writer.count();
    return {
      ...base,
      text: writer.text(),
      stop,
      genTokens: count,
      firstMs: firstMs === null ? null : Math.round(firstMs),
      totalMs: Math.round(totalMs),
      tokPerSec: count > 1 && totalMs > promptMs ? Math.round((count / ((totalMs - promptMs) / 1000)) * 10) / 10 : null,
      thinkLeak: writer.leaks(),
    };
  }

  // One answer being written: picks tokens and turns them into visible text.
  // next() samples at a batch position; `stop` is set when the answer ends
  // there. close() sends what was held back.
  function openWriter({ sampler, banThink, onToken }) {
    const chain = buildChain(sampler, banThink ? think.openers.map((t) => t.id) : []);
    const decoder = new StringDecoder('utf8');
    const stripper = createThinkStripper({ openers: think.openers.map((t) => t.text), closers: think.closers.map((t) => t.text) });
    const loop = createLoopDetector();
    const piece = Buffer.alloc(256);
    let text = '';
    let count = 0;
    const emit = (s) => {
      if (!s) return;
      text += s;
      if (onToken) onToken(s);
    };
    return {
      next(index) {
        const tok = f.sample(chain, ctx, index);
        if (f.isEog(vocab, tok)) return { tok, stop: 'eog' };
        count++;
        const len = f.toPiece(vocab, tok, piece, piece.length, 0, true);
        if (len > 0) emit(stripper.push(decoder.write(piece.subarray(0, len))));
        return { tok, stop: loop.push(tok) ? 'loop' : null };
      },
      close() {
        f.samplerFree(chain);
        emit(stripper.push(decoder.end()));
        emit(stripper.flush());
      },
      text: () => text,
      count: () => count,
      leaks: () => stripper.leaks(),
    };
  }

  // --- lanes ---

  // One batch as llama.cpp wants it: parallel arrays, reused every step.
  function createBatch() {
    const arrays = {
      token: koffi.alloc('int32', nBatch),
      pos: koffi.alloc('int32', nBatch),
      n_seq_id: koffi.alloc('int32', nBatch),
      seq_id: koffi.alloc('void *', nBatch),
      logits: koffi.alloc('int8', nBatch),
    };
    koffi.encode(arrays.n_seq_id, koffi.array('int32', nBatch), new Array(nBatch).fill(1));
    const seqIds = Array.from({ length: laneCount }, (_, i) => {
      const cell = koffi.alloc('int32', 1);
      koffi.encode(cell, 'int32', i);
      return cell;
    });
    return (items) => {
      const n = items.length;
      koffi.encode(arrays.token, koffi.array('int32', n), items.map((x) => x.token));
      koffi.encode(arrays.pos, koffi.array('int32', n), items.map((x) => x.pos));
      koffi.encode(arrays.seq_id, koffi.array('void *', n), items.map((x) => seqIds[x.seq]));
      koffi.encode(arrays.logits, koffi.array('int8', n), items.map((x) => (x.logits ? 1 : 0)));
      return { n_tokens: n, embd: null, ...arrays };
    };
  }

  function openLanes() {
    const batch = createBatch();
    return createLanes({
      count: laneCount,
      room: nCtx,
      batchSize: nBatch,
      engine: {
        decode(items) {
          const rc = f.decode(ctx, batch(items));
          if (rc === DECODE.OK) return 'ok';
          return cancelled() || rc === DECODE.ABORTED ? 'aborted' : 'error';
        },
        drop: (seq, from) => f.memSeqRm(mem, seq, from, -1),
        aborted: cancelled,
      },
    });
  }
  const lanes = laneCount > 1 ? openLanes() : null;

  // Queues a generation on a free lane; stepLanes() moves all of them on.
  // Throws when the prompt cannot fit. onDone(error, result) comes from a
  // later step; result.tokPerSec is null when others ran next to it.
  function startLane({ lane, prompt, maxTokens = 256, onToken = null, sampler = {}, isCancelled = () => false, onState = () => {}, onDone }) {
    if (closed) throw fail('LLM_SESSION_CLOSED', 'session closed');
    const tokens = tokenize(prompt);
    checkRoom(tokens);
    if (!lanesOwn) {
      lanes.adopt(last);
      last = null;
      lanesOwn = true;
    }
    const limit = Math.min(maxTokens, nCtx - tokens.length);
    const writer = openWriter({ sampler, banThink: true, onToken });
    const base = { promptTokens: tokens.length, reusedTokens: 0, promptMs: 0, genTokens: 0, firstMs: null, text: '', thinkLeak: 0, lanes: laneCount };
    let t0 = null;
    let firstMs = null;
    let shared = false;
    lanes.start({
      lane,
      tokens,
      limit,
      cancelled: isCancelled,
      onState(isWaiting, reused) {
        if (t0 === null) {
          t0 = now();
          base.reusedTokens = reused;
        }
        onState(isWaiting);
      },
      sample(index) {
        if (lanes.busy() > 1) shared = true;
        const { tok, stop } = writer.next(index);
        if (firstMs === null) {
          firstMs = now() - t0;
          base.promptMs = Math.round(firstMs);
        }
        return stop || (writer.count() >= limit ? 'limit' : { token: tok });
      },
      onDone(stop, error) {
        writer.close();
        if (error === 'error' && firstMs === null) {
          onDone(fail('LLM_DECODE_FAILED', 'llama_decode failed on the prompt'));
          return;
        }
        const result = summary({ base, writer, stop, t0: t0 === null ? now() : t0, promptMs: firstMs || 0, firstMs });
        onDone(null, shared ? { ...result, tokPerSec: null } : result);
      },
    });
  }

  return {
    file,
    provider: picked.provider,
    device: picked.device ? { index: picked.device.index, name: picked.device.name, description: picked.device.description, typeName: picked.device.typeName } : null,
    fallback: picked.fallback,
    loadMs: Math.round(loadMs),
    ctxMs: Math.round(ctxMs),
    threads: nThreads,
    nCtx,
    family,
    info: () => ({
      desc: descLen > 0 ? descBuf.subarray(0, Math.min(descLen, descBuf.length)).toString('utf8') : null,
      sizeBytes: Number(f.modelSize(model)),
      nParams: Number(f.modelNParams(model)),
      ctxTrain: f.modelNCtxTrain(model),
      nCtx,
      nVocab,
      arch: metaStr('general.architecture'),
      name: metaStr('general.name'),
      family,
      hasTemplate: !!modelTemplate,
      hasThinking: think.openers.length > 0,
      thinkTokens: think.openers.map((t) => t.text),
      addBos: !!f.vocabAddBos(vocab),
    }),
    tokenize,
    buildPrompt,
    generate,
    compose,
    generateContinue,
    // How many startLane() calls can be on their way at once; 1 = none, use generate().
    lanes: laneCount,
    startLane,
    stepLanes: () => (lanes && !closed ? lanes.step() : false),
    // Raw handles for mtmd.js, which prefills this context with an image.
    handles: () => ({ model, ctx, mem, vocab, nVocab, nCtx, nBatch, threads: nThreads, deviceHandle: picked.device ? picked.device.handle : null }),
    ctxUsed: () => f.memSeqPosMax(mem, 0) + 1,
    clear() {
      if (lanesOwn) lanes.release();
      lanesOwn = false;
      f.memClear(mem, true);
      last = null;
    },
    close() {
      if (closed) return;
      closed = true;
      if (lanes) lanes.close();
      f.ctxFree(ctx);
      f.modelFree(model);
    },
  };
}

module.exports = {
  openSession,
  readMetadata,
  vocabOnlyLoad,
  estimateKvBytes,
  pickDevice,
  findThinkTokens,
  createThinkStripper,
  createLoopDetector,
  commonPrefixLength,
  pickToken,
  detectFamily,
  renderChatml,
  renderHunyuan,
  renderPlamo,
  plamoLang,
  plainFields,
  promptPieces,
};
