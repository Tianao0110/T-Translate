// Main-window translation service: wires UI store state to the main-process
// translation stack (via stack-client), drives status transitions, and
// writes history. History gating reads the effectivePrivacyMode the facade
// attaches to each result.
// Call graph: TranslationPanel -> translation-store -> this -> stack IPC -> providers

import { v4 as uuidv4 } from 'uuid';
import translationService from './stack-client.js';
import useTranslationStore from '../stores/translation-store.js';

import { PRIVACY_MODES, TRANSLATION_STATUS } from '../config/constants.js';
import createLogger from '../core/logger.js';
import i18n from '../i18n.js';
const logger = createLogger('MainTranslation');

const _t = (key, fallback) => {
  try { const r = i18n.t(key); return r === key ? fallback : r; } catch { return fallback; }
};

class MainTranslationService {
  // The translation in progress: { id, streaming, stopped, abort }.
  _run = null;

  // Ends the translation in progress. Text already streamed in stays on
  // screen; nothing goes to history.
  stop() {
    const run = this._run;
    if (!run) return;
    this._run = null;
    run.stopped = true;
    run.abort();
    useTranslationStore.setState((draft) => {
      if (draft.currentTranslation.id !== run.id) return;
      // Null id makes a late answer fail its identity check.
      draft.currentTranslation.id = null;
      draft.currentTranslation.status = TRANSLATION_STATUS.IDLE;
      if (run.streaming) {
        draft.currentTranslation.versions = [];
        draft.currentTranslation.currentVersionId = null;
      }
    });
  }

  // Picks stream vs one-shot based on user preference in the store
  async execute(options = {}) {
    const state = useTranslationStore.getState();
    const { useStreamOutput } = state;

    if (useStreamOutput) {
      return this.streamTranslate(options);
    } else {
      return this.translate(options);
    }
  }

  async streamTranslate(options = {}) {
    const state = useTranslationStore.getState();
    const { sourceText, sourceLanguage, targetLanguage } = state.currentTranslation;

    if (!sourceText.trim()) {
      return { success: false, error: _t('translation.enterText', '请输入要翻译的文本') };
    }

    const startTime = Date.now();
    const translationId = uuidv4();

    useTranslationStore.setState((draft) => {
      draft.currentTranslation.status = TRANSLATION_STATUS.TRANSLATING;
      draft.currentTranslation.error = null;
      draft.currentTranslation.translatedText = '';
      draft.currentTranslation.id = translationId;
      // Stale glossary notice (and its undo) must not linger over a new run
      draft.currentTranslation.glossaryApplied = null;
    });

    const controller = new AbortController();
    const run = { id: translationId, streaming: true, stopped: false, abort: () => controller.abort() };
    this._run = run;

    try {
      const glossaryTerms = useTranslationStore.getState().getGlossaryTerms?.(targetLanguage) || [];

      const result = await translationService.translateStream(
        sourceText,
        {
          sourceLang: sourceLanguage,
          targetLang: targetLanguage,
          template: options.template || state.currentTranslation.metadata.template,
          glossaryTerms,
        },
        // Per-chunk UI update for typewriter effect
        (fullText) => {
          useTranslationStore.setState((draft) => {
            // Drop chunks from a superseded run (cleared or re-translated)
            if (draft.currentTranslation.id !== translationId) return;
            draft.currentTranslation.translatedText = fullText;
          });
        },
        { signal: controller.signal }
      );
      if (run.stopped) return { success: false, cancelled: true };

      const duration = Date.now() - startTime;

      if (result.success) {
        useTranslationStore.setState((draft) => {
          // Superseded run must not touch UI state or write history
          if (draft.currentTranslation.id !== translationId) return;
          draft.currentTranslation.status = TRANSLATION_STATUS.SUCCESS;
          draft.currentTranslation.translatedText = result.text;
          draft.currentTranslation.metadata = {
            timestamp: Date.now(),
            duration,
            model: result.provider,
            template: options.template || draft.currentTranslation.metadata.template,
            fromCache: result.fromCache,
          };

          if (result.glossaryReplacements?.length > 0) {
            draft.currentTranslation.glossaryApplied = {
              replacements: result.glossaryReplacements,
              originalText: result.originalText,
            };
          } else {
            draft.currentTranslation.glossaryApplied = null;
          }

          // Seed version list with the original translation as v1
          const originalVersion = {
            id: 'v1',
            type: 'original',
            text: result.text,
            createdAt: Date.now(),
          };
          draft.currentTranslation.versions = [originalVersion];
          draft.currentTranslation.currentVersionId = 'v1';

          if (result.effectivePrivacyMode !== PRIVACY_MODES.SECURE && result.text) {
            this._addToHistory(draft, {
              id: translationId,
              sourceText,
              translatedText: result.text,
              sourceLanguage,
              targetLanguage,
              timestamp: Date.now(),
              duration,
              model: result.provider,
              source: 'main',
            });
          }
        });

        return { success: true, translated: result.text };
      } else {
        throw new Error(result.error || _t('svc.translateFailed', '翻译失败'));
      }
    } catch (error) {
      logger.error('Stream translation error:', error);
      useTranslationStore.setState((draft) => {
        if (draft.currentTranslation.id !== translationId) return;
        draft.currentTranslation.status = TRANSLATION_STATUS.ERROR;
        draft.currentTranslation.error = error.message;
      });
      return { success: false, error: error.message };
    } finally {
      if (this._run === run) this._run = null;
    }
  }

  async translate(options = {}) {
    const state = useTranslationStore.getState();
    const { sourceText, sourceLanguage, targetLanguage } = state.currentTranslation;

    if (!sourceText.trim()) {
      return { success: false, error: _t('translation.enterText', '请输入要翻译的文本') };
    }

    const startTime = Date.now();
    const translationId = uuidv4();

    useTranslationStore.setState((draft) => {
      draft.currentTranslation.status = TRANSLATION_STATUS.TRANSLATING;
      draft.currentTranslation.error = null;
      draft.currentTranslation.id = translationId;
      draft.currentTranslation.glossaryApplied = null;
    });

    const run = {
      id: translationId,
      streaming: false,
      stopped: false,
      abort: () => translationService.abortRequest(translationId),
    };
    this._run = run;

    try {
      const glossaryTerms = useTranslationStore.getState().getGlossaryTerms?.(targetLanguage) || [];

      const result = await translationService.translate(sourceText, {
        sourceLang: sourceLanguage,
        targetLang: targetLanguage,
        template: options.template || state.currentTranslation.metadata.template,
        glossaryTerms,
      }, { requestId: translationId });
      if (run.stopped) return { success: false, cancelled: true };

      const duration = Date.now() - startTime;

      if (result.success) {
        useTranslationStore.setState((draft) => {
          if (draft.currentTranslation.id !== translationId) return;
          draft.currentTranslation.translatedText = result.text;
          draft.currentTranslation.status = TRANSLATION_STATUS.SUCCESS;
          draft.currentTranslation.metadata = {
            timestamp: Date.now(),
            duration,
            model: result.provider,
            template: options.template || draft.currentTranslation.metadata.template,
            fromCache: result.fromCache,
          };

          if (result.glossaryReplacements?.length > 0) {
            draft.currentTranslation.glossaryApplied = {
              replacements: result.glossaryReplacements,
              originalText: result.originalText,
            };
          } else {
            draft.currentTranslation.glossaryApplied = null;
          }

          const originalVersion = {
            id: 'v1',
            type: 'original',
            text: result.text,
            createdAt: Date.now(),
          };
          draft.currentTranslation.versions = [originalVersion];
          draft.currentTranslation.currentVersionId = 'v1';

          if (result.effectivePrivacyMode !== PRIVACY_MODES.SECURE) {
            this._addToHistory(draft, {
              id: translationId,
              sourceText,
              translatedText: result.text,
              sourceLanguage,
              targetLanguage,
              timestamp: Date.now(),
              duration,
              model: result.provider,
              source: 'main',
            });
          }
        });

        return { success: true, translated: result.text };
      } else {
        throw new Error(result.error || _t('svc.translateFailed', '翻译失败'));
      }
    } catch (error) {
      logger.error('Translation error:', error);
      useTranslationStore.setState((draft) => {
        if (draft.currentTranslation.id !== translationId) return;
        draft.currentTranslation.status = TRANSLATION_STATUS.ERROR;
        draft.currentTranslation.error = error.message;
      });
      return { success: false, error: error.message };
    } finally {
      if (this._run === run) this._run = null;
    }
  }

  async batchTranslate(texts, options = {}) {
    const state = useTranslationStore.getState();

    const queue = texts.map((text) => ({
      id: uuidv4(),
      text,
      status: 'pending',
      result: null,
    }));

    useTranslationStore.setState((draft) => {
      draft.queue = queue;
      draft.isProcessingQueue = true;
    });

    const results = [];

    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];

      useTranslationStore.setState((draft) => {
        const queueItem = draft.queue.find((q) => q.id === item.id);
        if (queueItem) queueItem.status = 'processing';
      });

      try {
        const result = await translationService.translate(item.text, {
          sourceLang: state.currentTranslation.sourceLanguage,
          targetLang: state.currentTranslation.targetLanguage,
          template: options.template,
        });

        useTranslationStore.setState((draft) => {
          const queueItem = draft.queue.find((q) => q.id === item.id);
          if (queueItem) {
            queueItem.status = 'completed';
            queueItem.result = result.text;
          }
        });

        results.push({ success: true, text: result.text });
      } catch (error) {
        useTranslationStore.setState((draft) => {
          const queueItem = draft.queue.find((q) => q.id === item.id);
          if (queueItem) {
            queueItem.status = TRANSLATION_STATUS.ERROR;
            queueItem.error = error.message;
          }
        });

        results.push({ success: false, error: error.message });
      }

      if (options.onProgress) {
        options.onProgress(i + 1, texts.length);
      }
    }

    useTranslationStore.setState((draft) => {
      draft.isProcessingQueue = false;
    });

    return results;
  }

  // OCR runs in the main-process stack; this side forwards the image and
  // the preferred engine.
  async recognizeImage(image, options = {}) {
    const state = useTranslationStore.getState();

    useTranslationStore.setState((draft) => {
      draft.ocrStatus.isProcessing = true;
      draft.ocrStatus.error = null;
    });

    try {
      const result = await translationService.ocr.recognize(image, {
        engine: state.ocrStatus.engine,
        ...options,
      });

      if (result.success) {
        useTranslationStore.setState((draft) => {
          draft.ocrStatus.isProcessing = false;
          draft.ocrStatus.lastResult = result;
          if (options.autoSetSource !== false) {
            draft.currentTranslation.sourceText = result.text;
          }
          // Surface the vision-engine fallback: hard-lock vs soft.
          if (result.fallbackFrom === 'llm-vision') {
            draft.ocrStatus.fallbackNotice = result.visionLocked
              ? _t('ocr.visionLocked', 'LLM Vision has been disabled due to repeated failures. Switched to local OCR. Re-enable in Settings > OCR.')
              : _t('ocr.visionFallback', 'Current model does not support vision. Using local OCR instead.');
          } else if (result.fallbackFrom === 'tengine-vision') {
            draft.ocrStatus.fallbackNotice = _t('ocr.tengineVision.fallbackNotice', 'The built-in vision model passed on this capture; Local OCR handled it');
          }
        });

        return {
          success: true,
          text: result.text,
          engine: result.engine,
          fallbackFrom: result.fallbackFrom,
          visionLocked: result.visionLocked,
        };
      } else {
        throw new Error(result.error);
      }
    } catch (error) {
      useTranslationStore.setState((draft) => {
        draft.ocrStatus.isProcessing = false;
        draft.ocrStatus.error = error.message;
      });

      return { success: false, error: error.message };
    }
  }

  _addToHistory(draft, item) {
    // De-dupe on (source, translated) so retries don't double-log
    const exists = draft.history.some(
      (h) => h.sourceText === item.sourceText && h.translatedText === item.translatedText
    );

    if (!exists) {
      draft.history.unshift(item);

      if (draft.history.length > draft.historyLimit) {
        draft.history = draft.history.slice(0, draft.historyLimit);
      }

      draft.statistics.totalTranslations++;
      draft.statistics.totalCharacters += item.sourceText?.length || 0;
    }
  }

  getCacheStats() {
    return translationService.getCacheStats();
  }

  clearCache(level = 'all') {
    translationService.clearCache(level);
  }
}

const mainTranslation = new MainTranslationService();

export default mainTranslation;
