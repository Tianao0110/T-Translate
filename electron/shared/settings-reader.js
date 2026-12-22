// One settings bucket with its defaults filled in, for the main process.
// The renderer imports settings-defaults.json directly. What each key means:
// docs/design/main-process.md §8.

const DEFAULTS = require('./settings-defaults.json');

// `settings` is the whole saved tree, i.e. store.get('settings').
function settingsBucket(settings, bucket) {
  const merged = { ...DEFAULTS[bucket] };
  for (const [key, value] of Object.entries(settings?.[bucket] || {})) {
    if (value !== null && value !== undefined && value !== '') merged[key] = value;
  }
  return merged;
}

module.exports = { settingsBucket };
