// Pre-translate filters: regex patterns whose matches are protected
// (replaced with placeholders) before sending to the translator, then
// restored after. Used to prevent code, URLs, emails etc. from being
// rewritten by the LLM.

// No logger import here: this file is also bundled into the main-process stack.

// Paths, and only those: "and/or", "km/h", "1/2", dates and "</b>" have
// slashes too, and what is protected is not translated.
const FILE_PATH = new RegExp([
  // From the root or home, at the start of a word: /etc/hosts, ~/notes/a.md
  String.raw`(?<![\p{L}\p{N}_<>/.~:)\]-])~?(?:/[\w.-]*[\w-])+/?`,
  // The same right after a CJK character, from two steps on
  String.raw`(?<=[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af])(?:/[\w.-]*[\w-]){2,}/?`,
  // From here: ./build, ../lib/a, src/stack/service.js
  String.raw`(?<![\w/.-])\.{1,2}(?:/[\w.-]*[\w-])+/?`,
  String.raw`(?<![\w/.-])(?:[\w-][\w.-]*/)+[\w.-]*\.[A-Za-z]\w{0,7}(?![\w/])`,
  // Windows: folders may have spaces, the last part may not
  String.raw`(?<![A-Za-z])[A-Za-z]:\\(?:[^\\/:*?"<>|\r\n]{1,60}\\)*(?:[\w.-]*[\w-])?`,
].join('|'), 'gu');

// Each filter: { name, pattern (RegExp, MUST be /g), description, enabled }.
const DEFAULT_FILTERS = [
  {
    name: 'code_block',
    pattern: /```[\s\S]*?```/g,
    description: '代码块 (```...```)',
    enabled: true,
  },
  {
    name: 'inline_code',
    pattern: /`[^`\n]+`/g,
    description: '行内代码 (`...`)',
    enabled: true,
  },
  {
    name: 'model_marker',
    pattern: /<[|｜][^|｜<>\n]{1,40}[|｜]>/g,
    description: 'Chat turn marker (<|im_end|>)',
    enabled: true,
  },
  {
    name: 'url',
    pattern: /https?:\/\/[^\s<>"'\]）》]+/g,
    description: 'URL 链接',
    enabled: true,
  },
  {
    name: 'email',
    pattern: /[\w.-]+@[\w.-]+\.\w{2,}/g,
    description: '邮箱地址',
    enabled: true,
  },
  {
    name: 'file_path',
    pattern: FILE_PATH,
    description: '文件路径',
    enabled: true,
  },
  {
    name: 'placeholder_curly',
    pattern: /\{\{[^}]+\}\}/g,
    description: '占位符 {{xxx}}',
    enabled: true,
  },
  {
    name: 'placeholder_percent',
    pattern: /%\w+%/g,
    description: '占位符 %xxx%',
    enabled: true,
  },
  {
    name: 'html_tag',
    pattern: /<\/?[a-zA-Z][^>]*>/g,
    description: 'HTML 标签',
    enabled: false,  // off by default — too greedy for prose
  },
  {
    name: 'markdown_link',
    pattern: /\[([^\]]+)\]\([^)]+\)/g,
    description: 'Markdown 链接 [text](url)',
    enabled: false,  // off by default — usually we want link text translated
  },
  {
    name: 'version_number',
    // A `v` prefix, or three segments: a bare "0.3" is a decimal.
    pattern: /\bv\d+\.\d+(?:\.\d+)*(?:-[\w.]+)?\b|\b\d+\.\d+\.\d+(?:\.\d+)*(?:-[\w.]+)?\b/g,
    description: '版本号 (v1.2.3)',
    enabled: true,
  },
  {
    name: 'hex_color',
    pattern: /#[0-9a-fA-F]{3,8}\b/g,
    description: '颜色代码 (#fff, #ffffff)',
    enabled: true,
  },
];

export function getEnabledFilters() {
  return DEFAULT_FILTERS.filter(f => f.enabled);
}

export default {
  DEFAULT_FILTERS,
  getEnabledFilters,
};
