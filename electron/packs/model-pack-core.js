// Generic model-pack manager factory: download / verify / install / remove
// packs under a domain-owned root, driven by a manifest.json hosted as a
// release asset. Shared by the OCR, listen and voice pack managers; design
// notes in docs/design/model-packs.md.
//
// No electron import here: `fetch` is injected by each domain shell.
//
// createPackManager({
//   manifestUrl,       resolved URL (env override happens in the shell)
//   packsRoot,         () => absolute install root (where downloads land)
//   resolvePackDir,    optional (packId) => installed dir | null — lets a
//                      domain find packs outside packsRoot() (legacy roots)
//                      so removal works there too; defaults to packsRoot/id
//   allowedRoots,      optional () => string[] — every root a pack may live
//                      under; removePack refuses anything outside them
//   listInstalled,     () => installed packs (merged into the UI list)
//   evictSessions,     (packId) => void | Promise — release live file handles
//                      before the swap (awaited)
//   computePackList,   (installed, manifest) => UI-ready pack list
//   packJsonFields,    (entry) => fields persisted to pack.json (+installedAt)
//   packFilter,        optional (entry) => boolean — manifest entries this
//                      domain may install; others answer PACK_UNKNOWN
//   basePackId,        optional — its removal falls back to the bundled copy
//   supportedSchema,   manifest schema ceiling (default 1)
//   offlineGate,       () => boolean — true refuses every network access with
//                      OFFLINE_BLOCKED (injected; this file is electron-free)
//   logLabel,          logger channel name
//   deps: { fetch, fs, logger }   injection points for tests
// })

const path = require('path');
const nodeFs = require('fs');
const crypto = require('crypto');
const { fileURLToPath } = require('url');
const { extractZip } = require('./zip-extract');

// A download that receives nothing for this long is given up.
const STALL_MS = 60 * 1000;

// Under packsRoot(): the zip being downloaded, the unpacked copy and, during
// the swap, the replaced pack. Never holds a pack.json at its own level, so
// the installed-pack scanners pass over it.
const WORK_DIR = '.tmp';

// A pack id becomes a directory name (and removal is a recursive delete):
// ids from the renderer and from the manifest both pass this check.
const SAFE_PACK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function assertSafePackId(packId) {
  if (typeof packId !== 'string' || !SAFE_PACK_ID.test(packId) || packId.includes('..')) {
    const err = new Error(`invalid pack id: ${packId}`);
    err.code = 'INVALID_PACK_ID';
    throw err;
  }
  return packId;
}

// "1.2.10" vs "1.3.0" — numeric per-segment compare, missing segments = 0.
function compareVersions(a, b) {
  const pa = String(a || '0').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

function stalledError() {
  const err = new Error('the download received no data');
  err.code = 'DOWNLOAD_STALLED';
  return err;
}

function createPackManager({
  manifestUrl,
  packsRoot,
  resolvePackDir = null,
  allowedRoots = null,
  listInstalled,
  evictSessions,
  computePackList,
  packJsonFields,
  packFilter = null,
  basePackId = null,
  supportedSchema = 1,
  offlineGate = () => false,
  logLabel = 'ModelPacks',
  deps = {},
}) {
  const fetchImpl = deps.fetch;
  const fs = deps.fs || nodeFs;
  // Lazy: unit tests inject deps.logger instead.
  const logger = deps.logger || require('../platform/logger')(logLabel);
  if (typeof fetchImpl !== 'function') {
    throw new Error('createPackManager requires deps.fetch (inject net.fetch)');
  }

  let _manifestCache = null;
  let _activeDownloads = 0;
  let _leftoversSwept = false;

  // Every network read in this file goes through here; file:// is a local
  // read and is not gated.
  function assertOnlineAllowed(url) {
    if (url.startsWith('file://')) return;
    if (!offlineGate()) return;
    const err = new Error('offline-mode');
    err.code = 'OFFLINE_BLOCKED';
    throw err;
  }

  async function readUrl(url) {
    assertOnlineAllowed(url);
    if (url.startsWith('file://')) {
      return fs.promises.readFile(new URL(url));
    }
    const timeout = AbortSignal.timeout(STALL_MS);
    try {
      const res = await fetchImpl(url, { cache: 'no-store', signal: timeout });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        err.code = 'HTTP_' + res.status;
        throw err;
      }
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      throw timeout.aborted ? stalledError() : e;
    }
  }

  async function fetchManifest(force = false) {
    if (!force && _manifestCache) return _manifestCache;

    const raw = await readUrl(manifestUrl);
    const manifest = JSON.parse(raw.toString('utf8'));

    // Older apps refuse newer schemas instead of misreading them.
    if (typeof manifest.schemaVersion !== 'number' || manifest.schemaVersion > supportedSchema) {
      const err = new Error(`unsupported manifest schema: ${manifest.schemaVersion}`);
      err.code = 'MANIFEST_TOO_NEW';
      throw err;
    }

    _manifestCache = manifest;
    return manifest;
  }

  // One UI-ready list: manifest entries merged with what's on disk.
  // Manifest unreachable -> still returns installed packs + manifestError.
  async function listPacks({ refresh = false } = {}) {
    sweepLeftovers();
    const installed = listInstalled();

    let manifest = null;
    let manifestError = null;
    try {
      manifest = await fetchManifest(refresh);
    } catch (e) {
      logger.warn('Manifest fetch failed:', e.message);
      manifestError = e.code || e.message;
    }

    return {
      packs: computePackList(installed, manifest),
      manifestError,
      manifestUpdatedAt: manifest?.updatedAt || null,
    };
  }

  const workDir = () => path.join(packsRoot(), WORK_DIR);
  const replacedDir = (packId) => path.join(workDir(), `old-${packId}`);

  // Empties the work folder. A replaced pack whose successor never arrived
  // goes back first; while that fails, nothing is deleted.
  function clearWorkDir() {
    const dir = workDir();
    if (!fs.existsSync(dir)) return;
    try {
      for (const name of fs.readdirSync(dir)) {
        const packId = name.startsWith('old-') ? name.slice(4) : null;
        if (!packId || !SAFE_PACK_ID.test(packId)) continue;
        const finalDir = path.join(packsRoot(), packId);
        if (!fs.existsSync(finalDir)) fs.renameSync(path.join(dir, name), finalDir);
      }
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (e) {
      logger.warn('Could not clear the download folder:', e.message);
    }
  }

  // Once per run, before anything downloads: what an interrupted run left behind.
  function sweepLeftovers() {
    if (_leftoversSwept) return;
    _leftoversSwept = true;
    clearWorkDir();
  }

  async function sha256File(file, signal) {
    const hash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(file, { signal })) hash.update(chunk);
    return hash.digest('hex');
  }

  // Streams the response body into `file` and answers its sha256. Rejects when
  // `signal` aborts or the server goes quiet for STALL_MS.
  async function downloadTo(file, url, expectedSize, signal, onFraction) {
    const quiet = new AbortController();
    const aborted = AbortSignal.any([quiet.signal, ...(signal ? [signal] : [])]);
    let stallTimer = null;
    const heard = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => quiet.abort(stalledError()), STALL_MS);
    };
    let handle = null;
    let reader = null;
    // Ends a read that is still waiting.
    aborted.addEventListener('abort', () => {
      Promise.resolve(reader?.cancel?.(aborted.reason)).catch(() => {});
    }, { once: true });

    heard();
    try {
      aborted.throwIfAborted();
      const res = await fetchImpl(url, { cache: 'no-store', signal: aborted });
      if (!res.ok) {
        const err = new Error(`download HTTP ${res.status}`);
        err.code = 'DOWNLOAD_FAILED';
        throw err;
      }
      const total = Number(res.headers.get('content-length')) || expectedSize || 0;
      const hash = crypto.createHash('sha256');
      handle = await fs.promises.open(file, 'w');
      reader = res.body.getReader();
      let received = 0;
      for (;;) {
        const { done, value } = await reader.read();
        aborted.throwIfAborted();
        if (done) break;
        heard();
        hash.update(value);
        await handle.writeFile(value);
        received += value.length;
        if (total > 0) onFraction(received / total);
      }
      return hash.digest('hex');
    } catch (e) {
      throw aborted.aborted ? aborted.reason : e;
    } finally {
      clearTimeout(stallTimer);
      await handle?.close();
    }
  }

  // Zip-slip guard: entries keep their relative path (voice packs carry
  // directory trees) but must resolve inside destDir.
  function safeEntryPath(destDir, name) {
    const segments = String(name).split(/[\\/]+/).filter((s) => s !== '' && s !== '.');
    const unsafe =
      segments.length === 0 ||
      segments.includes('..') ||
      path.isAbsolute(name) ||
      /^[A-Za-z]:/.test(name);
    const base = path.resolve(destDir);
    const target = unsafe ? null : path.resolve(base, ...segments);
    const rel = target ? path.relative(base, target) : '..';
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
      const err = new Error(`unsafe zip entry: ${name}`);
      err.code = 'ZIP_UNSAFE_ENTRY';
      throw err;
    }
    return target;
  }

  /**
   * Download + install (or update) a pack. onProgress(percent, phase) with
   * phase in 'downloading' | 'verifying' | 'extracting' | 'done'. Aborting
   * `signal` before the swap leaves the installed copy as it was and rejects
   * with DOWNLOAD_CANCELLED.
   */
  async function downloadPack(packId, onProgress = () => {}, { signal } = {}) {
    assertSafePackId(packId);
    sweepLeftovers();
    _activeDownloads++;
    try {
      return await install(packId, onProgress, signal);
    } catch (e) {
      if (!signal?.aborted) throw e;
      const err = new Error(`download cancelled: ${packId}`);
      err.code = 'DOWNLOAD_CANCELLED';
      throw err;
    } finally {
      _activeDownloads--;
      if (_activeDownloads === 0) clearWorkDir();
    }
  }

  // The new copy takes the pack's place; the old one is deleted only after
  // that, and returns if the move fails.
  function swapIn(stagingDir, finalDir, oldDir) {
    fs.rmSync(oldDir, { recursive: true, force: true });
    const replacing = fs.existsSync(finalDir);
    if (replacing) fs.renameSync(finalDir, oldDir);
    try {
      fs.renameSync(stagingDir, finalDir);
    } catch (e) {
      if (replacing) fs.renameSync(oldDir, finalDir);
      throw e;
    }
  }

  async function install(packId, onProgress, signal) {
    const manifest = await fetchManifest(false);
    const entry = (manifest.packs || []).find((p) => p.id === packId);
    // packFilter keeps a domain to its own pack types (one manifest is
    // shared by the ASR and TTS managers).
    if (!entry || (packFilter && !packFilter(entry))) {
      const err = new Error(`pack not in manifest: ${packId}`);
      err.code = 'PACK_UNKNOWN';
      throw err;
    }

    const url = entry.url || `${manifest.baseUrl}/${entry.file}`;
    // Gated again for the download itself (the manifest may be cached).
    assertOnlineAllowed(url);
    logger.info(`Downloading pack ${packId} from ${url}`);
    onProgress(0, 'downloading');

    // A second download of the same pack gets files of its own.
    const root = packsRoot();
    const unique = `${packId}-${crypto.randomUUID().slice(0, 8)}`;
    const stagingDir = path.join(workDir(), `staging-${unique}`);
    fs.mkdirSync(stagingDir, { recursive: true });

    // file:// is unpacked where it lies.
    const local = url.startsWith('file://');
    const zipPath = local ? fileURLToPath(url) : path.join(workDir(), `${unique}.zip`);
    let shown = 0;
    const digest = local
      ? await sha256File(zipPath, signal)
      : await downloadTo(zipPath, url, entry.size, signal, (fraction) => {
        const percent = Math.min(80, Math.round(fraction * 80));
        if (percent === shown) return;
        shown = percent;
        onProgress(percent, 'downloading');
      });

    onProgress(85, 'verifying');
    if (entry.sha256 && digest !== entry.sha256.toLowerCase()) {
      const err = new Error(`checksum mismatch for ${packId}`);
      err.code = 'CHECKSUM_MISMATCH';
      throw err;
    }

    onProgress(90, 'extracting');
    const finalDir = path.join(root, packId);
    await extractZip(zipPath, { fs, resolveTarget: (name) => safeEntryPath(stagingDir, name), signal });

    // pack.json mirrors the manifest entry so offline scans know what's installed
    fs.writeFileSync(
      path.join(stagingDir, 'pack.json'),
      JSON.stringify(
        {
          ...packJsonFields(entry),
          installedAt: new Date().toISOString(),
        },
        null,
        2
      )
    );

    signal?.throwIfAborted();
    // Swap into place: evict the live session first so no file handles linger
    await evictSessions(packId);
    swapIn(stagingDir, finalDir, replacedDir(packId));

    onProgress(100, 'done');
    logger.info(`Pack ${packId} installed at ${finalDir}`);
    return { success: true, packId, version: entry.version };
  }

  // The delete below is recursive and forced: the directory must sit under a
  // root this domain owns, never the root itself.
  function assertInsideAllowedRoot(dir) {
    const roots = (allowedRoots ? allowedRoots() : [packsRoot()]).filter(Boolean);
    const target = path.resolve(dir);
    const contained = roots.some((root) => {
      const rel = path.relative(path.resolve(root), target);
      return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
    });
    if (!contained) {
      logger.error(`Refusing to remove a pack dir outside the packs roots: ${target}`);
      const err = new Error('pack dir outside the packs roots');
      err.code = 'PACK_DIR_OUTSIDE_ROOT';
      throw err;
    }
  }

  // Removes the pack folder entirely; the bundled base copy is not a target.
  async function removePack(packId) {
    assertSafePackId(packId);
    // resolvePackDir lets the domain point at a pack outside the current root.
    const dir = (resolvePackDir && resolvePackDir(packId)) || path.join(packsRoot(), packId);
    assertInsideAllowedRoot(dir);

    if (!fs.existsSync(dir)) {
      if (basePackId !== null && packId === basePackId) {
        const err = new Error('bundled base pack cannot be removed');
        err.code = 'BUILTIN_PACK';
        throw err;
      }
      const err = new Error(`pack not installed: ${packId}`);
      err.code = 'PACK_NOT_INSTALLED';
      throw err;
    }

    await evictSessions(packId);
    // A replaced copy that could not be deleted earlier must not come back.
    fs.rmSync(replacedDir(packId), { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
    logger.info(`Pack ${packId} removed`);
    return { success: true, packId };
  }

  return {
    manifestUrl,
    fetchManifest,
    listPacks,
    downloadPack,
    removePack,
  };
}

module.exports = { createPackManager, compareVersions };
