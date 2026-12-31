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
import { _t } from '../i18n.js';
const logger = createLogger('MainTranslation');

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

  // Translates the source box, streamed or in one piece by the user's setting.
  async translate(options = {}) {
    const { currentTranslation, useStreamOutput: streaming } = useTranslationStore.getState();
    const { sourceText, sourceLanguage, targetLanguage } = currentTranslation;

    if (!sourceText.trim()) {
      return { success: false, error: _t('translation.enterText', '请输入要翻译的文本') };
    }

    const startTime = Date.now();
    const id = uuidv4();
    // Writes only while this run is still the one on screen (not cleared, stopped or re-translated).
    const update = (apply) => useTranslationStore.setState((draft) => {
      if (draft.currentTranslation.id === id) apply(draft.currentTranslation, draft);
    });

    useTranslationStore.setState((draft) => {
      const current = draft.currentTranslation;
      current.id = id;
      current.status = TRANSLATION_STATUS.TRANSLATING;
      current.error = null;
      // The last run's glossary notice (and its undo) goes with it.
      current.glossaryApplied = null;
      if (streaming) current.translatedText = '';
    });

    const controller = new AbortController();
    const run = {
      id,
      streaming,
      stopped: false,
      abort: () => (streaming ? controller.abort() : translationService.abortRequest(id)),
    };
    this._run = run;

    try {
      const request = {
        sourceLang: sourceLanguage,
        targetLang: targetLanguage,
        template: options.template || currentTranslation.metadata.template,
        glossaryTerms: useTranslationStore.getState().getGlossaryTerms?.(targetLanguage) || [],
      };
      const result = streaming
        ? await translationService.translateStream(
          sourceText,
          request,
          (textSoFar) => update((current) => { current.translatedText = textSoFar; }),
          { signal: controller.signal }
        )
        : await translationService.translate(sourceText, request, { requestId: id });
      if (run.stopped) return { success: false, cancelled: true };
      if (!result.success) throw new Error(result.error || _t('svc.translateFailed', '翻译失败'));

      const duration = Date.now() - startTime;
      update((current, draft) => {
        current.status = TRANSLATION_STATUS.SUCCESS;
        current.translatedText = result.text;
        current.metadata = {
          timestamp: Date.now(),
          duration,
          model: result.provider,
          template: options.template || current.metadata.template,
          fromCache: result.fromCache,
        };
        current.glossaryApplied = result.glossaryReplacements?.length > 0
          ? { replacements: result.glossaryReplacements, originalText: result.originalText }
          : null;
        // The version list starts with the plain translation.
        current.versions = [{ id: 'v1', type: 'original', text: result.text, createdAt: Date.now() }];
        current.currentVersionId = 'v1';

        if (result.effectivePrivacyMode !== PRIVACY_MODES.SECURE && result.text) {
          this._addToHistory(draft, {
            id,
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

      return { success: true, translated: result.text, ...(result.suspect ? { suspect: true } : {}) };
    } catch (error) {
      logger.error('Translation error:', error);
      update((current) => {
        current.status = TRANSLATION_STATUS.ERROR;
        current.error = error.message;
      });
      return { success: false, error: error.message };
    } finally {
      if (this._run === run) this._run = null;
    }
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
              : result.visionUnreachable
                ? _t('ocr.visionUnreachable', 'The vision model service did not answer; Local OCR was used')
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
          visionUnreachable: result.visionUnreachable,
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
