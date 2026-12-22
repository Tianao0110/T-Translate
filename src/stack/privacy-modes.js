// Privacy modes: the providers and OCR engines each one allows (null = all).
// The main-process stack enforces them; the settings page imports this file
// for its mode picker.

import { PRIVACY_MODES as PRIVACY_MODE_IDS, PROVIDER_IDS, OCR_ENGINES } from '../config/constants.js';

export const PRIVACY_MODES = {
  [PRIVACY_MODE_IDS.STANDARD]: {
    id: PRIVACY_MODE_IDS.STANDARD,
    icon: 'Zap',
    allowedProviders: null,
    allowedOcrEngines: null,
  },

  [PRIVACY_MODE_IDS.SECURE]: {
    id: PRIVACY_MODE_IDS.SECURE,
    icon: 'Shield',
    allowedProviders: null,
    // Windows OCR writes a temp file, so it sits this mode out.
    allowedOcrEngines: Object.values(OCR_ENGINES).filter((id) => id !== OCR_ENGINES.WINDOWS_OCR),
  },

  [PRIVACY_MODE_IDS.OFFLINE]: {
    id: PRIVACY_MODE_IDS.OFFLINE,
    icon: 'Lock',
    allowedProviders: [PROVIDER_IDS.TENGINE, PROVIDER_IDS.LOCAL_LLM, PROVIDER_IDS.OLLAMA],
    allowedOcrEngines: [OCR_ENGINES.LLM_VISION, OCR_ENGINES.TENGINE_VISION, OCR_ENGINES.WINDOWS_OCR, OCR_ENGINES.RAPID_OCR],
  },
};

export function getPrivacyModeConfig(mode) {
  return PRIVACY_MODES[mode] || PRIVACY_MODES[PRIVACY_MODE_IDS.STANDARD];
}

export function isProviderAllowed(providerId, mode) {
  const config = PRIVACY_MODES[mode];
  if (!config) return true;
  if (config.allowedProviders === null) return true;
  return config.allowedProviders.includes(providerId);
}

export function isOcrEngineAllowed(engineId, mode) {
  const config = PRIVACY_MODES[mode];
  if (!config) return true;
  if (config.allowedOcrEngines === null) return true;
  return config.allowedOcrEngines.includes(engineId);
}

export { PRIVACY_MODE_IDS };
