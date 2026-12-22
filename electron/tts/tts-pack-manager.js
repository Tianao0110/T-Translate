// Neural voice pack manager: the TTS twin of audio-pack-manager, sharing the
// audio-models manifest and the model-pack-core machinery but bound to the
// tts-models root and to the worker's TTS engine for eviction. Base packs a
// voice depends on stay out of the list and install / uninstall with it.

const { app, net } = require('electron');
const { store } = require('../state');
const { isOfflineMode } = require('../security/privacy-gate');
const { computePackList, withVoiceRequirements, markNeedsApp, TTS_TYPES } = require('../shared/audio-packs');
const { listInstalledPacks } = require('../listen/asr-models');
const { packRoots } = require('../packs/pack-roots');
const engineManager = require('../listen/audio-engine-manager');
const { createPackManager } = require('../packs/model-pack-core');
const { MANIFEST_URL } = require('../listen/audio-pack-manager');

const { packsRoot, packsRoots, listAllInstalled } = packRoots('tts-models', listInstalledPacks);

const manager = createPackManager({
  manifestUrl: MANIFEST_URL,
  packsRoot,
  resolvePackDir: (packId) => listAllInstalled().find((p) => p.id === packId)?.dir || null,
  allowedRoots: packsRoots,
  listInstalled: listAllInstalled,
  // Awaited so the swap never races the worker's open handles.
  evictSessions: (packId) => engineManager.unloadTtsAndWait(packId),
  computePackList: (installed, manifest) => computePackList(installed, manifest, TTS_TYPES),
  packFilter: (entry) => TTS_TYPES.includes(entry.type),
  // pack.json alone builds the worker config and the voice picker.
  packJsonFields: (entry) => ({
    id: entry.id,
    version: entry.version,
    type: entry.type,
    model: entry.model,
    engine: entry.engine,
    sampleRate: entry.sampleRate,
    languages: entry.languages,
    files: entry.files,
    voiceGroups: entry.voiceGroups,
    featured: entry.featured,
    preferMixed: entry.preferMixed === true,
    ...(entry.speedScale !== undefined ? { speedScale: entry.speedScale } : {}),
    ...(entry.base ? { base: entry.base } : {}),
    size: entry.size,
  }),
  basePackId: null,
  offlineGate: () => isOfflineMode(store),
  logLabel: 'TTS-Packs',
  deps: { fetch: (...args) => net.fetch(...args) },
});

// On disk with nothing newer to fetch.
const UP_TO_DATE_STATES = ['installed', 'orphaned'];

// The settings page's list: voices only, each with what it still needs.
async function listPacks(options) {
  const r = await manager.listPacks(options);
  return { ...r, packs: markNeedsApp(withVoiceRequirements(r.packs), app.getVersion()) };
}

// A voice brings its missing base packs first; one progress stream covers
// them all, weighted by size, under the voice's id. A pack this app is too
// old for is refused before anything downloads.
async function downloadPack(packId, onProgress = () => {}, options = {}) {
  const { packs } = await manager.listPacks();
  const voice = markNeedsApp(withVoiceRequirements(packs), app.getVersion()).find((p) => p.id === packId);
  if (voice?.needsApp) {
    const err = new Error(`needs app ${voice.needsApp}`);
    err.code = 'APP_TOO_OLD';
    err.needsApp = voice.needsApp;
    throw err;
  }
  if (!voice?.requires) return manager.downloadPack(packId, onProgress, options);
  const steps = [...voice.requires.missing, ...(UP_TO_DATE_STATES.includes(voice.status) ? [] : [packId])];
  const sizeOf = (id) => packs.find((p) => p.id === id)?.size || 1;
  const total = steps.reduce((sum, id) => sum + sizeOf(id), 0);
  let done = 0;
  let last = null;
  for (const id of steps) {
    const w = sizeOf(id);
    last = await manager.downloadPack(id, (pct, phase) => {
      if (pct < 0) return;
      onProgress(Math.min(99, Math.round(((done + (w * pct) / 100) / total) * 100)), phase === 'done' ? 'downloading' : phase);
    }, options);
    done += w;
  }
  onProgress(100, 'done');
  return { success: true, packId, version: last?.version || voice.version };
}

// A voice takes along the base packs no other installed voice uses.
async function removePack(packId) {
  const installed = computePackList(listAllInstalled(), null, TTS_TYPES);
  const voice = withVoiceRequirements(installed).find((p) => p.id === packId);
  const r = await manager.removePack(packId);
  if (r?.success) {
    for (const id of voice?.requires?.removesWith || []) await manager.removePack(id);
  }
  return r;
}

module.exports = {
  packsRoot,
  packsRoots,
  listPacks,
  downloadPack,
  removePack,
};
