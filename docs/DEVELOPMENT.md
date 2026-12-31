# T-Translate 开发者指南

本文档介绍如何为 T-Translate 开发自定义翻译源（Provider）和 OCR 引擎，以及 UI/样式规范与调试方法。

> **v0.3.1 起的关键事实**：翻译源与在线 OCR 引擎全部运行在**主进程翻译栈**（`src/stack/`，经 esbuild 打包为 `electron/generated/translation-stack.cjs`），渲染进程不再包含任何翻译/在线 OCR 网络代码。开发新翻译源 = 改 `src/stack/`，不是改渲染端。

---

## 开发者视角的代码分布

```
src/stack/                      # 主进程翻译栈（ESM 源码，esbuild 打包，运行时单实例）
├── index.js                    # createStack 入口（ctx 依赖注入）
├── service.js                  # 调度：provider 路由/降级/两级缓存/免译过滤器/隐私门控
├── registry.js                 # 翻译源注册表 + DEFAULT_PRIORITY
├── runtime.js                  # rtFetch（Electron net.fetch 封装，网络唯一出口）
├── i18n.js                     # 栈内 _t（复用 src/i18n/locales 词表）
├── language-id.js              # 同一种字母的语言由识别器投票（规则在 language-vote.js）
├── providers/
│   ├── base.js                 # BaseProvider + _t + combineSignal
│   ├── metadata.js             # ★ 跨端共享元数据表（configSchema 驱动表单与密钥加密）
│   ├── presets-core.js         # OpenAI 兼容预设（加兼容源只需在这加条目）
│   ├── presets.js              # 预设 → Provider 类的包装
│   ├── openai-compatible.js    # 预设共用的 OpenAI 兼容基类
│   ├── retired-models.js       # 厂商已关停的型号名 → 现役名（registry 三个入口都过一遍）
│   ├── tengine.js              # 内置模型源（不联网，见下文「内置模型与 T-Engine」）
│   └── <id>.js                 # 独立翻译源类（deepl/gemini/anthropic/...）
└── ocr/
    ├── base.js                 # BaseOCREngine + _t
    ├── manager.js              # ★ OCR 引擎注册表 + 自动降级链 + vision 全局锁
    ├── local-bridge.js         # 本地引擎桥（主进程内直调 ocr-engine/windows-ocr）
    ├── blocks.js               # 行框契约（各引擎坐标统一成像素框）
    ├── result-quality.js       # 「读不出来」的判定门槛
    ├── tengine-vision.js       # 内置视觉模型引擎
    ├── vision-routing.js       # 选中内置视觉模型时的智能分配
    └── <id>.js                 # 在线引擎类（ocrspace/google-vision/azure/baidu/llm-vision）

src/（渲染端，只管 UI）
├── translation/stack-client.js # 栈的渲染端客户端（stack:* IPC，同名 API）
├── config/provider-icons.js    # ★ 翻译源图标 + 显示顺序（渲染端专属，svg 不进栈 bundle）
├── assets/provider-icons/      # 翻译源 svg 图标
└── components/ProviderSettings # 按 metadata.configSchema 自动渲染配置表单
```

### 栈内三条铁律（违反 = 必然出 bug）

1. **网络请求只能走 `rtFetch`**（`../runtime.js`）——它是 Electron `net.fetch`，走 Chromium 网络栈和系统代理。直接用 Node `fetch` 会绕过代理，代理用户直接断网。
2. **栈内禁止 import `electron`、`window`、`localStorage`**——栈被 esbuild 打包进主进程，环境依赖全部经 `createStack(ctx)` 注入。
3. **用户可见文案走 `_t(key, 中文fallback)`**——栈有独立 i18n 实例，词表与渲染端同源（`src/i18n/locales`），新增 key 两端词表都要加并过 `npm run check:i18n`。

---

## 新增翻译源（Provider）

### 路线 A：OpenAI 兼容 API（最常见，零类文件）

很多服务商（SiliconFlow、Moonshot、各类中转站…）都暴露 OpenAI 兼容接口。只需两步：

1. `src/stack/providers/presets-core.js` 的 `PRESET_CORE` 加一个条目：

```javascript
{
  id: 'my-service',
  defaults: {
    apiKey: '',
    model: 'default-model',
    endpoint: 'https://api.my-service.com/v1',
    timeout: 15000,
  },
  latencyLevel: 'fast',        // 'fast' | 'medium' | 'slow'
  requiresNetwork: true,
  hooks: {
    requireApiKey: true,       // 未配置 key 时直接短路报错
    // 可选：filterModels、fieldAdapter 等，参考 openai 条目
  },
},
```

2. `src/stack/providers/metadata.js` 加对应的元数据 + `configSchema`（见下文），
   再按「渲染端登记」补图标即可。

### 路线 B：独立协议的翻译源

在 `src/stack/providers/my-provider.js` 创建类（参考 `deepl.js`，它是最小的独立源）：

```javascript
import { BaseProvider, _t, combineSignal } from './base.js';
import { PROVIDER_METADATA } from './metadata.js';
import { rtFetch } from '../runtime.js';

class MyProvider extends BaseProvider {
  // 元数据不写在类里 —— 单源在 metadata.js（跨端共享）
  static metadata = PROVIDER_METADATA['my-provider'];

  constructor(config = {}) {
    super({ apiKey: '', timeout: 15000, ...config });
  }

  get latencyLevel() { return 'fast'; }      // 'fast' | 'medium' | 'slow'
  get requiresNetwork() { return true; }     // 离线模式白名单依据，必须诚实
  get supportsStreaming() { return false; }

  async translate(text, sourceLang = 'auto', targetLang = 'zh', options = {}) {
    if (!this.config.apiKey) {
      return { success: false, error: _t('providerError.notConfigured', '未配置 API Key') };
    }
    try {
      const response = await rtFetch(`${this.baseUrl}/translate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.config.apiKey}` },
        body: JSON.stringify({ text, source: sourceLang, target: targetLang }),
        // combineSignal 合并调用方 abort 信号与超时 —— 取消翻译真的会断请求
        signal: combineSignal(options.signal, this.config.timeout),
      });
      if (!response.ok) return { success: false, error: `HTTP ${response.status}` };
      const data = await response.json();
      return data.translation
        ? { success: true, text: data.translation }
        : { success: false, error: _t('providerError.emptyResult', '翻译结果为空') };
    } catch (error) {
      return { success: false, error: error.message };
    }
  }

  // 可选：translateStream(text, src, tgt, onChunk, options)、testConnection()、getModels()
}

export default MyProvider;
```

### 元数据表（两条路线都必做）

`src/stack/providers/metadata.js` 加条目。**这张表是单源**：渲染端设置表单按 `configSchema` 自动生成，主进程按 `encrypted: true` 决定哪些字段进 DPAPI 加密仓——两端不会漂移。表内必须保持纯 JSON 可序列化（会原样过 IPC）。

```javascript
'my-provider': {
  id: 'my-provider',
  name: '我的翻译源',
  description: '一句话描述',
  color: '#3b82f6',            // 卡片强调色（品牌色，数据例外可写死）
  type: 'llm',                 // 'llm' | 'api' | 'traditional'
  supportsChat: true,          // 必填：类里实现了 chat() 才能写 true，AI 动作靠它选源
  helpUrl: 'https://...',      // "获取 API Key" 跳转
  configSchema: {
    apiKey: { type: 'password', label: 'API Key', required: true, encrypted: true, placeholder: 'sk-...' },
    baseUrl: { type: 'text', label: 'API 地址', default: 'https://...', required: false },
    model:  { type: 'text', label: '模型', default: '...', required: false },
    timeout:{ type: 'number', label: '超时 (ms)', default: 15000, required: false },
  },
},
```

字段类型：`text` / `password`（配 `encrypted: true` 走 safeStorage）/ `select`（带 `options`）/ `checkbox` / `number`。

两条单测守这张表，加源后会自动覆盖到：

- `tests/unit/stack/provider-chat.test.js`：每个源都要声明 `supportsChat`，且与类里有没有 `chat()` 一致。
- `tests/unit/stack/provider-models.test.js`：`model` 的表单默认值必须等于类（或预设）里的默认值、`placeholder` 同值，且不在 `retired-models.js` 的停用名单里。**默认型号要写厂商现役的名字**，动手前对一遍它的弃用页；厂商关停某个名字后，把它登进 `retired-models.js`（只收已关停的，见 `docs/design/stack.md` 第 4 节）。

### 注册与渲染端登记

1. **栈注册**：`src/stack/registry.js` —— import 类 + 加进 `providerClasses` + `DEFAULT_PRIORITY.normal` 排个位置（路线 A 的预设自动注册，跳过 import）。
2. **渲染端图标**：svg 放 `src/assets/provider-icons/my-provider.svg`，在 `src/config/provider-icons.js` 的 `PROVIDER_ICONS` 和 `ORDER` 各加一行（ORDER 决定设置页显示顺序）。
3. **常量表**：把 id 加进 `src/config/constants.js` 的 `PROVIDER_IDS`。

### 验证

```bash
npm run stack:build   # 栈必须能打包
npm test              # 单测
npm start             # 实测：设置页出卡片、填 key、测试连接、翻译
```

---

## 新增 AI 动作（总结 / 理解那一族）

**动作是数据不是代码**——正常情况下你不写 JS，只加一份配置。

内置动作加在 `src/config/ai-actions.js` 的 `BUILTIN_AI_ACTIONS`；用户侧的第三方
动作走设置页「AI 动作 → 导入配置文件」，两者字段完全一致、过同一个闸门。

```javascript
{
  id: 'explain-steps',              // 小写字母/数字/连字符，2-40 位
  schemaVersion: 1,
  icon: 'Lightbulb',                // lucide 名或 'ai'（文字 AI 徽章），见 shared/AiActionIcon.jsx 的映射
  nameKey: 'aiActions.xxx.name',    // 内置用 i18n key；导入的用 labels: { zh, en }
  capability: 'text',               // 'text' 需要能对话的源；'vision' 需要视觉模型
  outputLanguage: 'target',         // target/source/ui 或语言码——模型用哪种语言回答
  history: 'attach',                // 'attach' 挂到翻译条目下；'none' 不进主历史
  trigger: {
    surfaces: ['floating'],         // selection | screenshot | floating | document
    displayModes: ['unified'],      // null = 不限；散点内容通常没有总结价值
    minLength: { cjk: 150, latin: 120 },  // null = 不卡长度
    mode: 'understand',             // translate=看的一侧 / understand=懂的一侧 / any
  },
  prompts:       { zh: { system, user }, en: { ... } },   // 路径 A：喂识别出的文本
  visionPrompts: { zh: { system, user }, en: { ... } },   // 路径 B：喂截图本身（可省）
  kindPrompts:   { code: { zh, en }, error: { ... }, formula: { ... } },  // 路径 A 按内容类型换（可省）
}
```

要点：

- **模板变量只有四个**：`{{sourceText}}` `{{translatedText}}` `{{sourceLanguage}}`
  `{{outputLanguage}}`。写错的变量名会在导入时被拒收，不会被当字面量发给模型
- **提示词必须双语**：中文包裹的指令会把弱模型带偏成中文回答（和 `ai/ai-prompts`
  同一个理由）
- **带了 `visionPrompts` 才算支持路径 B**。措辞得换——图里没有 `{{sourceText}}`
  可以贴，模型是在看版面
- **`mode: 'understand'` 的动作会接管悬浮窗的理解模式和划词卡片的自动讲解**，导入的
  优先于内置：装一份就换掉默认的「讲解」，主程序不用改
- **`kindPrompts` 按内容类型换提示词**：只用在路径 A，类型由 `src/ai/content-kind.js`
  判定（code / error / formula），没有对应的一套就用 `prompts`。别把「如果是代码就……」
  写进同一份提示词——小模型会把代码那套硬套到普通文字上

改完跑 `npm test`——`tests/unit/renderer/ai-actions.test.js` 覆盖触发判定与导入校验。

---

## 新增语言

语言目录是**一张共享表**：`src/config/languages.js`，渲染端（选择器）和主进程栈
（提示词里的语言名）共用同一份。加一种语言：

1. `LANGUAGES` 加一条 `{ code, name, nativeName, en }`
2. 如果它的中文名首字不在 `PINYIN_INITIALS` 里，补一个字→拼音首字母的映射
   （中文界面的字母索引靠它，缺了会静默落进 `#` 组）
3. `npm run check:languages` —— 校验目录无重复码、具名枚举是子集、各 provider
   映射不含目录外的语言
4. `node scripts/bench/verify-google-languages.mjs` —— 逐个向谷歌实际请求一次翻译，
   报出被拒绝或原样返回的码。**别靠肉眼保证码是对的**：错的码不会抛错，只会
   静默返回未翻译的原文。这个脚本不进 check:all（一种语言一次网络请求）

传统翻译源的映射按需补：Google/微软吃 ISO 码、未映射直传；百度那套是自定义码
（jp/kor/fra/vie），漏了会发出它不认识的码；DeepL 未映射即报"不支持"，是刻意的。

## OCR 支持一门新语言

先分清两件事：**翻译语言**（134 种，src/config/languages.js）和 **OCR 识别语言**
（59 种，src/config/ocr-languages.js）。后者取决于模型字典里有没有那套字形，
跟翻译能力无关。

加一种之前**必须先验**，别照抄上游文档——它两个方向都错过：

1. 拿到该语言的模型字典（内置包在 `resources/ocr/base/dic.txt`，语言包在
   `<模型目录>/ocr-models/<pack>/`），检查这门语言的全部字形在不在
2. 字形在 ≠ 能读。越南语字典里 ă â đ ê ô ơ ư 全有，但没有任何叠调符号，
   实跑返回的文本会把声调全丢掉，置信度还是 0.985。**渲染一张样图跑一遍真
   引擎**是唯一可靠的判据
3. 通过了就同时改两处——src/config/ocr-languages.js 与
   electron/shared/ocr-packs.js 的 LANGUAGE_TO_PACK（渲染进程不能 import 主
   进程代码，所以必须两份），`npm run check:languages` 校验二者相等
4. 语言名不用加 i18n 键，从 134 目录那张表取

判定「读不出来」的门槛在 src/stack/ocr/result-quality.js，里面的数字全部是
实测值，改动前先看那份注释。

## 新增 OCR 引擎

在线 OCR 引擎同样活在栈里：`src/stack/ocr/my-ocr.js`（参考 `ocrspace.js`，最小样板）：

```javascript
import { BaseOCREngine, _t } from './base.js';
import { rtFetch } from '../runtime.js';

class MyOCREngine extends BaseOCREngine {
  static metadata = {
    id: 'my-ocr',
    name: '我的 OCR',
    description: '一句话描述',
    type: 'online',            // OCR 元数据独立于翻译源表，直接写在类上
    tier: 3,                   // 1=本地首选 2=视觉模型 3=在线 API
    priority: 40,              // 降级链内排序（越小越优先）
    isOnline: true,            // 离线模式白名单依据，必须诚实
    configSchema: { apiKey: { type: 'password', label: 'API Key', required: true, encrypted: true } },
    helpUrl: 'https://...',
  };

  constructor(config = {}) { super({ apiKey: '', ...config }); }

  async isAvailable() { return !!this.config.apiKey; }

  async recognize(input, options = {}) {
    const base64 = this.ensureBase64(input).replace(/^data:image\/\w+;base64,/, '');
    const response = await rtFetch('https://api.my-ocr.com/recognize', { /* ... */ });
    const data = await response.json();
    return data.text
      ? { success: true, text: this.cleanText(data.text), engine: 'my-ocr' }
      : { success: false, error: _t('ocr.noText', '未识别到文字') };
  }
}

export default MyOCREngine;
```

登记三处：

1. `src/stack/ocr/manager.js` —— import + `engines` 表 + `DEFAULT_OCR_PRIORITY`（决定自动降级链位置）。
2. `src/config/constants.js` 的 `OCR_ENGINES` 常量表。
3. 设置页 UI：`src/components/SettingsPanel/sections/OcrSection.jsx` 加引擎卡片（参考现有在线引擎块；密钥输入走统一的 OCR 密钥仓，保存时自动 DPAPI 加密）。

注意：非标准隐私模式下引擎走 `allowedEngines` 白名单（`src/stack/privacy-modes.js`），新在线引擎默认**不在**离线白名单——这是设计，不要绕。

---

## 内置模型与 T-Engine

内置本地模型（翻译源 `tengine`）、内置视觉模型（OCR 引擎 `tengine-vision`）和听译高精度档的语音模型不走上面两条路线：它们是 T-Engine 引擎层的宿主，全部细节在 [T-ENGINE.md](T-ENGINE.md)。改它之前只需记住：

- **白名单在 `electron/shared/llm-packs.js`**，一个模型 = 文件名 + 大小 + 哈希 + 角色（`general` / `mt` / `vision` / `asr`，视觉包与语音包是模型 + mmproj 两个文件各自钉哈希）。加模型就是加一行，再跑对应的 smoke 过一遍
- **运行时钉版**：`npm run llama:runtime` 按 `llama-manifest.json` 下载并逐文件校验官方 llama.cpp DLL；换版走 T-ENGINE.md 第九节的检查单，ABI 结构体改动必须同步 `llama-abi.js` 的 SIZES / GOLDEN 单测
- **开发者门**：`settings.llm.allowUnlistedModels` 或环境变量 `TT_TENGINE_DEV=1` 才能加载文件夹里的非白名单 GGUF；试用报告在 `data\logs\tengine-trial-*.jsonl`
- **思考模式一律禁止**（logit 禁 token + 模板 + 流过滤三层），新模型接入时先确认它的 think token id
- **视觉槽只在显卡上接活**，这是主程序（`llm-manager.js` 与 `src/stack/ocr/vision-routing.js`）的决定，运行时里不放尺寸上限和路由规则
- **语音槽显卡与 CPU 都接活**：两个尺寸都装了时，显卡开着且独立显卡显存 8 GB 以上用 1.7B，其余用 0.6B（显存从 LLM 宿主的 ready 信息读）；答得慢或出错时由听译 worker 回落到标准档（T-ENGINE.md 的 P10），运行时不管

**冒烟与基准**（改到对应层就跑，发版前全跑）：

| 命令 | 覆盖 |
| --- | --- |
| `npm run smoke:llm -- --model <gguf>` | 纯 Node 驱动 runtime worker：载入、前缀复用、禁思考、取消、探针 |
| `npm run smoke:llm-vision -- --model <gguf> --mmproj <gguf>` | 同上的视觉路径：固定图带框读回、取消、卸载 |
| `npx electron scripts/smoke/smoke-llm-host.js --model <gguf> [--gpu]` | 真 utilityProcess：载入、流式、取消、自检、探针、杀进程重生 |
| `npx electron scripts/smoke/smoke-llm-vision-host.js --model <gguf> --mmproj <gguf> [--gpu]` | 视觉槽端到端含智能分配 |
| `npm run smoke:llm-asr -- --model <gguf> --mmproj <gguf> [--provider gpu]` | 同上的音频路径：自检句读回、噪声不出字、坏输入拒收、取消、卸载 |
| `npx electron scripts/smoke/smoke-llm-asr-host.js --dir <放语音包的文件夹> [--text <gguf>]` | 语音槽端到端：扫描、按后端挑尺寸、GPU 与 CPU 识别、显卡自检、与文本宿主并存 |
| `npx electron scripts/smoke/smoke-llm-stack.js --model <gguf> [--mt <gguf>] [--gpu]` | 经翻译栈：过滤器、模板、隐私门、仅翻译包 |
| `npm run smoke:ocr [-- --gpu]` | OCR 宿主：CPU（与 WebGPU）识别、杀进程重生、深度健康检查 |
| `npm run smoke:listen` | 听译 + 朗读整链（先 `npm run audio:release`）；`models/asr-gguf` 里有语音包（或 `--asr-dir`）时连高精度档一起跑，`--gpu` 上显卡 |
| `npm run smoke:offline` | 离线模式：所有下载入口与更新检查必须 `OFFLINE_BLOCKED` |
| `npm run bench:guard` | 藏字与写给 AI 的命令：抓到多少、误伤多少；加 `--model <gguf>` 测总结和翻译，加 `--dir <文件夹>` 扫自己的文件找误伤 |
| `npm run bench:listen -- --lang zh\|en [--tier high [--gpu]]` | 听译准确率基准（FLEURS） |

`npm run smoke:xxx -- --flag` 会吞掉参数的情况下，直接 `npx electron scripts/smoke/<file>.js --flag` 跑。沙盒建在系统临时目录，模型以硬链接放进去；临时目录和模型不在同一个盘时会整份复制（1.7B 语音包约 2.5 GB），这时把 `TEMP` 指到同盘、仓库之外的目录再跑。

---

## UI 与样式规范

样式令牌的完整说明在 [THEME_CUSTOMIZATION.md](THEME_CUSTOMIZATION.md)，开发时只需记住这几条硬规则：

- **颜色一律主题令牌**：`var(--accent-primary)`、`var(--bg-*)`、`var(--text-*)`；透明变体用 `color-mix(in srgb, var(--accent-primary) 12%, transparent)`。**禁止写死 rgba/hex 蓝色**——项目有 light/dark/fresh 三主题，写死=另外两个主题破相。（provider 品牌色 `metadata.color` 是唯一数据例外。）
- **强调色底上的文字**用 `--text-on-accent`（深色主题是琥珀金底，白字不可读）。
- **悬浮窗/划词窗不加载 App.css 令牌表**：这两个独立窗口只能用各自的局部变量（`--floating-*` / `--sel-*`），引用 `--accent-*` 会静默失效。
- **图标一律 [lucide-react](https://lucide.dev/)**，不用 emoji。
- **弹窗用 `shared/ConfirmDialog`**（`useConfirm()` Promise 式），禁止 `window.confirm`。
- **常驻面板（display:none 挂载）的 window 级快捷键**必须走 `core/use-visible-hotkey`，否则隐藏页签也会响应按键。
- 类名用组件前缀（`.ps-card`、`.setting-group`），不用内联样式堆布局。

---

## 调试技巧

```javascript
// 渲染端 DevTools（F12）里：

// 看设置（密钥字段已剥离，密文在主进程 __encrypted_* 键，不落明文）
await window.electron.store.get('settings')

// 手动触发栈重载（设置保存后会自动 reload 并广播 stack:changed）
await window.electron.stack.reload()

// 栈缓存统计 / 清空
await window.electron.stack.cacheStats()
await window.electron.stack.clearCache('all')
```

- **主进程/栈日志**：设置 → 关于 → 打开日志目录（装机版在安装目录 `data\logs\app-*.log`，开发态在 `%APPDATA%\t-translate\logs\`），翻译栈与 OCR 管线日志都在这。
- **划词链路探针**：`npm run start:debug`（`TT_SELECTION_DEBUG=1`）输出选区检测各层判定。
- **听译 + 朗读整链冒烟**：`npm run smoke:listen`（先 `npm run audio:release` 备好本地包）。临时沙箱里把 GitHub 换成 `file://` 跑完下载→校验→安装→发现→识别→卸载，再装两个语音包跑 TTS-only 进程合成、换包、取消、卸载驱逐，并打印首字/定稿/首块延迟。换模型、动分发链、发版前各跑一次。
- **语音包打包**：语音包源目录不在 `asr-models` 里，用 `node scripts/build/build-audio-release.js --src <解压目录> --only tts-kokoro-zh-en,tts-melo-zh-en`；`--only` 之外的包沿用 `release-audio-models/manifest.json` 里已有的条目，不会把识别模型从清单里挤掉。GPT-SoVITS 的两个底座包和音色包先用 `node scripts/build/build-gsv-packs.js` 从 GPT-SoVITS 整合包做出来（参数见脚本开头），再 `--src <它的 --out> --only gsv-base,gsv-g2pw,gsv-gove`。真机试装未发布的包：`$env:TT_AUDIO_MANIFEST_URL='file:///F:/T-Translate/release-audio-models/local-manifest.json'; npm start`（`local-manifest.json` 是 baseUrl 指向本地目录的副本）。
- **离线模式冒烟**：`npm run smoke:offline`。真实 store 置离线，`net.fetch` / 全局 `fetch` / `http(s).request` 全部换成一碰就报错的绊线，逐个调 OCR / 听译 / 语音三个包管理器与它们的 IPC 处理器、再调检查更新与下载更新，断言每条都以 `OFFLINE_BLOCKED` 拒绝且绊线一次都没碰到。改闸门、加下载入口、发版前各跑一次。

- **听译捕获层**：`electron/listen/win-audio-capture.js` 用 koffi 直调 WASAPI，跑在音频 worker 里。改它之后 `npm run smoke:listen` 会真开一次音频客户端断言流是否稳定送达（smoke 自己从隐藏窗口放一个近乎无声的振荡器：WASAPI 环回只在端点上有渲染流时才送包，机器完全静默时一包都没有，2026-09-02 实测）；要验真实声音得让机器出声，参考 gstack `v041-process-loopback-spike` 里的做法。三个 koffi 坑记在文件头：`koffi.address()` 不认 Buffer（结构体内存一律 `koffi.alloc`）、`void*` 参数不吃 Buffer、`koffi.proto` 的类型名是全局注册表（放模块作用域，否则第二次调用报 Duplicate type name）。
- **听译会话日志**：日志目录下的 `audio-probe-*.jsonl`，滚动 3 份（够解释最近一次故障即可），默认只有时长/耗时/VAD 指标。**识别出的文字默认不写**——要看文字加 `TT_LISTEN_LOG_TEXT=1` 再启动。
- **网络请求**：主进程栈的请求不经过渲染端 DevTools Network 面板，看日志或在 provider 里临时加 log。

## 提交前检查

```bash
npx eslint . --quiet     # 0 error（全仓已归零，不许回退）
npm test                 # vitest
npm run stack:build      # 栈可打包
npx vite build           # 渲染端可构建
npm run check:all        # 语言表 + i18n + 硬编码中文 + 文档里的路径与链接
```

**代码注释**只写英文、只说「这段做什么、接到哪」；原因、历史、测量值写进 `docs/design/<feature>.md`（T-Engine 的写进 T-ENGINE.md），不进源码。

**发版前**过一遍 `docs/MANUAL.zh.md` / `MANUAL.en.md`：这一版改过的界面、设置项、快捷键、模型链接都要同步进说明书，它随安装包分发。

---

## 相关文件

| 文件 | 说明 |
|------|------|
| `src/stack/providers/metadata.js` | 翻译源元数据单源（configSchema 驱动表单+加密） |
| `src/stack/registry.js` | 翻译源注册表 + 默认优先级 |
| `src/stack/ocr/manager.js` | OCR 引擎注册表 + 降级链 |
| `src/stack/runtime.js` | rtFetch（网络唯一出口） |
| `src/config/provider-icons.js` | 渲染端图标 + 显示顺序 |
| `src/translation/stack-client.js` | 渲染端栈客户端 |
| `electron/ipc/translation-stack.js` | 栈 IPC facade（隐私注入/abort/流帧） |
| `electron/platform/open-with.js` + `installer/installer.nsh` | 右键菜单：扩展名白名单与注册表宏，**改扩展名两处必须同步**（nsh 为 UTF-8 BOM，别用会丢 BOM 的编辑器保存） |
| `docs/ARCHITECTURE.md` | 架构文档 |
| `docs/MAINTENANCE.md` | 年度维护清单（要查哪些层、年度模型评估、在线源弃用页） |

---

## 常见问题

**Q: 新增的翻译源不显示？**
A: 四处检查：stack/registry.js 注册、metadata.js 表项、provider-icons.js 的 ICONS+ORDER、`npm run stack:build` 是否重新打包（dev 启动会自动打包）。

**Q: 配置保存后不生效？**
A: 设置页保存会自动触发栈 reload 并广播给各窗口，无需手动处理；自己写的调试路径可以调 `window.electron.stack.reload()`。

**Q: API Key 在设置里显示为密文/空？**
A: 正常。密钥经 Windows DPAPI 加密存主进程，设置页加载时经审计通道解密回填，明文永不落盘。

**Q: 翻译源在离线模式下不可用？**
A: 设计如此：`requiresNetwork: true` 的源在 OFFLINE 模式被主进程强制排除，渲染端无法绕过。
