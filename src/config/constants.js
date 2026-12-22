// The only copy of these constants; the renderer and the stack bundle both import it.

export const PRIVACY_MODES = {
  STANDARD: 'standard',
  OFFLINE: 'offline',
  SECURE: 'secure',
};

export const THEMES = {
  LIGHT: 'light',
  DARK: 'dark',
  FRESH: 'fresh',
};

export const OCR_ENGINES = {
  LLM_VISION: 'llm-vision',
  TENGINE_VISION: 'tengine-vision',
  RAPID_OCR: 'rapid-ocr',
  WINDOWS_OCR: 'windows-ocr',
  OCRSPACE: 'ocrspace',
  GOOGLE_VISION: 'google-vision',
  AZURE_OCR: 'azure-ocr',
  BAIDU_OCR: 'baidu-ocr',
};

export const TRANSLATION_STATUS = {
  IDLE: 'idle',
  TRANSLATING: 'translating',
  SUCCESS: 'success',
  ERROR: 'error',
};

export const LANGUAGE_CODES = {
  AUTO: 'auto',
  ZH: 'zh',
  ZH_TW: 'zh-TW',
  EN: 'en',
  JA: 'ja',
  KO: 'ko',
  FR: 'fr',
  DE: 'de',
  ES: 'es',
  RU: 'ru',
  PA: 'pa',
  PT: 'pt',
  IT: 'it',
  NL: 'nl',
  PL: 'pl',
  AR: 'ar',
  TH: 'th',
  VI: 'vi',
};

// The catalogue lives in config/languages.js, shared with the stack.
import { LANGUAGES } from './languages.js';
export { LANGUAGES };

export const PROVIDER_IDS = {
  TENGINE: 'tengine',
  LOCAL_LLM: 'local-llm',
  OPENAI: 'openai',
  DEEPL: 'deepl',
  GEMINI: 'gemini',
  DEEPSEEK: 'deepseek',
  GOOGLE_TRANSLATE: 'google-translate',
  OLLAMA: 'ollama',
  ANTHROPIC: 'anthropic',
  MICROSOFT_TRANSLATOR: 'microsoft-translator',
  BAIDU_TRANSLATE: 'baidu-translate',
};
