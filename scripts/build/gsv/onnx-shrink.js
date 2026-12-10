// Shrinks ONNX weight storage for the GPT-SoVITS packs (build-gsv-packs.js),
// without the onnx Python package: float32 initializers become fp16 (+ Cast)
// or, for MatMul weights in int8 mode, symmetric int8 (+ DequantizeLinear,
// per output column from opset 13, per tensor before). With a shared state the
// big tensors go to one external data file, deduplicated by content across
// every model written with that state.
//
//   node scripts/build/gsv/onnx-shrink.js <in.onnx> <out.onnx> --mode fp16|int8 [--min 4096]

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---- protobuf wire format ---------------------------------------------------
function readVarint(buf, pos) {
  let result = 0n;
  let shift = 0n;
  for (;;) {
    const b = buf[pos++];
    result |= BigInt(b & 0x7f) << shift;
    if (!(b & 0x80)) break;
    shift += 7n;
  }
  return [result, pos];
}

function parse(buf) {
  const fields = [];
  let pos = 0;
  while (pos < buf.length) {
    let key;
    [key, pos] = readVarint(buf, pos);
    const num = Number(key >> 3n);
    const wt = Number(key & 7n);
    let value;
    if (wt === 0) [value, pos] = readVarint(buf, pos);
    else if (wt === 2) {
      let len;
      [len, pos] = readVarint(buf, pos);
      value = buf.subarray(pos, pos + Number(len));
      pos += Number(len);
    } else if (wt === 5) {
      value = buf.subarray(pos, pos + 4);
      pos += 4;
    } else if (wt === 1) {
      value = buf.subarray(pos, pos + 8);
      pos += 8;
    } else throw new Error(`wire type ${wt}`);
    fields.push({ num, wt, value });
  }
  return fields;
}

function varint(n) {
  n = BigInt(n);
  const out = [];
  do {
    let b = Number(n & 0x7fn);
    n >>= 7n;
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return Buffer.from(out);
}

function encode(fields) {
  const parts = [];
  for (const f of fields) {
    parts.push(varint((BigInt(f.num) << 3n) | BigInt(f.wt)));
    if (f.wt === 0) parts.push(varint(f.value));
    else if (f.wt === 2) {
      parts.push(varint(f.value.length));
      parts.push(f.value);
    } else parts.push(f.value);
  }
  return Buffer.concat(parts);
}

const str = (num, s) => ({ num, wt: 2, value: Buffer.from(s, 'utf8') });
const int = (num, n) => ({ num, wt: 0, value: BigInt(n) });
const msg = (num, fields) => ({ num, wt: 2, value: encode(fields) });
const getStr = (fields, num) => fields.filter((f) => f.num === num).map((f) => f.value.toString('utf8'));

// ---- tensors ----------------------------------------------------------------
const FLOAT = 1;
const INT8 = 3;
const FLOAT16 = 10;

function tensorInfo(fields) {
  const dims = [];
  for (const f of fields.filter((x) => x.num === 1)) {
    if (f.wt === 0) dims.push(Number(f.value));
    else {
      let p = 0;
      while (p < f.value.length) {
        let v;
        [v, p] = readVarint(f.value, p);
        dims.push(Number(v));
      }
    }
  }
  const dt = fields.find((f) => f.num === 2);
  const raw = fields.find((f) => f.num === 9);
  return { dims, dataType: dt ? Number(dt.value) : 0, name: getStr(fields, 8)[0], raw: raw ? raw.value : null };
}

function makeTensor(name, dims, dataType, raw, external) {
  const f = [];
  if (dims.length) f.push({ num: 1, wt: 2, value: Buffer.concat(dims.map(varint)) });
  f.push(int(2, dataType));
  f.push(str(8, name));
  if (external) {
    for (const [k, v] of Object.entries(external)) f.push(msg(13, [str(1, k), str(2, String(v))]));
    f.push(int(14, 1));
  } else f.push({ num: 9, wt: 2, value: raw });
  return f;
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);

// Round-to-nearest-even float32 -> IEEE half bits.
function toHalf(v) {
  f32[0] = v;
  const x = u32[0];
  const sign = (x >>> 16) & 0x8000;
  const exp = ((x >>> 23) & 0xff) - 127 + 15;
  let mant = x & 0x7fffff;
  if (((x >>> 23) & 0xff) === 0xff) return sign | 0x7c00 | (mant ? 0x200 : 0);
  if (exp >= 0x1f) return sign | 0x7c00;
  if (exp <= 0) {
    if (exp < -10) return sign;
    mant |= 0x800000;
    const shift = 14 - exp;
    let h = mant >>> shift;
    const rem = mant & ((1 << shift) - 1);
    const half = 1 << (shift - 1);
    if (rem > half || (rem === half && h & 1)) h++;
    return sign | h;
  }
  let h = (exp << 10) | (mant >>> 13);
  const rem = mant & 0x1fff;
  if (rem > 0x1000 || (rem === 0x1000 && h & 1)) h++;
  return sign | h;
}

function asF32(raw) {
  const c = Buffer.from(raw);
  return new Float32Array(c.buffer, c.byteOffset, c.length / 4);
}

function fp16Bytes(raw) {
  const a = asF32(raw);
  const out = Buffer.alloc(a.length * 2);
  for (let i = 0; i < a.length; i++) out.writeUInt16LE(toHalf(a[i]), i * 2);
  return out;
}

// Symmetric int8 of a [K, N] MatMul weight: one scale per output column, or
// one for the whole tensor.
function int8Bytes(raw, dims, perTensor) {
  const a = asF32(raw);
  const [K, N] = dims;
  const scale = new Float32Array(perTensor ? 1 : N);
  if (perTensor) {
    let m = 0;
    for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i]));
    scale[0] = m / 127 || 1;
  } else {
    for (let n = 0; n < N; n++) {
      let m = 0;
      for (let k = 0; k < K; k++) m = Math.max(m, Math.abs(a[k * N + n]));
      scale[n] = m / 127 || 1;
    }
  }
  const sc = (n) => scale[perTensor ? 0 : n];
  const q = Buffer.alloc(K * N);
  for (let k = 0; k < K; k++) {
    for (let n = 0; n < N; n++) q.writeInt8(Math.max(-127, Math.min(127, Math.round(a[k * N + n] / sc(n)))), k * N + n);
  }
  return { q, scale: Buffer.from(scale.buffer) };
}

function defaultOpset(model) {
  for (const f of model.filter((x) => x.num === 8)) {
    const op = parse(f.value);
    const domain = getStr(op, 1)[0] || '';
    const ver = op.find((x) => x.num === 2);
    if (domain === '' || domain === 'ai.onnx') return Number(ver.value);
  }
  return 0;
}

// ---- entry ------------------------------------------------------------------

// Shared external data for several models in one folder: open it once, hand
// the same state to every shrink() call, close it at the end.
function openShared(file) {
  fs.rmSync(file, { force: true });
  return { file, fd: fs.openSync(file, 'a'), size: 0, byHash: {} };
}

function closeShared(state) {
  fs.closeSync(state.fd);
  state.fd = null;
}

function shrink(inFile, outFile, { mode = 'fp16', shared = null, min = 4096 } = {}) {
  const model = parse(fs.readFileSync(inFile));
  const opset = defaultOpset(model);
  const gi = model.findIndex((f) => f.num === 7);
  const graph = parse(model[gi].value);
  const nodes = graph.filter((f) => f.num === 1).map((f) => parse(f.value));
  const matmulB = new Set();
  for (const n of nodes) {
    const ins = getStr(n, 1);
    if (getStr(n, 4)[0] === 'MatMul' && ins[1]) matmulB.add(ins[1]);
  }
  const location = shared ? path.relative(path.dirname(outFile), shared.file).replace(/\\/g, '/') : null;
  const store = (name, dims, dataType, raw) => {
    if (!shared || raw.length < min) return makeTensor(name, dims, dataType, raw, null);
    const h = crypto.createHash('sha1').update(raw).digest('hex') + dataType;
    let ent = shared.byHash[h];
    if (!ent) {
      const pad = (64 - (shared.size % 64)) % 64;
      if (pad) fs.writeSync(shared.fd, Buffer.alloc(pad));
      ent = { offset: shared.size + pad, length: raw.length };
      fs.writeSync(shared.fd, raw);
      shared.size = ent.offset + raw.length;
      shared.byHash[h] = ent;
    }
    return makeTensor(name, dims, dataType, null, { location, offset: ent.offset, length: ent.length });
  };

  const newGraph = [];
  const extraNodes = [];
  const stats = { before: 0, after: 0, fp16: 0, int8: 0, kept: 0 };
  for (const f of graph) {
    if (f.num !== 5) {
      newGraph.push(f);
      continue;
    }
    const t = parse(f.value);
    const info = tensorInfo(t);
    stats.before += info.raw ? info.raw.length : 0;
    if (info.dataType !== FLOAT || !info.raw || info.raw.length < min) {
      const kept = info.raw && info.raw.length >= min ? store(info.name, info.dims, info.dataType, info.raw) : t;
      newGraph.push(msg(5, kept));
      stats.after += info.raw ? info.raw.length : 0;
      stats.kept++;
      continue;
    }
    if (mode === 'int8' && matmulB.has(info.name) && info.dims.length === 2) {
      const perTensor = opset < 13;
      const { q, scale } = int8Bytes(info.raw, info.dims, perTensor);
      const sDims = perTensor ? [] : [info.dims[1]];
      newGraph.push(msg(5, store(`${info.name}__q`, info.dims, INT8, q)));
      newGraph.push(msg(5, makeTensor(`${info.name}__s`, sDims, FLOAT, scale, null)));
      newGraph.push(msg(5, makeTensor(`${info.name}__z`, sDims, INT8, Buffer.alloc(perTensor ? 1 : info.dims[1]), null)));
      const attrs = perTensor ? [] : [msg(5, [str(1, 'axis'), int(3, 1), int(20, 2)])];
      extraNodes.push(msg(1, [
        str(1, `${info.name}__q`), str(1, `${info.name}__s`), str(1, `${info.name}__z`),
        str(2, info.name), str(3, `${info.name}__dq`), str(4, 'DequantizeLinear'), ...attrs,
      ]));
      stats.after += q.length + scale.length;
      stats.int8++;
    } else {
      const h = fp16Bytes(info.raw);
      newGraph.push(msg(5, store(`${info.name}__h`, info.dims, FLOAT16, h)));
      extraNodes.push(msg(1, [
        str(1, `${info.name}__h`), str(2, info.name), str(3, `${info.name}__cast`), str(4, 'Cast'),
        msg(5, [str(1, 'to'), int(3, FLOAT), int(20, 2)]),
      ]));
      stats.after += h.length;
      stats.fp16++;
    }
  }
  // Producers precede consumers: the new Cast / Dequantize nodes go first.
  const firstNode = newGraph.findIndex((f) => f.num === 1);
  newGraph.splice(firstNode < 0 ? newGraph.length : firstNode, 0, ...extraNodes);
  model[gi] = { num: 7, wt: 2, value: encode(newGraph) };
  fs.writeFileSync(outFile, encode(model));
  return stats;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const opt = (k, d) => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : d;
  };
  const t0 = Date.now();
  const s = shrink(args[0], args[1], { mode: opt('--mode', 'fp16'), min: Number(opt('--min', 4096)) });
  const mb = (b) => (b / 2 ** 20).toFixed(1);
  console.log(`${path.basename(args[0])}: weights ${mb(s.before)} MB -> ${mb(s.after)} MB (fp16 ${s.fp16}, int8 ${s.int8}, kept ${s.kept}) in ${Date.now() - t0} ms`);
}

module.exports = { shrink, openShared, closeShared };
