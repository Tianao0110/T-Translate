// Floating-window translation pipeline: capture -> OCR -> (scattered or unified) -> translate.
// Owns dedupe-by-hash, same-language behavior, and child-pane lifecycle.

import translationService from '../translation/stack-client.js';
import useSessionStore, { DISPLAY_MODE, CHILD_PANE_STATUS } from '../stores/session.js';
import useConfigStore from '../stores/config.js';
import { resolveDisplayMode } from './display-mode.js';
import { calculateHash } from '../ocr/image.js';
import { detectLanguage, resolveSameLanguageTarget, cleanTranslationOutput, shouldTranslateText } from '../core/text.js';
import { getUnderstandAction } from '../config/ai-actions.js';
import { ensureImportedActions } from '../ai/ai-action-store.js';
import { getActionCapabilities, runAiAction } from '../ai/ai-action-runner.js';
import createLogger from '../core/logger.js';
import { getShortErrorMessage } from '../core/error-handler.js';
import i18n from '../i18n.js';

const logger = createLogger('Pipeline');

const _t = (key, fallback) => {
  try { const r = i18n.t(key); return r === key ? fallback : r; } catch { return fallback; }
};

// Used to skip OCR/translate when the same image/text comes back from a refresh tick
let lastImageHash = '';
let lastText = '';
let captureInFlight = false;
// Refresh ticks try an unchanged frame that failed this many times in all.
const MAX_FRAME_ATTEMPTS = 3;
let failedFrame = { key: '', attempts: 0 };
// Last processed capture, for an immediate re-layout on a display-mode toggle.
let lastCapture = null;

// After a failed frame, forget the dedupe keys so the next tick tries it again.
function noteFrameFailure(key) {
  failedFrame = {
    key,
    attempts: failedFrame.key === key ? failedFrame.attempts + 1 : 1,
  };
  if (failedFrame.attempts < MAX_FRAME_ATTEMPTS) {
    lastImageHash = '';
    lastText = '';
  }
}

// Forward a floating-window translation into the main window's history store.
function addToMainHistory(item) {
  try {
    window.electron?.floatingWindow?.addToHistory?.({ source: 'floating', ...item });
  } catch (e) {
    logger.debug('History forward failed:', e.message);
  }
}

// Scattered-vs-unified decision (heuristic + manual override) lives in
// display-mode.js so it stays pure and unit-testable.

class TranslationPipeline {
  // OCR engines and their configs live in the main-process stack.

  async runFromCapture(captureOptions = {}) {
    // Single-flight.
    if (captureInFlight) {
      logger.debug('Capture already in flight, ignoring');
      return { success: false, skipped: true };
    }
    captureInFlight = true;

    const session = useSessionStore.getState();

    try {
      // Auto-refresh ticks (keepDedup) run silently until content changes;
      // manual captures keep the explicit feedback and force a re-OCR.
      if (!captureOptions.keepDedup) {
        // Frozen panes survive; transient ones are cleared each capture cycle
        session.clearChildPanes();
        lastImageHash = '';
        lastText = '';
        failedFrame = { key: '', attempts: 0 };
        session.startCapture();
      }

      const captureResult = await window.electron?.floatingWindow?.captureRegion?.(captureOptions);
      if (!captureResult?.success) {
        // A failed silent tick shows no error banner.
        if (captureOptions.keepDedup) {
          logger.debug('Auto-refresh capture failed silently:', captureResult?.error);
          return { success: false, skipped: true };
        }
        throw new Error(captureResult?.error || _t('screenshot.failed', '截图失败'));
      }

      return await this.runFromImage(captureResult.imageData, {
        ...captureOptions,
        scaleFactor: captureResult.scaleFactor,
      });
    } catch (error) {
      logger.error('Capture error:', error);
      const errorMsg = getShortErrorMessage(error);
      session.setError(errorMsg);
      return { success: false, error: errorMsg };
    } finally {
      captureInFlight = false;
    }
  }

  async runFromImage(imageData, captureOptions = {}) {
    const session = useSessionStore.getState();
    const config = useConfigStore.getState();
    let frameKey = '';

    try {
      lastCapture = { imageData, options: { ...captureOptions } };

      // Dedupe key includes target language and display-mode pref.
      // Understanding is a whole-passage job: the toggle wins over the
      // layout heuristic.
      const modePref = config.understandMode ? 'unified' : (config.floatingDisplayMode || 'auto');
      const hash = await calculateHash(imageData);
      const imageKey = `${hash}::${config.targetLanguage}::${modePref}`;
      frameKey = imageKey;
      if (imageKey === lastImageHash) {
        logger.debug('Image, target language and display mode unchanged, skipping');
        return { success: true, skipped: true };
      }
      lastImageHash = imageKey;

      // Real change detected: now reset the transient panes.
      if (captureOptions.keepDedup) {
        session.clearChildPanes();
      }

      session.startOcr();

      // Engine allowlist is injected by the main-process facade; priority is
      // per request.
      const ocrResult = await translationService.ocr.recognize(imageData, {
        engine: config.ocrEngine,
        priority: config.ocrPriority,
      });

      if (!ocrResult.success) {
        throw new Error(ocrResult.error || _t('svc.ocrFailed', 'OCR 失败'));
      }

      const text = ocrResult.text?.trim();
      if (!text) {
        session.setResult(_t('svc.noTextRecognized', '（未识别到文字）'));
        return { success: true, text: '' };
      }
      // Pair the capture with what it read (getLastCaptureImage).
      if (lastCapture) lastCapture.sourceText = text;

      // Judgment runs on raw per-line boxes; pane granularity comes from the
      // resolver.
      const mergedBlocks = ocrResult.blocks || [];
      const rawBlocks = ocrResult.rawBlocks || mergedBlocks;
      // Capture frame in the OCR boxes' pixel space.
      const sf = captureOptions.scaleFactor || 1;
      const frame = captureOptions.width > 0 && captureOptions.height > 0
        ? { width: captureOptions.width * sf, height: captureOptions.height * sf }
        : null;
      const { useScattered, fellBack, blocks } = resolveDisplayMode(modePref, rawBlocks, mergedBlocks, frame);
      session.setModeInfo({
        pref: modePref,
        effective: useScattered ? 'scattered' : 'unified',
        fellBack,
      });

      logger.debug(`Display mode: ${useScattered ? 'scattered' : 'unified'} (pref: ${modePref})`);
      logger.debug(`Raw blocks: ${rawBlocks.length}, Merged blocks: ${mergedBlocks.length}, Pane blocks: ${blocks?.length ?? 0}`);
      if (rawBlocks.length > 0) {
        logger.debug('First raw block bbox:', rawBlocks[0]?.bbox);
        logger.debug('Capture options:', captureOptions);
      }

      if (useScattered) {
        const result = await this.runScatteredMode(blocks, captureOptions);
        if (!result.success || result.failedCount > 0) noteFrameFailure(frameKey);
        return result;
      }

      const textKey = `${text}::${config.targetLanguage}::${modePref}`;
      if (textKey === lastText) {
        logger.debug('Text, target language and display mode unchanged, skipping');
        return { success: true, skipped: true };
      }
      lastText = textKey;
      frameKey = textKey;

      session.setSourceText(text);

      // Understanding mode replaces the translation step.
      if (config.understandMode) {
        const result = await this.runUnderstand(text, imageData);
        if (!result.success) noteFrameFailure(frameKey);
        return result;
      }

      // Skip translation entirely for content that's already in target lang or trivial
      if (!shouldTranslateText(text)) {
        session.setResult(text);
        return { success: true, text };
      }

      const result = await this.runFromText(text);
      if (!result.success) noteFrameFailure(frameKey);
      return result;
    } catch (error) {
      if (frameKey) noteFrameFailure(frameKey);
      logger.error('Image processing error:', error);
      const errorMsg = getShortErrorMessage(error, { context: 'ocr' });
      session.setError(errorMsg);
      return { success: false, error: errorMsg };
    }
  }

  // Understanding mode's capture path: the installed 'understand' action
  // reads the capture (or its recognized text); the result is recorded as
  // its own history entry (kind 'understand') unless the action opts out.
  async runUnderstand(text, imageData) {
    const session = useSessionStore.getState();
    const config = useConfigStore.getState();

    // An imported understanding action takes the mode over from the built-in.
    const action = getUnderstandAction(await ensureImportedActions());
    if (!action) {
      const message = _t('aiActions.noUnderstandAction', '没有可用的理解动作');
      session.setError(message);
      return { success: false, error: message };
    }

    session.startTranslation();

    const capabilities = await getActionCapabilities();
    const result = await runAiAction(action, {
      sourceText: text,
      sourceLanguage: 'auto',
      targetLanguage: config.targetLanguage,
      imageData,
      capabilities,
    });

    if (!result.success) {
      session.setError(result.error);
      return result;
    }

    session.setResult(result.content, result.provider || null);

    // Text only, never the capture image. The store applies the secure-mode
    // gate and the replace-on-re-explain rule.
    if (action.history === 'attach') {
      addToMainHistory({
        kind: 'understand',
        actionId: action.id,
        sourceText: text,
        translatedText: result.content,
        sourceLanguage: detectLanguage(text),
        targetLanguage: config.targetLanguage,
      });
    }

    return { success: true, text: result.content };
  }

  // Spawns one child pane per OCR block, positioned over the original text
  async runScatteredMode(blocks, captureOptions = {}) {
    const session = useSessionStore.getState();
    const config = useConfigStore.getState();

    try {
      // OCR returns physical pixels of the captured display; CSS needs
      // logical px. Prefer the capture-time scaleFactor.
      const scaleFactor = captureOptions.scaleFactor || window.devicePixelRatio || 1;
      logger.debug(`ScaleFactor for coordinate conversion: ${scaleFactor}`);

      const validBlocks = blocks
        .filter(b =>
          b.text?.trim() &&
          b.bbox &&
          b.bbox.width > 0 &&
          b.bbox.height > 0
        )
        .map(b => ({
          ...b,
          bbox: {
            x: Math.round(b.bbox.x / scaleFactor),
            y: Math.round(b.bbox.y / scaleFactor),
            width: Math.round(b.bbox.width / scaleFactor),
            height: Math.round(b.bbox.height / scaleFactor),
          }
        }));

      if (validBlocks.length === 0) {
        session.setResult(_t('svc.noValidTextRecognized', '（未识别到有效文字）'));
        return { success: true, text: '' };
      }

      logger.debug(`Valid blocks count: ${validBlocks.length}`);
      if (validBlocks.length > 0) {
        logger.debug(`First block:`, {
          text: validBlocks[0].text?.substring(0, 50),
          bbox: validBlocks[0].bbox,
          mergedCount: validBlocks[0].mergedCount,
        });
      }

      // blocks here are already merged in main process
      session.setDisplayMode(DISPLAY_MODE.SCATTERED);
      const createdPanes = session.setChildPanes(validBlocks);
      session.setStatus('translating');

      // Concurrency cap.
      const CONCURRENCY_LIMIT = 2;
      const translatePane = async (pane, index) => {
        const paneId = pane.id;

        try {
          session.updateChildPane(paneId, { status: CHILD_PANE_STATUS.TRANSLATING });

          const text = pane.sourceText.trim();

          if (!shouldTranslateText(text)) {
            session.updateChildPane(paneId, {
              status: CHILD_PANE_STATUS.DONE,
              translatedText: text,
            });
            return;
          }

          const { language: sourceLang, inTarget } = await translationService.detectLanguage(text, config.targetLanguage);

          const { targetLang, passthrough } = resolveSameLanguageTarget(
            inTarget, config.targetLanguage, config.sameLanguageBehavior, config.sourceLanguage
          );
          if (passthrough) {
            session.updateChildPane(paneId, {
              status: CHILD_PANE_STATUS.DONE,
              translatedText: text,
            });
            return;
          }

          // Privacy fields are injected by the main-process facade.
          const result = await translationService.translate(text, {
            sourceLang,
            targetLang,
            mode: 'normal',
          });

          if (result.success && result.text) {
            const cleaned = cleanTranslationOutput(result.text, text);
            session.updateChildPane(paneId, {
              status: CHILD_PANE_STATUS.DONE,
              translatedText: cleaned || result.text,
            });
          } else {
            session.updateChildPane(paneId, {
              status: CHILD_PANE_STATUS.ERROR,
              error: result.error || _t('svc.translateFailed', '翻译失败'),
            });
          }
        } catch (error) {
          logger.error(`Block ${index} translation error:`, error);
          session.updateChildPane(paneId, {
            status: CHILD_PANE_STATUS.ERROR,
            error: getShortErrorMessage(error),
          });
        }
      };

      for (let i = 0; i < createdPanes.length; i += CONCURRENCY_LIMIT) {
        const batch = createdPanes.slice(i, i + CONCURRENCY_LIMIT);
        await Promise.all(batch.map((pane, idx) => translatePane(pane, i + idx)));
      }

      session.setStatus('success');

      // History entry merges all panes into one item so a refresh tick is one row
      const currentState = useSessionStore.getState();
      const allSource = createdPanes.map(p => p.sourceText).join('\n');
      const allTranslated = currentState.childPanes
        .map(p => p.translatedText)
        .filter(Boolean)
        .join('\n');

      if (allTranslated) {
        addToMainHistory({
          sourceText: allSource,
          translatedText: allTranslated,
          targetLanguage: config.targetLanguage,
        });
      }

      const createdIds = new Set(createdPanes.map(p => p.id));
      const failedCount = currentState.childPanes
        .filter(p => createdIds.has(p.id) && p.status === CHILD_PANE_STATUS.ERROR).length;
      return { success: true, mode: 'scattered', blockCount: createdPanes.length, failedCount };
    } catch (error) {
      logger.error('Scattered mode error:', error);
      const errorMsg = getShortErrorMessage(error);
      session.setError(errorMsg);
      return { success: false, error: errorMsg };
    }
  }

  async runFromText(text, options = {}) {
    const session = useSessionStore.getState();
    const config = useConfigStore.getState();

    try {
      session.startTranslation();

      const { language: sourceLang, inTarget } = await translationService.detectLanguage(text, config.targetLanguage);

      const { targetLang, passthrough } = resolveSameLanguageTarget(
        inTarget, config.targetLanguage, config.sameLanguageBehavior, config.sourceLanguage
      );
      if (passthrough) {
        // Already in the target language: show the original, skip the
        // provider and history.
        session.setResult(text);
        return { success: true, text, provider: null };
      }

      const mode = options.mode || 'normal';

      const result = await translationService.translate(text, {
        sourceLang,
        targetLang,
        mode,
      });

      if (!result.success) {
        throw new Error(result.error || _t('svc.translateFailed', '翻译失败'));
      }

      // cleanTranslationOutput strips LLM artifacts like trailing "Translation:" etc.
      const cleaned = cleanTranslationOutput(result.text, text);

      if (cleaned) {
        session.setResult(cleaned, result.provider);

        addToMainHistory({
          sourceText: text,
          translatedText: cleaned,
          sourceLanguage: sourceLang,
          targetLanguage: targetLang,
        });
      }

      return { success: true, text: cleaned, provider: result.provider };
    } catch (error) {
      logger.error('Translation error:', error);
      const errorMsg = getShortErrorMessage(error, { context: 'translation' });
      session.setError(errorMsg);
      return { success: false, error: errorMsg };
    }
  }

  // Re-process the last capture (display-mode toggle re-layout) through the
  // silent-tick path.
  async rerunLastCapture() {
    if (!lastCapture || captureInFlight) {
      return { success: false, skipped: true };
    }
    captureInFlight = true;
    try {
      return await this.runFromImage(lastCapture.imageData, {
        ...lastCapture.options,
        keepDedup: true,
      });
    } finally {
      captureInFlight = false;
    }
  }

  // The capture behind whatever is on screen right now, or null once the
  // session has moved on; AI actions take it for path B.
  getLastCaptureImage(currentText) {
    if (!lastCapture?.imageData || !lastCapture.sourceText) return null;
    if (currentText != null && lastCapture.sourceText !== currentText) return null;
    return lastCapture.imageData;
  }

  resetCache() {
    lastImageHash = '';
    lastText = '';
    failedFrame = { key: '', attempts: 0 };
    lastCapture = null;
  }
}

const pipeline = new TranslationPipeline();

export default pipeline;
export { calculateHash, detectLanguage, cleanTranslationOutput, shouldTranslateText };
