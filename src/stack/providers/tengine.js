// The built-in model as a translation provider: turns the stack's messages
// into one system + one user text for the `localLlm` hook (runtime.js).
// Which file runs, on which backend, is the main process's decision.

import { BaseProvider, buildTranslationMessages, combineSignal } from './base.js';
import { _t } from '../i18n.js';
import { getLocalLlm } from '../runtime.js';
import { PROVIDER_METADATA } from './metadata.js';

const TRANSLATE_TIMEOUT_MS = 180000;
const CHAT_MAX_TOKENS = 1024;

// One user turn is what the runtime templates render; earlier turns of a
// conversation are folded into it as labelled lines.
export function splitMessages(messages = []) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const turns = messages.filter((m) => m.role !== 'system');
  if (turns.length <= 1) return { system, user: turns[0]?.content || '' };
  const user = turns.map((m) => `${m.role === 'assistant' ? 'Assistant' : 'User'}: ${m.content}`).join('\n\n');
  return { system, user };
}

// Token budget for a translation of `text`; the runtime clamps to the context.
export function translateBudget(text) {
  return Math.min(2048, Math.max(256, Math.ceil(String(text || '').length * 2) + 64));
}

// The languages, text, glossary and preceding lines as fields, for templates
// that take them that way (runtime renderPlamo; renderHunyuan reads the
// glossary and context); the others render from system + user.
export function translateFields(text, sourceLang, targetLang, options = {}) {
  return {
    from: sourceLang,
    to: targetLang,
    text,
    ...(options.glossary?.length ? { glossary: options.glossary } : {}),
    ...(options.context?.length ? { context: options.context.join('\n') } : {}),
  };
}

class TengineProvider extends BaseProvider {
  static metadata = PROVIDER_METADATA['tengine'];

  constructor(config = {}) {
    super({ timeout: TRANSLATE_TIMEOUT_MS, ...config });
  }

  get supportsStreaming() {
    return true;
  }

  get latencyLevel() {
    return 'medium';
  }

  get requiresNetwork() {
    return false;
  }

  async translate(text, sourceLang = 'auto', targetLang = 'zh', options = {}) {
    if (!text?.trim()) return { success: false, error: _t('providerError.emptyText', '文本为空') };
    const messages = buildTranslationMessages(text, targetLang, options);
    return this._run({ kind: 'translate', messages, translate: translateFields(text, sourceLang, targetLang, options), options, maxTokens: translateBudget(text) });
  }

  async translateStream(text, sourceLang, targetLang, onChunk, options = {}) {
    if (!text?.trim()) return { success: false, error: _t('providerError.emptyText', '文本为空') };
    const messages = buildTranslationMessages(text, targetLang, options);
    return this._run({ kind: 'translate', messages, translate: translateFields(text, sourceLang, targetLang, options), options, maxTokens: translateBudget(text), onToken: onChunk });
  }

  // A translation-only pack cannot chat; the service skips it for AI actions.
  canChat() {
    const sel = getLocalLlm()?.selected?.();
    return !sel || sel.role !== 'mt';
  }

  // Whether the selected pack's template reads the glossary (the service
  // keys its cache on the terms then).
  readsPromptGlossary() {
    return !!getLocalLlm()?.selected?.()?.promptFields?.includes('glossary');
  }

  // Whether it reads the preceding lines (the service skips the cache then).
  readsPromptContext() {
    return !!getLocalLlm()?.selected?.()?.promptFields?.includes('context');
  }

  // AI actions (summaries, explanations, rewrites).
  async chat(messages, options = {}) {
    if (!this.canChat()) return { success: false, error: _t('providerError.tengineNoChat', '当前内置模型只做翻译，AI 动作请改用通用模型') };
    const r = await this._run({ kind: options.kind || 'chat', messages, options, maxTokens: options.max_tokens || CHAT_MAX_TOKENS });
    if (!r.success) return r;
    return { success: true, content: r.text, model: r.model || null };
  }

  async testConnection() {
    const llm = getLocalLlm();
    if (!llm) return { success: false, message: _t('providerError.tengineNotReady', '内置模型引擎未就绪') };
    const sel = llm.selected();
    if (!sel || sel.status !== 'ready') return { success: false, message: _t('providerError.tengineNoModel', '未安装内置模型文件，请到设置里放入模型') };
    return { success: true, message: sel.name };
  }

  async getModels() {
    const llm = getLocalLlm();
    const s = llm ? llm.status() : null;
    return (s?.packs?.packs || []).filter((p) => p.status === 'ready').map((p) => p.id);
  }

  _describe(e) {
    switch (e?.code) {
      case 'LLM_MODEL_MISSING':
      case 'LLM_MODEL_NOT_ALLOWED':
        return _t('providerError.tengineNoModel', '未安装内置模型文件，请到设置里放入模型');
      case 'LLM_HOST_UNAVAILABLE':
      case 'LLM_HOST_CRASHED':
      case 'LLM_HOST_TIMEOUT':
        return _t('providerError.tengineHostDown', '内置模型引擎暂不可用');
      case 'LLM_UNHEALTHY':
        return _t('providerError.tengineUnhealthy', '内置模型连续停滞，本次会话已改用其他翻译源');
      case 'LLM_LANG_UNSUPPORTED':
        return _t('providerError.unsupportedTargetLang', '所选目标语言不受支持');
      default:
        return e?.message || _t('providerError.unknownError', '未知错误');
    }
  }

  // Failure envelope for the service; an unsupported target language is
  // passed on as skipFailureCount.
  _failure(e) {
    return { success: false, error: this._describe(e), ...(e?.code === 'LLM_LANG_UNSUPPORTED' ? { skipFailureCount: true } : {}) };
  }

  async _run({ kind, messages, translate = null, options = {}, maxTokens, onToken = null }) {
    const llm = getLocalLlm();
    if (!llm) return { success: false, error: _t('providerError.tengineNotReady', '内置模型引擎未就绪') };
    const { system, user } = splitMessages(messages);
    if (!user.trim()) return { success: false, error: _t('providerError.emptyText', '文本为空') };

    let handle;
    try {
      handle = await llm.generate({ kind, system, user, ...(translate ? { translate } : {}), maxTokens }, onToken);
    } catch (e) {
      this._lastError = e;
      return this._failure(e);
    }

    const signal = combineSignal(options.signal, this.config.timeout || TRANSLATE_TIMEOUT_MS);
    const onAbort = () => handle.cancel();
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      const r = await handle.promise;
      if (r.stop === 'cancel') return { success: false, error: _t('providerError.tengineCancelled', '已取消') };
      if (r.stop === 'stall') return { success: false, error: _t('providerError.streamStalled', '生成中断：超过超时时间无新内容') };
      if (r.stop === 'error') return { success: false, error: _t('providerError.tengineFailed', '内置模型生成失败') };
      const text = (r.text || '').trim();
      if (!text) return { success: false, error: _t('providerError.noResult', '无翻译结果') };
      return { success: true, text, model: r.model || null, stop: r.stop, tokPerSec: r.tokPerSec ?? null, ...(r.lanes > 1 ? { lanes: r.lanes } : {}) };
    } catch (e) {
      this._lastError = e;
      return this._failure(e);
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }
}

export default TengineProvider;
