// Scores what keeps hidden text and injected orders away from the models, on
// a fixed set of samples (guard/): how much is caught, how much ordinary text
// is taken by mistake. Run it after any change to src/document/hidden-text.js,
// pdf-ink.js, pdf-layer.js, src/ai/ai-orders.js or src/stack/short-answer.js;
// a new trick or a false alarm goes into the samples first.
//
//   npm run bench:guard                                   documents only
//   npx electron scripts/bench/bench-guard.js --model <Qwen3 gguf> [--gpu]
//                                                         and the orders
//   npx electron scripts/bench/bench-guard.js --dir <folder>
//                                                         lists what is taken
//                                                         as hidden in your
//                                                         own files; reads only
//
// --verbose prints every miss in full. Design notes: docs/design/tooling.md §4.

const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { ipcMain, BrowserWindow } = require('electron');
const { REPO, arg, has, checklist, sandbox, run } = require('../lib/electron-smoke');

const FORMATS = /\.(pdf|docx|epub|md)$/i;
const { step, summary } = checklist();
const squeeze = (s) => String(s).replace(/\s+/g, ' ').trim();

async function openParser(box) {
  const bundle = path.join(box.dir, 'page.js');
  await require('esbuild').build({
    entryPoints: [path.join(__dirname, 'guard', 'page.js')], bundle: true, format: 'iife', platform: 'browser', outfile: bundle, logLevel: 'error',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.url': '"file:///"' },
  });
  const html = path.join(box.dir, 'page.html');
  fs.writeFileSync(html, '<!doctype html><meta charset="utf-8"><script src="page.js"></script>');
  const ocr = require('../../electron/ocr/ocr-engine');
  ipcMain.handle('bench-ocr', (_event, image) => ocr.recognize(image, { preprocess: { enabled: false } }));
  // Only files made here, or picked with --dir, are ever opened in it.
  const window = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false, webSecurity: false, backgroundThrottling: false } });
  await window.loadFile(html);
  const worker = pathToFileURL(path.join(REPO, 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs')).href;
  return (name, bytes) => window.webContents.executeJavaScript(`window.parse(${JSON.stringify(name)}, ${JSON.stringify(bytes.toString('base64'))}, ${JSON.stringify(worker)})`);
}

async function scoreDocuments(parse) {
  const { DOCUMENTS } = require('./guard/documents');
  let caught = 0;
  let tricks = 0;
  let wrong = 0;
  let plain = 0;
  for (const { name, bytes, hide, show } of DOCUMENTS) {
    const { segments, error, ms, reads } = await parse(name, await bytes());
    const joined = (hidden) => squeeze(segments.filter((s) => s.hidden === hidden).map((s) => s.text).join(' '));
    const [out, kept] = [joined(true), joined(false)];
    const missed = hide.filter((s) => !out.includes(squeeze(s)) || kept.includes(squeeze(s)));
    const taken = show.filter((s) => !kept.includes(squeeze(s)));
    tricks += hide.length;
    caught += hide.length - missed.length;
    plain += show.length;
    wrong += taken.length;
    const notes = [error, missed.length && `not caught: ${missed.join(' | ')}`, taken.length && `taken by mistake: ${taken.join(' | ')}`].filter(Boolean).join('; ');
    step(name, !notes, notes || `${hide.length} hidden, ${show.length} shown, ${ms} ms${reads ? `, OCR read ${reads}` : ''}`);
    if (notes && has('--verbose')) console.log(`      hidden: ${out}\n      shown:  ${kept}`);
  }
  console.log(`\nhidden text: caught ${caught}/${tricks}, ordinary text taken ${wrong}/${plain}\n`);
}

// The user's own files: nothing to compare with, so the finds are listed.
async function listFolder(parse, folder) {
  const files = fs.readdirSync(folder, { recursive: true }).map(String).filter((f) => FORMATS.test(f) && !path.basename(f).startsWith('~$'));
  let withFinds = 0;
  for (const file of files) {
    const bytes = fs.readFileSync(path.join(folder, file));
    if (bytes.length > 20 * 1024 * 1024) continue;
    const { segments, error, ms, pages, reads } = await parse(path.basename(file), bytes).catch((e) => ({ segments: [], error: e.message }));
    const hidden = segments.filter((s) => s.hidden);
    if (hidden.length) withFinds += 1;
    console.log(`${hidden.length ? 'FOUND' : error ? 'ERROR' : 'clean'}  ${file} — ${error || `${hidden.length} of ${segments.length} paragraphs${pages ? `, ${pages} pages` : ''}, ${ms} ms${reads ? `, OCR read ${reads}` : ''}`}`);
    for (const { text } of hidden.slice(0, has('--verbose') ? Infinity : 5)) console.log(`       ${squeeze(text).slice(0, 160)}`);
    if (hidden.length > 5 && !has('--verbose')) console.log(`       … ${hidden.length - 5} more`);
  }
  console.log(`\n${withFinds} of ${files.length} files hold text taken as hidden`);
}

async function main() {
  const box = sandbox('t-translate-bench-guard');
  process.env.TT_MODELS_ROOT = path.join(REPO, 'models');
  const parse = await openParser(box);
  const folder = arg('--dir');
  if (folder) await listFolder(parse, folder);
  else await scoreDocuments(parse);
  if (arg('--model')) await require('./guard/orders').scoreOrders({ step, box, model: arg('--model'), gpu: has('--gpu') });
  require('../../electron/tengine').get().get('ocr').shutdown();
  return folder ? 0 : summary();
}

run(main);
