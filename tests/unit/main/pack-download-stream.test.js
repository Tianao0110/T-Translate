// @vitest-environment node
// model-pack-core downloads: written to disk as they arrive, cancellable,
// given up when the server goes quiet, and never at the cost of the copy
// already installed. Real fs in a temp root, real Response streams, no network.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import JSZip from 'jszip';
import { createPackManager } from '../../../electron/packs/model-pack-core.js';

const MANIFEST_URL = 'https://packs.example/manifest.json';
const PACK_URL = 'https://packs.example/a.zip';
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

let root;
const at = (...parts) => path.join(root, ...parts);
const installed = () => JSON.parse(fs.readFileSync(at('pack-a', 'pack.json'), 'utf8')).version;

async function makeZip(entries, compression = 'DEFLATE') {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) zip.file(name, content);
  return zip.generateAsync({ type: 'nodebuffer', compression });
}

// A body handing out `chunks`, then ending; `hang` leaves it open instead.
function streamResponse(chunks, { signal, hang = false, length } = {}) {
  const queue = [...chunks];
  const body = new ReadableStream({
    start: (controller) => signal?.addEventListener('abort', () => controller.error(signal.reason)),
    pull: (controller) => {
      if (queue.length > 0) controller.enqueue(queue.shift());
      else if (!hang) controller.close();
      else return new Promise(() => {});
    },
  });
  return new Response(body, { headers: length ? { 'content-length': String(length) } : {} });
}

function makeManager(zip, { respond, evictSessions = () => {}, version = '2', sha = sha256(zip) } = {}) {
  const manifest = {
    schemaVersion: 1,
    packs: [{ id: 'pack-a', version, url: PACK_URL, sha256: sha, size: zip.length }],
  };
  return createPackManager({
    manifestUrl: MANIFEST_URL,
    packsRoot: () => root,
    listInstalled: () => [],
    evictSessions,
    computePackList: () => [],
    packJsonFields: (entry) => ({ id: entry.id, version: entry.version }),
    deps: {
      logger,
      fetch: async (url, { signal }) => {
        if (url === MANIFEST_URL) return new Response(JSON.stringify(manifest));
        return respond ? respond(signal) : streamResponse([zip], { signal, length: zip.length });
      },
    },
  });
}

function installOld() {
  fs.mkdirSync(at('pack-a'));
  fs.writeFileSync(at('pack-a', 'pack.json'), '{"id":"pack-a","version":"1"}');
  fs.writeFileSync(at('pack-a', 'model.bin'), 'OLD');
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-pack-stream-'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('pack download', () => {
  it.each(['DEFLATE', 'STORE'])('unpacks a %s zip that arrives in small chunks', async (compression) => {
    const model = crypto.randomBytes(300 * 1024);
    const text = 'token 模型\n'.repeat(20000);
    const zip = await makeZip({ 'model.onnx': model, 'dict/tokens.txt': text, 'empty.txt': '', '语言/说明.txt': 'ok' }, compression);
    const chunks = [];
    for (let i = 0; i < zip.length; i += 10007) chunks.push(zip.subarray(i, i + 10007));
    const percents = [];

    await makeManager(zip, { respond: (signal) => streamResponse(chunks, { signal, length: zip.length }) })
      .downloadPack('pack-a', (percent, phase) => phase === 'downloading' && percents.push(percent));

    expect(fs.readFileSync(at('pack-a', 'model.onnx')).equals(model)).toBe(true);
    expect(fs.readFileSync(at('pack-a', 'dict', 'tokens.txt'), 'utf8')).toBe(text);
    expect(fs.readFileSync(at('pack-a', 'empty.txt'), 'utf8')).toBe('');
    expect(fs.readFileSync(at('pack-a', '语言', '说明.txt'), 'utf8')).toBe('ok');
    expect(percents).toEqual([...new Set(percents)].sort((a, b) => a - b));
    expect(percents.at(-1)).toBe(80);
    expect(fs.readdirSync(root)).toEqual(['pack-a']);
  });

  it('a cancelled download keeps the installed copy and leaves no files', async () => {
    installOld();
    const zip = await makeZip({ 'model.bin': 'NEW' });
    const controller = new AbortController();
    const manager = makeManager(zip, {
      respond: (signal) => streamResponse([zip.subarray(0, 40)], { signal, hang: true, length: zip.length }),
    });

    const download = manager.downloadPack('pack-a', (percent) => percent > 0 && controller.abort(), { signal: controller.signal });

    await expect(download).rejects.toMatchObject({ code: 'DOWNLOAD_CANCELLED' });
    expect(installed()).toBe('1');
    expect(fs.readdirSync(root)).toEqual(['pack-a']);
  });

  it('a cancel while unpacking keeps the installed copy too', async () => {
    installOld();
    const zip = await makeZip({ 'model.bin': 'NEW' });
    const controller = new AbortController();

    const download = makeManager(zip).downloadPack(
      'pack-a',
      (_, phase) => phase === 'extracting' && controller.abort(),
      { signal: controller.signal }
    );

    await expect(download).rejects.toMatchObject({ code: 'DOWNLOAD_CANCELLED' });
    expect(installed()).toBe('1');
    expect(fs.readdirSync(root)).toEqual(['pack-a']);
  });

  it('gives up after a minute without data, not after a slow minute', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const zip = await makeZip({ 'model.bin': 'NEW' });
    let push;
    const body = (signal) => new Response(new ReadableStream({
      start: (controller) => {
        push = (chunk) => controller.enqueue(chunk);
        signal.addEventListener('abort', () => controller.error(signal.reason));
      },
    }));
    let outcome = null;
    const seen = [];
    makeManager(zip, { respond: body })
      .downloadPack('pack-a', (percent) => seen.push(percent))
      .catch((e) => { outcome = e.code; });
    await vi.waitFor(() => expect(push).toBeTypeOf('function'));

    for (const end of [10, 20, 30]) {
      await vi.advanceTimersByTimeAsync(40_000);
      const before = seen.length;
      push(zip.subarray(end - 10, end));
      await vi.waitFor(() => expect(seen.length).toBeGreaterThan(before));
    }
    expect(outcome).toBeNull();

    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(outcome).toBe('DOWNLOAD_STALLED'));
    await vi.waitFor(() => expect(fs.readdirSync(root)).toEqual([]));
  });

  it('puts the old copy back when the new one cannot take its place', async () => {
    installOld();
    const zip = await makeZip({ 'model.bin': 'NEW' });
    const rename = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (path.basename(from).startsWith('staging-')) throw Object.assign(new Error('busy'), { code: 'EPERM' });
      return rename(from, to);
    });

    await expect(makeManager(zip).downloadPack('pack-a')).rejects.toMatchObject({ code: 'EPERM' });

    expect(installed()).toBe('1');
    expect(fs.readFileSync(at('pack-a', 'model.bin'), 'utf8')).toBe('OLD');
    expect(fs.readdirSync(root)).toEqual(['pack-a']);
  });

  it('replaces the old copy, files the new version dropped included', async () => {
    installOld();
    fs.writeFileSync(at('pack-a', 'dropped.bin'), 'x');
    const zip = await makeZip({ 'model.bin': 'NEW' });

    await makeManager(zip).downloadPack('pack-a');

    expect(fs.readdirSync(at('pack-a')).sort()).toEqual(['model.bin', 'pack.json']);
    expect(installed()).toBe('2');
  });

  it('refuses a damaged zip even when the checksum matches it', async () => {
    installOld();
    const zip = (await makeZip({ 'model.bin': 'NEW'.repeat(500) })).subarray(0, 60);

    await expect(makeManager(zip).downloadPack('pack-a')).rejects.toMatchObject({ code: 'ZIP_INVALID' });
    expect(installed()).toBe('1');
  });
});

describe('leftovers of an interrupted run', () => {
  it('restores a pack caught between the two renames and clears the rest', async () => {
    fs.mkdirSync(at('.tmp', 'old-pack-a'), { recursive: true });
    fs.writeFileSync(at('.tmp', 'old-pack-a', 'pack.json'), '{"id":"pack-a","version":"1"}');
    fs.mkdirSync(at('.tmp', 'staging-pack-a-1234'));
    fs.writeFileSync(at('.tmp', 'pack-a-1234.zip'), 'half');

    await makeManager(await makeZip({ a: 'b' })).listPacks();

    expect(installed()).toBe('1');
    expect(fs.readdirSync(root)).toEqual(['pack-a']);
  });

  it('an old copy never replaces the pack that is already in place', async () => {
    installOld();
    fs.mkdirSync(at('.tmp', 'old-pack-a'), { recursive: true });
    fs.writeFileSync(at('.tmp', 'old-pack-a', 'pack.json'), '{"id":"pack-a","version":"0"}');

    await makeManager(await makeZip({ a: 'b' })).listPacks();

    expect(installed()).toBe('1');
    expect(fs.readdirSync(root)).toEqual(['pack-a']);
  });
});
