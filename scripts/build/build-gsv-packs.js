// Builds the GPT-SoVITS voice packs the voice host reads
// (electron/services/voice-host), from a local GPT-SoVITS install:
//   - the two base packs every voice shares (gsv-base: BERT + text frontend
//     tables; gsv-g2pw: the polyphone model), and/or
//   - one voice pack from a v2Pro / v2ProPlus .ckpt + .pth + reference clip.
// The install's own Python does the export (scripts/build/gsv/export_*.py,
// CPU only, install files untouched); onnx-shrink.js then stores the weights
// small. Each finished folder carries its pack.json: drop it into
// <models>/tts-models by hand, or zip it for the audio-models release with
// build-audio-release.js (--src <out>). Design notes: docs/design/tooling.md §2.
//
//   node scripts/build/build-gsv-packs.js --gsv <GPT-SoVITS install> --out <dir> --base
//   node scripts/build/build-gsv-packs.js --gsv <install> --out <dir> --voice gsv-gove --name Gove --gender m
//       --gpt Gove.ckpt --sovits Gove.pth --ref-wav ref.wav --ref-text ref.txt --ref-lang en
//
// Writes <out>/gsv/<pack id>/; the raw exports stay in <out>/gsv/.raw for a
// rerun (--clean drops them at the end).

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { shrink, openShared, closeShared } = require('./gsv/onnx-shrink');
const { GSV_BASE_PACK, GSV_G2PW_PACK, GSV_BASE_IDS } = require('../fetch/audio-model-sources');

const HERE = path.join(__dirname, 'gsv');

function parseArgs(argv) {
  const opts = { base: argv.includes('--base'), clean: argv.includes('--clean') };
  const keys = ['gsv', 'out', 'python', 'voice', 'name', 'gender', 'version', 'gpt', 'sovits', 'ref-wav', 'ref-text', 'ref-lang'];
  for (const k of keys) {
    const i = argv.indexOf(`--${k}`);
    if (i !== -1 && argv[i + 1]) opts[k] = argv[i + 1];
  }
  if (!opts.gsv || !opts.out) throw new Error('--gsv <GPT-SoVITS install> and --out <dir> are required');
  if (!opts.base && !opts.voice) throw new Error('nothing to build: pass --base and/or --voice <id>');
  if (opts.voice) {
    for (const k of ['gpt', 'sovits', 'ref-wav', 'ref-text', 'name']) {
      if (!opts[k]) throw new Error(`--voice needs --${k}`);
    }
    if (!/^[a-z0-9][a-z0-9-]*$/.test(opts.voice)) throw new Error('--voice id: lowercase letters, digits and dashes');
  }
  opts.python = opts.python || path.join(opts.gsv, 'runtime', 'python.exe');
  return opts;
}

function runPython(opts, script, args) {
  const r = spawnSync(opts.python, [path.join(HERE, script), ...args], {
    cwd: opts.gsv,
    stdio: 'inherit',
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', CUDA_VISIBLE_DEVICES: '' },
  });
  if (r.status !== 0) throw new Error(`${script} failed (exit ${r.status})`);
}

function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name);
    const b = path.join(to, e.name);
    if (e.isDirectory()) copyTree(a, b);
    else fs.copyFileSync(a, b);
  }
}

function freshDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function dirSize(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).reduce((sum, e) => {
    const p = path.join(dir, e.name);
    return sum + (e.isDirectory() ? dirSize(p) : fs.statSync(p).size);
  }, 0);
}

const mb = (n) => `${(n / 2 ** 20).toFixed(0)} MB`;
const writePackJson = (dir, meta) => fs.writeFileSync(path.join(dir, 'pack.json'), JSON.stringify(meta, null, 2));
const packMeta = (p) => ({ id: p.id, type: p.type, version: p.version, model: p.model, engine: p.engine, files: p.files });

function buildBase(opts, gsvOut, rawRoot) {
  const raw = freshDir(path.join(rawRoot, 'base'));
  runPython(opts, 'export_base.py', [raw]);

  const base = freshDir(path.join(gsvOut, GSV_BASE_PACK.id));
  shrink(path.join(raw, 'bert.onnx'), path.join(base, 'bert.onnx'), { mode: 'int8' });
  copyTree(path.join(raw, 'frontend'), path.join(base, 'frontend'));
  writePackJson(base, packMeta(GSV_BASE_PACK));

  // g2pW stays fp16 (docs/design/tooling.md §2).
  const g2pw = freshDir(path.join(gsvOut, GSV_G2PW_PACK.id));
  shrink(path.join(raw, 'g2pw.onnx'), path.join(g2pw, 'g2pw.onnx'), { mode: 'fp16' });
  writePackJson(g2pw, packMeta(GSV_G2PW_PACK));
  console.log(`${GSV_BASE_PACK.id}: ${mb(dirSize(base))}, ${GSV_G2PW_PACK.id}: ${mb(dirSize(g2pw))}`);
}

function buildVoice(opts, gsvOut, rawRoot) {
  const raw = freshDir(path.join(rawRoot, opts.voice));
  runPython(opts, 'export_voice.py', [
    '--gpt', path.resolve(opts.gpt), '--sovits', path.resolve(opts.sovits),
    '--ref-wav', path.resolve(opts['ref-wav']), '--ref-text', path.resolve(opts['ref-text']),
    '--ref-lang', opts['ref-lang'] || 'en', '--out', raw,
  ]);

  const out = freshDir(path.join(gsvOut, opts.voice));
  // The three T2S graphs share most weights: one deduplicated external file.
  const shared = openShared(path.join(out, 't2s_shared.bin'));
  for (const f of ['t2s_encoder.onnx', 't2s_fsdec.onnx', 't2s_sdec.onnx']) {
    shrink(path.join(raw, f), path.join(out, f), { mode: 'int8', shared });
  }
  closeShared(shared);
  shrink(path.join(raw, 'vits.onnx'), path.join(out, 'vits.onnx'), { mode: 'fp16' });
  const refBert = fs.existsSync(path.join(raw, 'ref_bert.f32'));
  for (const f of ['ref.json', 'ref_spec.f32', 'sv_emb.f32', ...(refBert ? ['ref_bert.f32'] : [])]) {
    fs.copyFileSync(path.join(raw, f), path.join(out, f));
  }
  const ref = JSON.parse(fs.readFileSync(path.join(out, 'ref.json'), 'utf8'));
  writePackJson(out, {
    id: opts.voice,
    type: 'tts-voice',
    version: opts.version || '1.0.0',
    model: opts.name,
    engine: 'gpt-sovits',
    base: GSV_BASE_IDS,
    sampleRate: ref.sampleRate,
    languages: ['zh', 'en'],
    voiceGroups: [{ from: 0, to: 0, lang: 'zh', gender: opts.gender === 'f' ? 'f' : 'm', label: opts.name }],
    featured: [],
    preferMixed: false,
    files: {
      enc: 't2s_encoder.onnx', fsdec: 't2s_fsdec.onnx', sdec: 't2s_sdec.onnx', shared: 't2s_shared.bin',
      vits: 'vits.onnx', ref: 'ref.json', spec: 'ref_spec.f32', sv: 'sv_emb.f32',
      ...(refBert ? { refBert: 'ref_bert.f32' } : {}),
    },
  });
  console.log(`${opts.voice}: ${mb(dirSize(out))}`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const gsvOut = path.join(path.resolve(opts.out), 'gsv');
  const rawRoot = path.join(gsvOut, '.raw');
  fs.mkdirSync(rawRoot, { recursive: true });
  const t0 = Date.now();
  if (opts.base) buildBase(opts, gsvOut, rawRoot);
  if (opts.voice) buildVoice(opts, gsvOut, rawRoot);
  if (opts.clean) fs.rmSync(rawRoot, { recursive: true, force: true });
  else console.log(`raw exports kept in ${rawRoot} (${mb(dirSize(rawRoot))}); --clean drops them`);
  console.log(`done in ${Math.round((Date.now() - t0) / 1000)} s: ${gsvOut}`);
}

try {
  main();
} catch (e) {
  console.error('build-gsv-packs failed:', e.message);
  process.exit(1);
}
