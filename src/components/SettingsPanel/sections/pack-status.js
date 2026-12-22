// Whether a pack row's status means it is on disk, whatever its version.
// Statuses come from electron/shared/pack-list.js.
const INSTALLED_STATES = ['installed', 'update-available', 'orphaned'];

export const isPackInstalled = (pack) => INSTALLED_STATES.includes(pack?.status);
