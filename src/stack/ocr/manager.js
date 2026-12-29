// OCR engine registry + manager with auto-fallback chain: priority is a
// per-request option, the vision lock is global (one instance for every
// window), configs load through the injected loader. Design notes:
// docs/design/stack.md §5.

import { RapidOCREngine, WindowsOCREngine } from './local-bridge.js';
import { isLoopbackUrl } from '../loopback.js';
import LLMVisionEngine, { VISION_UNREACHABLE } from './llm-vision.js';
import TengineVisionEngine from './tengine-vision.js';
import { decideEscalation, describeCapture, imageSize } from './vision-routing.js';
import OCRSpaceEngine from './ocrspace.js';
import GoogleVisionEngine from './google-vision.js';
import AzureOCREngine from './azure-ocr.js';
import BaiduOCREngine from './baidu-ocr.js';
import { isUsableResult } from './result-quality.js';
import { getLocalOcr } from '../runtime.js';
import { _t } from '../i18n.js';
import createLogger from '../logger.js';

const logger = createLogger('OCRManager');

const engines = {
  'rapid-ocr': RapidOCREngine,
  'windows-ocr': WindowsOCREngine,
  'tengine-vision': TengineVisionEngine,
  'llm-vision': LLMVisionEngine,
  'ocrspace': OCRSpaceEngine,
  'google-vision': GoogleVisionEngine,
  'azure-ocr': AzureOCREngine,
  'baidu-ocr': BaiduOCREngine,
};

// Local engines first, then online APIs; the built-in vision model sits
// behind the two classic local engines.
export const DEFAULT_OCR_PRIORITY = [
  'rapid-ocr',
  'windows-ocr',
  'tengine-vision',
  'llm-vision',
  'ocrspace',
  'google-vision',
  'azure-ocr',
  'baidu-ocr',
];

function createOCREngine(id, config = {}) {
  const EngineClass = engines[id];
  if (!EngineClass) {
    return null;
  }
  return new EngineClass(config);
}

// Mirrors LLMVisionEngine's own default.
const DEFAULT_VISION_ENDPOINT = 'http://localhost:1234/v1';

// LLM Vision auto-degrade: "vision unsupported" retries on rapid-ocr (the
// result carries fallbackFrom); after 2 consecutive failures llm-vision is
// locked until the user re-enables it from settings.
export class OCREngineManager {
  /**
   * @param {object} deps
   * @param {() => Promise<object>} [deps.loadConfigs] Returns the flat
   *   settings.ocr bucket with vault secrets already merged (main process
   *   owns decryption).
   */
  constructor(deps = {}) {
    this._deps = deps;
    this.instances = {};
    this.configs = {};

    this._visionFailCount = 0;
    this._visionFailThreshold = 2;
    this._visionLocked = false;
    // Walked in order when llm-vision degrades or local models are missing.
    this._localFallbackChain = ['rapid-ocr', 'windows-ocr', 'tengine-vision'];
  }

  async init() {
    let settings = {};
    try {
      settings = (await this._deps.loadConfigs?.()) || {};
    } catch (e) {
      logger.warn('OCR config load failed:', e.message);
    }
    this.configs = this._buildConfigs(settings);
    this.instances = {};
  }

  resetVisionFallback() {
    this._visionFailCount = 0;
    this._visionLocked = false;
    logger.info('LLM Vision fallback state reset');
  }

  isVisionLocked() {
    return this._visionLocked;
  }

  _buildConfigs(settings) {
    return {
      'rapid-ocr': {},
      'windows-ocr': {},
      'tengine-vision': {},
      // Same OpenAI-compatible endpoint the local-LLM provider uses; model is
      // independent of endpoint.
      'llm-vision': (settings.llmEndpoint || settings.llmModel)
        ? {
            ...(settings.llmEndpoint ? { endpoint: settings.llmEndpoint } : {}),
            ...(settings.llmModel ? { model: settings.llmModel } : {}),
          }
        : {},
      'ocrspace': {
        apiKey: settings.ocrspaceKey || '',
        language: settings.recognitionLanguage || 'chs',
      },
      'google-vision': {
        apiKey: settings.googleVisionKey || '',
      },
      'azure-ocr': {
        apiKey: settings.azureKey || '',
        endpoint: settings.azureEndpoint || '',
      },
      'baidu-ocr': {
        apiKey: settings.baiduApiKey || '',
        secretKey: settings.baiduSecretKey || '',
      },
    };
  }

  getOrCreate(id) {
    if (this.instances[id]) {
      return this.instances[id];
    }

    const instance = createOCREngine(id, this.configs[id] || {});
    if (instance) {
      this.instances[id] = instance;
    }
    return instance;
  }

  _visionEndpoint() {
    return this.configs['llm-vision']?.endpoint || DEFAULT_VISION_ENDPOINT;
  }

  // Whether the privacy mode behind this request lets engine `id` have the
  // image. `allowedEngines` (null / undefined = unrestricted) and
  // `requireLocalVision` are injected by the IPC facade.
  _isAllowed(id, { allowedEngines, requireLocalVision = false } = {}) {
    if (allowedEngines && !allowedEngines.includes(id)) return false;
    // Offline mode allows llm-vision only while it points at this machine.
    return !(id === 'llm-vision' && requireLocalVision && !isLoopbackUrl(this._visionEndpoint()));
  }

  async recognize(input, options = {}) {
    const { priority } = options;
    let { engine: preferredEngine } = options;

    // A disallowed preferred engine falls through to the chain.
    if (preferredEngine && !this._isAllowed(preferredEngine, options)) {
      logger.debug(`Preferred engine ${preferredEngine} not allowed in current privacy mode`);
      preferredEngine = null;
    }

    if (preferredEngine === 'llm-vision' && this._visionLocked) {
      logger.info('LLM Vision locked due to repeated failures, using local OCR');
      return this._recognizeWithLocalChain(input, options);
    }

    if (preferredEngine === 'tengine-vision') {
      return this._recognizeSmart(input, options);
    }

    if (preferredEngine) {
      const started = Date.now();
      const result = await this._recognizeWithEngine(preferredEngine, input, options);
      if (options.caller === 'pin' && preferredEngine === 'rapid-ocr') {
        this._notePinCapture(result, input, Date.now() - started);
      }

      if (!result.success && preferredEngine === 'llm-vision') {
        if (result.errorCode === 'LMSTUDIO_NONE_LOADED') return result;
        if (result.errorCode === VISION_UNREACHABLE) {
          return this._handleVisionUnreachable(input, options, result);
        }
        if (this._isVisionUnsupportedError(result.error)) {
          return this._handleVisionFallback(input, options, result.error);
        }
      }

      // Local models missing / corrupt -> degrade to Windows OCR; the result
      // carries fallbackFrom.
      if (!result.success && preferredEngine === 'rapid-ocr' &&
          result.errorCode === 'BASE_MODELS_MISSING') {
        const fallback = await this._recognizeWithEngine('windows-ocr', input, options);
        if (fallback.success) {
          fallback.fallbackFrom = 'rapid-ocr';
          fallback.fallbackReason = result.error;
          return fallback;
        }
        return result;
      }

      // Success resets the fail counter.
      if (result.success && preferredEngine === 'llm-vision') {
        if (this._visionFailCount > 0) {
          this._visionFailCount = 0;
          logger.debug('LLM Vision succeeded, reset fail count');
        }
      }

      return result;
    }

    // No engine specified — walk the priority list, skipping locked vision
    const order = priority || DEFAULT_OCR_PRIORITY;
    // Best result that reported success but read as unusable (result-quality.js).
    let weakest = null;
    for (const id of order) {
      if (id === 'llm-vision' && this._visionLocked) continue;
      if (!this._isAllowed(id, options)) continue;

      const instance = this.getOrCreate(id);
      if (!instance) continue;

      try {
        const available = await instance.isAvailable();
        if (!available) continue;

        const result = await instance.recognize(input, options);
        if (result.success) {
          if (isUsableResult(result, id)) return result;
          // Unusable read: keep walking (result-quality.js).
          logger.debug(`Engine ${id} returned nothing usable, trying the next one`);
          if (!weakest || (result.confidence || 0) > (weakest.confidence || 0)) weakest = result;
          continue;
        }

        // Walk-the-priority path still counts toward the vision lock threshold
        if (id === 'llm-vision' && result.errorCode !== 'LMSTUDIO_NONE_LOADED' && this._isVisionUnsupportedError(result.error)) {
          this._incrementVisionFail(result.error);
        }
      } catch (error) {
        logger.warn(`Engine ${id} failed:`, error.message);
      }
    }

    if (weakest) return { ...weakest, lowQuality: true };
    return { success: false, error: _t('ocr.allEnginesFailed', 'All OCR engines failed') };
  }

  // Every named-engine call and fallback goes through here, so the privacy
  // check holds for all of them.
  async _recognizeWithEngine(engineId, input, options) {
    if (!this._isAllowed(engineId, options)) {
      return { success: false, error: `Engine ${engineId} not allowed in current privacy mode` };
    }
    const instance = this.getOrCreate(engineId);
    if (!instance) {
      return { success: false, error: `Engine ${engineId} not available` };
    }
    try {
      return await instance.recognize(input, options);
    } catch (error) {
      return { success: false, error: error.message };
    }
  }

  // Path B for AI actions: the capture goes straight to the vision model with
  // the action's own prompt; shares the engine, config, image-dropped
  // detection and vision lock with recognize().
  async visionChat(messages, imageData, options = {}) {
    const capability = this.getVisionCapability(options);
    if (!capability.available) {
      return { success: false, error: capability.reason, visionUnsupported: true };
    }

    const instance = this.getOrCreate('llm-vision');
    if (!instance) {
      return { success: false, error: _t('ocr.allEnginesFailed', '所有 OCR 引擎均失败'), visionUnsupported: true };
    }

    const result = await instance.chat(messages, imageData, options);
    if (result.success) {
      this._visionFailCount = 0;
      return result;
    }
    if (result.errorCode === 'LMSTUDIO_NONE_LOADED') return result;
    if (result.visionUnsupported || this._isVisionUnsupportedError(result.error)) {
      this._incrementVisionFail(result.error);
      result.visionUnsupported = true;
    }
    return result;
  }

  // Whether path B may run at all. Does not probe the network; the caller
  // degrades on failure.
  getVisionCapability(options = {}) {
    const { allowedEngines } = options;

    if (allowedEngines && !allowedEngines.includes('llm-vision')) {
      return { available: false, reason: _t('ocr.visionBlockedByPrivacy', '当前隐私模式已禁用视觉模型') };
    }
    if (this._visionLocked) {
      return { available: false, reason: _t('ocr.visionLocked', 'LLM 视觉识别已因多次失败被禁用') };
    }

    const endpoint = this._visionEndpoint();
    const local = isLoopbackUrl(endpoint);
    // Offline: a remote vision endpoint is refused.
    if (!this._isAllowed('llm-vision', options)) {
      return { available: false, reason: _t('ocr.visionNotLocal', '离线模式只允许本机视觉模型') };
    }

    return { available: true, local, endpoint, model: this.configs['llm-vision']?.model || '' };
  }

  // String-match against known "model doesn't speak images" failure modes;
  // "nothing loaded" degrades too.
  _isVisionUnsupportedError(errorMsg) {
    if (!errorMsg) return false;
    const lower = errorMsg.toLowerCase();
    return lower.includes('does not support vision') ||
           lower.includes('does not support') ||
           lower.includes('不支持图片') ||
           lower.includes('不支持视觉') ||
           lower.includes('multimodal') ||
           lower.includes('image_url') ||
           lower.includes('content type') ||
           lower.includes('no models loaded') ||
           lower.includes('no model loaded') ||
           lower.includes('timeout') ||
           lower.includes('超时');
  }

  async _handleVisionFallback(input, options, originalError) {
    this._incrementVisionFail(originalError);

    logger.info(`LLM Vision failed (${this._visionFailCount}/${this._visionFailThreshold}), falling back to local chain`);

    const fallbackResult = await this._recognizeWithLocalChain(input, options);

    // For the "we switched engines" notice; the lock flag rides along.
    if (fallbackResult.success) {
      fallbackResult.fallbackFrom = 'llm-vision';
      fallbackResult.fallbackReason = originalError;
      fallbackResult.visionLocked = this._visionLocked;
    }

    return fallbackResult;
  }

  // Nobody answered at the vision endpoint. Never counts toward the lock: the
  // server may be started any time.
  async _handleVisionUnreachable(input, options, failure) {
    logger.info('LLM Vision endpoint unreachable, using local OCR');
    const local = await this._recognizeWithLocalChain(input, options);
    if (!local.success) return failure;
    return { ...local, fallbackFrom: 'llm-vision', fallbackReason: failure.error, visionUnreachable: true };
  }

  // The built-in vision model as the selected engine means smart routing
  // (vision-routing.js): PP-OCR reads every capture first. `routed` on the
  // result says which way it went, in enums only.
  async _recognizeSmart(input, options) {
    const vision = this.getOrCreate('tengine-vision');
    const visionOk = !!vision && (await vision.isAvailable());
    const ppStart = Date.now();
    const pp = await this._recognizeWithEngine('rapid-ocr', input, options);
    const ppMs = Date.now() - ppStart;
    const ppUsable = pp.success && isUsableResult(pp, 'rapid-ocr');

    if (!visionOk) {
      // Selected but not usable right now: the classic engines serve the
      // capture and the result says so.
      const r = ppUsable ? pp : await this._recognizeWithLocalChain(input, options, ['windows-ocr']);
      if (r.success) {
        r.fallbackFrom = 'tengine-vision';
        r.fallbackReason = 'unavailable';
      }
      return r;
    }

    const size = imageSize(input);
    const layoutStart = Date.now();
    const layout = ppUsable ? await this._captureLayout(input) : null;
    const layoutMs = Date.now() - layoutStart;
    const decision = decideEscalation(pp, size, layout);
    // One line per capture for tuning ROUTING (docs/design/stack.md §5): where it
    // went, why, and the numbers behind the call.
    const note = (to, extra = '') => {
      const c = describeCapture(pp, size);
      const labels = layout ? [...new Set(layout.map((b) => b.label))].sort().join('+') || 'none' : 'off';
      logger.info(
        `vision routing: to=${to} reason=${decision ? decision.reason : 'simple'}` +
        ` mp=${c.megapixels} lines=${c.lines} conf=${c.meanConfidence} low=${c.lowLineShare}` +
        ` rows=${c.wideRows} cols=${c.columns} spread=${c.sizeSpread} layout=${labels}` +
        ` pp=${ppMs}ms${layout ? ` lay=${layoutMs}ms` : ''}${extra}`
      );
    };

    if (!decision) {
      note('rapid-ocr');
      return { ...pp, routed: { engine: 'tengine-vision', to: 'rapid-ocr', reason: 'simple' } };
    }
    const visionStart = Date.now();
    const v = await this._recognizeWithEngine('tengine-vision', input, options);
    const visionMs = Date.now() - visionStart;
    if (v.success && isUsableResult(v, 'tengine-vision')) {
      note('tengine-vision', ` vision=${visionMs}ms`);
      return { ...v, routed: { engine: 'tengine-vision', to: 'tengine-vision', reason: decision.reason } };
    }
    note('rapid-ocr', ` vision=${visionMs}ms visionFailed`);
    logger.warn(`vision model could not serve the capture (${v.errorCode || v.error || 'unusable'}), PP-OCR's read stands`);
    if (ppUsable) return { ...pp, routed: { engine: 'tengine-vision', to: 'rapid-ocr', reason: decision.reason, visionFailed: true } };
    const last = await this._recognizeWithLocalChain(input, options, ['windows-ocr']);
    return last.success ? last : (pp.success ? pp : v);
  }

  // The layout model's blocks for a capture (main process, GPU only); null
  // when it is not installed, the GPU is off or it fails.
  async _captureLayout(input) {
    const layout = getLocalOcr()?.layout;
    if (!layout) return null;
    try {
      return (await layout(input)) || null;
    } catch (e) {
      logger.warn('layout analysis failed:', e.message);
      return null;
    }
  }

  // One line per pinned capture, read by local OCR first (PinWindow/pipeline.js),
  // for tuning ROUTING (docs/design/stack.md §5): how local OCR fared and where
  // smart routing would have sent the capture.
  _notePinCapture(pp, input, ppMs) {
    const size = imageSize(input);
    const local = !pp.success ? 'failed' : isUsableResult(pp, 'rapid-ocr') ? 'usable' : 'unusable';
    const decision = decideEscalation(pp, size);
    const c = describeCapture(pp, size);
    logger.info(
      `pin capture: local=${local} would=${decision ? decision.reason : 'simple'}` +
      ` mp=${c.megapixels} lines=${c.lines} conf=${c.meanConfidence} low=${c.lowLineShare}` +
      ` rows=${c.wideRows} cols=${c.columns} spread=${c.sizeSpread} pp=${ppMs}ms`
    );
  }

  // Walk the local chain; first usable result wins. Last failure is
  // returned so the caller still sees a meaningful error.
  async _recognizeWithLocalChain(input, options, chain = this._localFallbackChain) {
    let lastResult = null;
    let weakest = null;
    for (const engineId of chain) {
      if (!this._isAllowed(engineId, options)) continue;
      const instance = this.getOrCreate(engineId);
      if (!instance || !(await instance.isAvailable())) continue;

      lastResult = await this._recognizeWithEngine(engineId, input, options);
      if (!lastResult.success) continue;
      if (isUsableResult(lastResult, engineId)) return lastResult;
      if (!weakest || (lastResult.confidence || 0) > (weakest.confidence || 0)) weakest = lastResult;
    }
    if (weakest) return { ...weakest, lowQuality: true };
    return lastResult || { success: false, error: _t('ocr.allEnginesFailed', 'All OCR engines failed') };
  }

  // The reason travels with the count into the lock log line.
  _incrementVisionFail(reason) {
    this._visionFailCount++;
    if (reason) this._visionLastError = String(reason);
    if (this._visionFailCount >= this._visionFailThreshold) {
      this._visionLocked = true;
      logger.warn(
        `LLM Vision locked after ${this._visionFailCount} failures. `
        + `User must re-enable in settings. Last error: ${this._visionLastError || 'unknown'}`
      );
    } else if (reason) {
      logger.warn(`LLM Vision failure ${this._visionFailCount}/${this._visionFailThreshold}: ${reason}`);
    }
  }
}

export default OCREngineManager;
