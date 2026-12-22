// The one merge behind every pack list on the settings pages: what is on disk
// joined with what the manifest offers. The OCR and audio registries
// (ocr-packs.js, audio-packs.js) say which entries are theirs.

const { compareVersions } = require('../packs/model-pack-core');

// Statuses that mean the pack is on disk, whatever its version.
const INSTALLED_STATES = ['installed', 'update-available', 'orphaned'];

// installedPacks: [{ id, version, ... }] from the disk scan
// manifest: { packs: [...] } or null (offline / unreachable)
// offer(entry): the manifest entry to list, or null to leave it out
// keep(pack): whether an installed pack the manifest does not offer is listed
// Returns [{ id, status, installedVersion?, ...manifestFields }]; status is one
// of INSTALLED_STATES or 'not-installed'.
function mergePackList(installedPacks, manifest, { offer = (entry) => entry, keep = () => true } = {}) {
  const installed = new Map((installedPacks || []).map((p) => [p.id, p]));
  const result = [];

  for (const entry of manifest?.packs || []) {
    const pack = offer(entry);
    if (!pack) continue;
    const local = installed.get(pack.id);
    if (!local) {
      result.push({ ...pack, status: 'not-installed' });
      continue;
    }
    installed.delete(pack.id);
    result.push({
      ...pack,
      status: compareVersions(pack.version, local.version) > 0 ? 'update-available' : 'installed',
      installedVersion: local.version,
    });
  }

  for (const local of installed.values()) {
    if (keep(local)) result.push({ ...local, status: 'orphaned', installedVersion: local.version });
  }

  return result;
}

module.exports = { INSTALLED_STATES, mergePackList };
