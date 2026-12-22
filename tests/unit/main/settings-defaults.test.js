// One set of default settings for both sides: what the main process reads for
// an unsaved key is what the settings page shows.

import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import { DEFAULT_SETTINGS } from '../../../src/components/SettingsPanel/constants.js';

const require = createRequire(import.meta.url);
const { settingsBucket } = require('../../../electron/shared/settings-reader.js');

describe('settingsBucket', () => {
  it('fills an unsaved bucket with what the settings page shows', () => {
    for (const bucket of ['interface', 'floatingWindow', 'selection', 'ocr', 'screenshot', 'tts']) {
      expect(settingsBucket(undefined, bucket)).toEqual(DEFAULT_SETTINGS[bucket]);
    }
  });

  it('keeps saved values, false and 0 included; empty ones fall back', () => {
    const saved = { selection: { autoExplain: false, minChars: 0, maxChars: null, windowOpacity: '' } };
    expect(settingsBucket(saved, 'selection')).toMatchObject({
      autoExplain: false, minChars: 0, maxChars: 2000, windowOpacity: 95,
    });
  });

  it('hands out a copy', () => {
    settingsBucket({}, 'selection').maxChars = 1;
    expect(settingsBucket({}, 'selection').maxChars).toBe(2000);
  });
});
