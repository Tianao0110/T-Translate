// A full settings reset puts the main process back into standard mode.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';

vi.mock('../../../src/translation/stack-client.js', () => ({
  default: {
    initialized: true,
    init: vi.fn(() => Promise.resolve()),
    onChanged: () => () => {},
    translate: vi.fn(),
    ocr: { recognize: vi.fn() },
  },
}));

vi.mock('../../../src/ocr/ocr-key-vault.js', () => ({
  migrateLegacyOcrSecrets: vi.fn(() => Promise.resolve()),
  decryptOcrSecrets: vi.fn(async (ocr) => ocr),
  encryptOcrSecrets: vi.fn(async (ocr) => ocr),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_key, fallback) => (typeof fallback === 'string' ? fallback : _key), i18n: { language: 'zh' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const SettingsPanel = (await import('../../../src/components/SettingsPanel/index.jsx')).default;

const setMode = vi.fn(() => Promise.resolve({ success: true }));

beforeEach(() => {
  setMode.mockClear();
  window.electron = { privacy: { setMode } };
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  window.electron = undefined;
});

describe('SettingsPanel reset all', () => {
  it('tells the main process to return to standard mode', async () => {
    const { container } = render(
      <SettingsPanel showNotification={() => {}} initialSection="about" onSectionConsumed={() => {}} />
    );
    fireEvent.click(container.querySelector('.about-footer .link-button.danger'));
    fireEvent.click(container.querySelector('.confirm-btn.danger'));

    await waitFor(() => expect(setMode).toHaveBeenCalledWith('standard'));
  });
});
