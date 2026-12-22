// Shared constants for SettingsPanel: defaults, nav, settings shape, migrations.

import {
  Globe, Shield, Info, Eye, Palette, Layers, MousePointer, Server,
  FileText, Sparkles, AudioLines, Cpu, BookOpen
} from 'lucide-react';

import defaults from '../../../electron/shared/settings-defaults.json';

// `basic: true` flags items shown in the simplified settings view.
// `keywords` powers the in-settings search.
export const NAV_ITEMS = [
  { id: 'providers', icon: Server, group: 'translation', basic: true, keywords: ['provider', 'openai', 'deepl', 'gemini', 'deepseek', 'local', 'api', '翻译源', '本地'] },
  { id: 'translation', icon: Globe, group: 'translation', basic: true, keywords: ['language', 'source', 'target', 'auto', 'stream', 'screenshot', 'pin', '翻译', '语言', '流式', '截图', '贴图'] },
  { id: 'selection', icon: MousePointer, group: 'translation', keywords: ['selection', 'mouse', 'trigger', 'button', '划词', '选中', '鼠标'] },
  { id: 'floatingWindow', icon: Layers, group: 'translation', keywords: ['glass', 'floating', 'overlay', 'pin', '玻璃', '透明', '置顶', '悬浮', '散点', '整段'] },
  { id: 'document', icon: FileText, group: 'translation', keywords: ['document', 'pdf', 'docx', 'epub', 'srt', 'subtitle', 'layout', 'doclayout', '文档', '字幕', '版面', '公式'] },
  { id: 'aiActions', icon: Sparkles, group: 'translation', keywords: ['ai', 'action', 'summarize', 'explain', 'import', 'prompt', 'AI', '动作', '总结', '讲解', '理解', '导入'] },
  { id: 'llm', icon: Cpu, group: 'system', basic: true, keywords: ['llm', 'model', 'built-in', 'local', 'gguf', 'qwen', 'tengine', 'engine', 'gpu', 'vulkan', 'webgpu', '内置', '模型', '本地', '大模型', '引擎', '显卡', '加速'] },
  { id: 'ocr', icon: Eye, group: 'system', keywords: ['ocr', 'recognize', 'screenshot', 'image', 'rapidocr', 'llm', '识别', '截图'] },
  // Listen (recognition models) and speech (read-aloud) live under one entry;
  // the keyword halves still route a search to the right sub-page (index.jsx).
  { id: 'audio', icon: AudioLines, group: 'system', keywords: ['audio', 'tts', 'speech', 'voice', 'volume', 'rate', '朗读', '语音', '语速', '音色', 'listen', 'asr', 'subtitle', 'caption', 'model', 'sensevoice', '听译', '字幕', '识别', '模型', '语音识别', '音频'] },
  { id: 'interface', icon: Palette, group: 'system', basic: true, keywords: ['theme', 'dark', 'light', 'font', 'appearance', '界面', '主题', '外观'] },
  { id: 'privacy', icon: Shield, group: 'system', keywords: ['privacy', 'security', 'mode', 'history', 'data', 'storage', 'folder', '隐私', '安全', '记录', '数据', '存储', '目录', '文件夹'] },
  { id: 'manual', icon: BookOpen, group: 'system', basic: true, keywords: ['manual', 'guide', 'help', 'how', '说明', '帮助', '教程', '使用'] },
  { id: 'about', icon: Info, group: 'system', basic: true, keywords: ['about', 'version', 'info', '关于', '版本'] },
];

// The settings page's shape: the shared defaults, except that it owns neither
// the language pair (the translation store does) nor the providers
// (ProviderSettings does). Key meanings: docs/design/main-process.md §8.
export const DEFAULT_SETTINGS = {
  ...defaults,
  translation: {
    providers: [],
    providerConfigs: {},
    sameLanguageBehavior: defaults.translation.sameLanguageBehavior,
  },
};

// Pre-0.2.9 settings.document keys: batchMaxSegments maps onto concurrency,
// the rest are dropped.
const migrateDocumentSettings = (saved) => {
  const migrated = {
    ...DEFAULT_SETTINGS.document,
    filters: { ...DEFAULT_SETTINGS.document.filters },
  };
  if (!saved || typeof saved !== 'object') return migrated;

  if (typeof saved.maxCharsPerSegment === 'number') {
    migrated.maxCharsPerSegment = saved.maxCharsPerSegment;
  }
  if (typeof saved.concurrency === 'number') {
    migrated.concurrency = saved.concurrency;
  } else if (typeof saved.batchMaxSegments === 'number') {
    migrated.concurrency = Math.min(Math.max(saved.batchMaxSegments, 1), 6);
  }
  if (typeof saved.displayStyle === 'string') {
    migrated.displayStyle = saved.displayStyle;
  }
  if (saved.filters && typeof saved.filters === 'object') {
    for (const key of Object.keys(migrated.filters)) {
      if (saved.filters[key] !== undefined) {
        migrated.filters[key] = saved.filters[key];
      }
    }
  }
  return migrated;
};

// Merges saved settings into the current default shape and rewrites any old
// flat-keyed fields (endpoint, providers, selectionXxx, glassXxx) into the
// current nested object layout.
export const migrateOldSettings = (savedSettings) => {
  if (!savedSettings) return null;

  // Deep-merge each known nested key so a partial saved object still gets all
  // newly-added defaults
  const migrated = {
    ...DEFAULT_SETTINGS,
    ...savedSettings,
    interface: {
      ...DEFAULT_SETTINGS.interface,
      ...(savedSettings.interface || {}),
    },
    startup: {
      ...DEFAULT_SETTINGS.startup,
      ...(savedSettings.startup || {}),
    },
    translation: {
      ...DEFAULT_SETTINGS.translation,
      ...(savedSettings.translation || {}),
    },
    document: migrateDocumentSettings(savedSettings.document),
    privacy: {
      ...DEFAULT_SETTINGS.privacy,
      ...(savedSettings.privacy || {}),
    },
    floatingWindow: {
      ...DEFAULT_SETTINGS.floatingWindow,
      ...(savedSettings.floatingWindow || {}),
    },
    selection: {
      ...DEFAULT_SETTINGS.selection,
      ...(savedSettings.selection || {}),
    },
    ocr: {
      ...DEFAULT_SETTINGS.ocr,
      ...(savedSettings.ocr || {}),
    },
    llm: {
      ...DEFAULT_SETTINGS.llm,
      ...(savedSettings.llm || {}),
    },
    aiActions: {
      ...DEFAULT_SETTINGS.aiActions,
      ...(savedSettings.aiActions || {}),
    },
    tts: {
      ...DEFAULT_SETTINGS.tts,
      ...(savedSettings.tts || {}),
    },
    screenshot: {
      ...DEFAULT_SETTINGS.screenshot,
      ...(savedSettings.screenshot || {}),
    },
    shortcuts: {
      ...DEFAULT_SETTINGS.shortcuts,
      ...(savedSettings.shortcuts || {}),
    },
  };

  // Old settings.connection.endpoint -> ocr.llmEndpoint (explicit value wins).
  const legacyEndpoint = savedSettings.connection?.endpoint || savedSettings.endpoint;
  if (legacyEndpoint && !savedSettings.ocr?.llmEndpoint) {
    migrated.ocr = { ...migrated.ocr, llmEndpoint: legacyEndpoint };
  }
  delete migrated.connection;

  // settings.providers (old) -> settings.translation.providers
  if (savedSettings.providers?.list && !savedSettings.translation?.providers) {
    migrated.translation = {
      ...migrated.translation,
      providers: savedSettings.providers.list,
      providerConfigs: savedSettings.providers.configs,
    };
  }
  // Drop the bucket unconditionally (old installs carry an empty one).
  delete migrated.providers;

  // Retired floatingWindow.lockTargetLang -> sameLanguageBehavior 'original'.
  if (savedSettings.floatingWindow?.lockTargetLang === true
      && !savedSettings.translation?.sameLanguageBehavior) {
    migrated.translation.sameLanguageBehavior = 'original';
  }
  delete migrated.floatingWindow.lockTargetLang;

  // Pre-v0.2 flat selectionXxx -> selection nested object (only `enabled`).
  if (!savedSettings.selection || typeof savedSettings.selection !== 'object') {
    migrated.selection = {
      ...DEFAULT_SETTINGS.selection,
      enabled: savedSettings.selectionEnabled || false,
    };
  }

  // Legacy `settings.glass` bucket -> `floatingWindow` (only `opacity`).
  if (savedSettings.glass && typeof savedSettings.glass === 'object') {
    if (savedSettings.floatingWindow?.defaultOpacity === undefined &&
        typeof savedSettings.glass.opacity === 'number') {
      migrated.floatingWindow.defaultOpacity = savedSettings.glass.opacity;
    }
    delete migrated.glass;
  }

  // Retired 'paddle-ocr' engine id -> 'rapid-ocr'.
  if (migrated.ocr?.engine === 'paddle-ocr') {
    migrated.ocr.engine = 'rapid-ocr';
  }

  // Dead keys from the pre-0.2.9 privacy plumbing.
  delete migrated.privacyMode;
  if (migrated.privacy) delete migrated.privacy.mode;

  return migrated;
};
