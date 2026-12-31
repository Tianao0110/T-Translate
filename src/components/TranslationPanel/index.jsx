// Main translation panel. Thin shell: business logic lives in hooks/
// (useTTS, useTermCheck, useStyleRewrite, useSaveModal) and presentational
// pieces in components.jsx (StyleModal, SaveModal, etc.)

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Send, Camera, Image, FileText, Volume2, VolumeX, Copy,
  RotateCcw, Sparkles, Loader2, Clock,
  Lightbulb, Check, X, ArrowRight, Palette, ChevronUp, ChevronDown, BookOpen, SpellCheck, Square
} from 'lucide-react';

import { useShallow } from 'zustand/react/shallow';
import useTranslationStore from '../../stores/translation-store';
import { TTS_STATUS } from '../../tts/index.js';
import createLogger from '../../core/logger.js';
import { getShortErrorMessage } from '../../core/error-handler.js';
import './styles.css';

import { PRIVACY_MODES, TRANSLATION_STATUS, LANGUAGES } from '../../config/constants.js';

import { useTTS, useTermCheck, useStyleRewrite, useSaveModal, useInputCompletion, useProofread } from './hooks';
import { canProofread } from './hooks/use-proofread.js';
import useAiActions from '../../ai/use-ai-actions.js';
import { getAiAction } from '../../config/ai-actions.js';
import { resolveActionLabel } from '../../ai/ai-action-runner.js';
import AiActionIcon from '../shared/AiActionIcon.jsx';
import OneTimeHint from '../shared/OneTimeHint.jsx';
import SkippedOrders from '../shared/SkippedOrders.jsx';
import useOnboarding from '../../core/use-onboarding.js';
import useEvent from '../../core/use-event.js';

import { StyleModal, SaveModal } from './modals.jsx';
import Leaving from '../shared/Leaving.jsx';
import LanguagePicker from '../shared/LanguagePicker.jsx';
import { mergeLanguages, customCodesOf } from '../../config/custom-languages.js';

const logger = createLogger('TranslationPanel');

const TranslationPanel = ({ showNotification, screenshotData, onScreenshotProcessed }) => {
  const { t, i18n } = useTranslation();
  const notify = useCallback((...args) => {
    if (showNotification) showNotification(...args);
    else logger.debug(`[Notify] ${args[1]}: ${args[0]}`);
  }, [showNotification]);

  const [dragOver, setDragOver] = useState(false);
  const [isConnected, setIsConnected] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [isOcrProcessing, setIsOcrProcessing] = useState(false);
  const [isOcrSource, setIsOcrSource] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState(() => {
    const saved = localStorage.getItem('translation.selectedTemplate');
    return ['natural', 'precise', 'formal'].includes(saved) ? saved : 'natural';
  });

  useEffect(() => {
    const goOnline = () => setIsConnected(true);
    const goOffline = () => setIsConnected(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  // useShallow: re-render only when a selected slice changes.
  const {
    currentTranslation,
    favorites,
    history,
    inputCompletion,
    languagePicker,
    customLanguages,
    autoTranslate,
    autoTranslateDelay,
    ocrStatus,
    translationMode,
    setSourceText,
    setTranslatedText,
    setLanguages,
    recordLanguageUse,
    recordLanguageBrowse,
    addCustomLanguage,
    translate,
    stopTranslation,
    recognizeImage,
    clearCurrent,
    swapLanguages,
    addToFavorites,
    copyToClipboard,
    pasteFromClipboard,
    addStyleVersion,
    switchVersion,
    attachAiResult,
  } = useTranslationStore(useShallow((s) => ({
    currentTranslation: s.currentTranslation,
    favorites: s.favorites,
    history: s.history,
    inputCompletion: s.inputCompletion,
    autoTranslate: s.autoTranslate,
    autoTranslateDelay: s.autoTranslateDelay,
    ocrStatus: s.ocrStatus,
    translationMode: s.translationMode,
    setSourceText: s.setSourceText,
    setTranslatedText: s.setTranslatedText,
    setLanguages: s.setLanguages,
    languagePicker: s.languagePicker,
    customLanguages: s.customLanguages,
    addCustomLanguage: s.addCustomLanguage,
    recordLanguageUse: s.recordLanguageUse,
    recordLanguageBrowse: s.recordLanguageBrowse,
    translate: s.translate,
    stopTranslation: s.stopTranslation,
    recognizeImage: s.recognizeImage,
    clearCurrent: s.clearCurrent,
    swapLanguages: s.swapLanguages,
    addToFavorites: s.addToFavorites,
    copyToClipboard: s.copyToClipboard,
    pasteFromClipboard: s.pasteFromClipboard,
    addStyleVersion: s.addStyleVersion,
    switchVersion: s.switchVersion,
    attachAiResult: s.attachAiResult,
  })));

  const tts = useTTS(notify, t);
  const termCheck = useTermCheck(favorites, setTranslatedText, notify, t);
  const styleRewrite = useStyleRewrite(currentTranslation, addStyleVersion, notify, t);
  const saveModal = useSaveModal(currentTranslation, addToFavorites, notify, t);
  const onboarding = useOnboarding();

  // One hint at a time, and only once there is a translation to act on.
  const activeHint = !currentTranslation.translatedText
    ? null
    : ['styleRewrite', 'favorite'].find((id) => !onboarding.hintSeen(id)) || null;

  // AI actions read the source side, so the entry follows the source box.
  const lastCaptureRef = useRef(null); // { dataURL, sourceText } of the last capture
  const ai = useAiActions('screenshot', attachAiResult);

  // The capture stands in for the source box only while the box still holds
  // what that capture said.
  const captureImage = lastCaptureRef.current?.sourceText === currentTranslation.sourceText
    ? lastCaptureRef.current.dataURL
    : null;

  const aiActions = ai.availableActions({
    displayMode: 'unified',
    text: currentTranslation.sourceText,
    hasImage: !!captureImage,
  });

  const aiResult = ai.expandedFor(currentTranslation.sourceText, currentTranslation.targetLanguage);

  const runAiActionFromPanel = useCallback(async (action, keepOrders = false) => {
    const result = await ai.toggle(
      action,
      {
        sourceText: currentTranslation.sourceText,
        translatedText: currentTranslation.translatedText,
        sourceLanguage: currentTranslation.sourceLanguage,
        targetLanguage: currentTranslation.targetLanguage,
        imageData: captureImage,
        keepOrders,
      }
    );
    if (!result.success) notify(result.error, 'error');
  }, [ai, currentTranslation, captureImage, notify]);

  const sourceTextareaRef = useRef(null);

  const completion = useInputCompletion({
    text: currentTranslation.sourceText,
    enabled: inputCompletion,
    history,
    favorites,
    textareaRef: sourceTextareaRef,
    onAccept: (full) => {
      setSourceText(full);
      if (isOcrSource) setIsOcrSource(false);
    },
  });
  const proofread = useProofread({ textareaRef: sourceTextareaRef, onReplace: setSourceText, notify, t });
  const fileInputRef = useRef(null);

  // The picker needs the whole entry; user-added languages sit alongside the
  // built-ins, built-ins win a clash.
  const languages = useMemo(() => mergeLanguages(LANGUAGES, customLanguages), [customLanguages]);
  const targetLanguages = useMemo(() => languages.filter((l) => l.code !== 'auto'), [languages]);
  const customCodes = useMemo(() => customCodesOf(customLanguages), [customLanguages]);

  // Tone templates; the message structure is the main-process stack's call.
  const templates = [
    { id: 'natural', name: t('templates.natural'), desc: t('templates.naturalDesc') },
    { id: 'precise', name: t('templates.precise'), desc: t('templates.preciseDesc') },
    { id: 'formal', name: t('templates.formal'), desc: t('templates.formalDesc') },
  ];

  const processScreenshot = useEvent(async (dataURL) => {
    notify(t('translation.ocrRecognizing'), 'info');
    setIsOcrProcessing(true);

    try {
      const engineToUse = ocrStatus?.engine || 'rapid-ocr';
      const result = await recognizeImage(dataURL, {
        engine: engineToUse,
        autoSetSource: true,
      });

      if (result.success && result.text) {
        setIsOcrSource(true);
        // Kept past the OCR run so an AI action can read the capture itself,
        // paired with the text it produced.
        lastCaptureRef.current = { dataURL, sourceText: result.text };

        // LLM Vision -> local OCR fallback gets surfaced; ocrStatus.fallbackNotice
        // is set by recognizeImage in main-translation.js
        if (result.fallbackFrom === 'llm-vision' || result.fallbackFrom === 'tengine-vision') {
          const store = useTranslationStore.getState();
          const notice = store.ocrStatus?.fallbackNotice;
          notify(notice || t(result.fallbackFrom === 'tengine-vision' ? 'ocr.tengineVision.fallbackNotice' : 'ocr.visionFallback'), 'warning');
        } else {
          notify(t('translation.ocrSuccess', { engine: result.engine || engineToUse }), 'success');
        }

        // No explicit auto-translate here: the OCR write to sourceText
        // re-triggers the debounced auto-translate effect.
      } else {
        notify(result.error || t('translation.ocrFailed'), 'warning');
      }
    } catch (error) {
      logger.error('[OCR] Error:', error);
      notify(getShortErrorMessage(error, { context: 'ocr' }), 'error');
    } finally {
      setIsOcrProcessing(false);
      onScreenshotProcessed?.();
    }
  });

  // Triggered when MainWindow passes screenshot data in via props (capture flow)
  useEffect(() => {
    if (!screenshotData?.dataURL) return;

    logger.debug('Received screenshot data via props, processing OCR...');
    processScreenshot(screenshotData.dataURL);
  }, [screenshotData, processScreenshot]);

  const translateNow = useEvent(() => handleTranslate());

  // Debounced auto-translate; re-checks state inside the timer. The status is
  // read live: as a dependency it would start the next run itself.
  useEffect(() => {
    if (!autoTranslate) return;
    if (!currentTranslation.sourceText.trim()) return;
    if (useTranslationStore.getState().currentTranslation.status === TRANSLATION_STATUS.TRANSLATING) return;

    const timer = setTimeout(() => {
      const state = useTranslationStore.getState();
      if (state.autoTranslate &&
          state.currentTranslation.sourceText.trim() &&
          state.currentTranslation.status !== TRANSLATION_STATUS.TRANSLATING) {
        translateNow();
      }
    }, autoTranslateDelay);

    return () => clearTimeout(timer);
  }, [currentTranslation.sourceText, autoTranslate, autoTranslateDelay, translateNow]);

  const handleTranslate = async (overrideTemplate = null) => {
    // Closure-safe re-entrancy guard.
    if (useTranslationStore.getState().currentTranslation.status === TRANSLATION_STATUS.TRANSLATING) {
      notify(t('translation.translating'), 'info');
      return;
    }
    if (!currentTranslation.sourceText.trim()) {
      notify(t('translation.enterText'), 'warning');
      return;
    }

    // navigator.onLine only warns; the request itself decides.
    if (!isConnected && translationMode !== PRIVACY_MODES.OFFLINE) {
      notify(t('translation.notConnected'), 'warning');
    }

    // OCR'd text gets the 'ocr' template (different prompt — better for fragments)
    const effectiveTemplate = isOcrSource ? 'ocr' : (overrideTemplate || selectedTemplate);

    // History gating lives in the service layer (mode-aware); no per-call flag
    const result = await translate({ template: effectiveTemplate });

    if (result.success) {
      const translatedText = result.translatedText || useTranslationStore.getState().currentTranslation.translatedText;
      termCheck.checkTermConsistency(currentTranslation.sourceText, translatedText);
      if (result.suspect) notify(t('translation.suspect'), 'warning');

      // Push result back to screenshot flow so the selection overlay can display it
      if (isOcrSource && window.electron?.screenshot?.notifyTranslationComplete) {
        const state = useTranslationStore.getState();
        if (translatedText) {
          window.electron.screenshot.notifyTranslationComplete({
            sourceText: currentTranslation.sourceText,
            translatedText,
            sourceLanguage: state.currentTranslation.sourceLanguage || 'auto',
            targetLanguage: state.currentTranslation.targetLanguage || 'zh',
          });
        }
      }

      if (isOcrSource) setIsOcrSource(false);
    } else if (!result.cancelled) {
      notify(getShortErrorMessage(result.error, {
        provider: result.provider,
        context: 'translation',
      }), 'error');
    }
  };

  const handleTemplateChange = (newTemplateId) => {
    if (newTemplateId === selectedTemplate) return;
    setSelectedTemplate(newTemplateId);
    localStorage.setItem('translation.selectedTemplate', newTemplateId);
    if (currentTranslation.sourceText.trim()) {
      handleTranslate(newTemplateId);
    }
  };

  const handleDrop = useCallback(async (e) => {
    e.preventDefault();
    setDragOver(false);

    const file = Array.from(e.dataTransfer.files)[0];
    if (!file) return;

    if (file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = async (event) => {
        notify(t('translation.imageOcrRecognizing'), 'info');
        const result = await recognizeImage(event.target.result);
        if (result.success) notify(t('translation.imageOcrSuccess'), 'success');
        else notify(getShortErrorMessage(result.error, { context: 'ocr' }), 'error');
      };
      reader.readAsDataURL(file);
    } else if (file.type === 'text/plain' || file.name.endsWith('.txt') || file.name.endsWith('.md')) {
      const text = await file.text();
      setSourceText(text);
      notify(t('translation.fileImportSuccess'), 'success');
    } else {
      notify(t('translation.unsupportedFileType'), 'warning');
    }
  }, [recognizeImage, setSourceText, notify, t]);

  const handleFileInputChange = (e) => {
    const file = e.target.files[0];
    if (!file) return;

    if (file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = async (event) => {
        notify(t('translation.ocrRecognizing'), 'info');
        const result = await recognizeImage(event.target.result);
        if (result.success) notify(t('translation.ocrSuccess'), 'success');
        else notify(getShortErrorMessage(result.error, { context: 'ocr' }), 'error');
      };
      reader.readAsDataURL(file);
    } else {
      const reader = new FileReader();
      reader.onload = (ev) => {
        setSourceText(ev.target.result);
        notify(t('translation.fileImportSuccess'), 'success');
      };
      reader.readAsText(file);
    }
    e.target.value = null;
  };

  const handlePaste = useCallback(async (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;

    for (const item of items) {
      if (item.type.startsWith('image/')) {
        e.preventDefault();
        const blob = item.getAsFile();
        const reader = new FileReader();
        reader.onload = async (event) => {
          notify(t('translation.recognizingClipboard'), 'info');
          const result = await recognizeImage(event.target.result);
          if (result.success) notify(t('translation.ocrSuccess'), 'success');
        };
        reader.readAsDataURL(blob);
        break;
      }
    }
  }, [recognizeImage, notify, t]);

  return (
    <div className="translation-panel">

      <div className="language-selector-bar">
        <div className="language-select-group">
          <LanguagePicker
            value={currentTranslation.sourceLanguage || 'auto'}
            options={languages}
            onChange={(code) => { setLanguages(code, null); recordLanguageUse(code); }}
            recent={languagePicker.recent}
            lastLetter={languagePicker.lastLetter}
            letterLang={languagePicker.letterLang}
            onBrowse={recordLanguageBrowse}
            customCodes={customCodes}
            existingCustom={customLanguages}
            onAddCustom={addCustomLanguage}
          />

          <button
            className="swap-button"
            onClick={swapLanguages}
            disabled={currentTranslation.sourceLanguage === 'auto'}
            title={t('translation.swap', '切换语言')}
          >
            <RotateCcw size={16} />
          </button>

          <LanguagePicker
            value={currentTranslation.targetLanguage}
            options={targetLanguages}
            onChange={(code) => { setLanguages(null, code); recordLanguageUse(code); }}
            recent={languagePicker.recent}
            lastLetter={languagePicker.lastLetter}
            letterLang={languagePicker.letterLang}
            onBrowse={recordLanguageBrowse}
            customCodes={customCodes}
            existingCustom={customLanguages}
            onAddCustom={addCustomLanguage}
          />
        </div>

        <div className="template-selector">
          {templates.map(tmpl => (
            <button
              key={tmpl.id}
              className={`template-btn ${selectedTemplate === tmpl.id ? 'active' : ''}`}
              onClick={() => handleTemplateChange(tmpl.id)}
              title={tmpl.desc}
            >
              {tmpl.name}
            </button>
          ))}
        </div>
      </div>

      <div className="translation-areas">

        <div
          className={`translation-box source-box ${dragOver ? 'drag-over' : ''}`}
          onDrop={handleDrop}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
        >
          <div className="box-toolbar">
            <span className="box-title">
              {isOcrProcessing ? (
                <>
                  <Loader2 size={14} className="animate-spin" style={{ marginRight: '6px', display: 'inline' }} />
                  {t('translation.recognizing')}
                </>
              ) : t('translation.source')}
            </span>
            <div className="box-actions">
              <button className="action-btn" onClick={() => window.electron?.screenshot?.capture()} disabled={isOcrProcessing} title={t('translation.screenshot')}>
                <Camera size={15} />
              </button>
              <button className="action-btn" onClick={() => fileInputRef.current?.click()} disabled={isOcrProcessing} title={t('translation.importImage')}>
                <Image size={15} />
              </button>
              <button className="action-btn" onClick={pasteFromClipboard} disabled={isOcrProcessing} title={t('translation.paste')}>
                <FileText size={15} />
              </button>
              <button className="action-btn" onClick={clearCurrent} disabled={isOcrProcessing} title={t('translation.clear')}>
                <RotateCcw size={15} />
              </button>
              {ai.capabilities.text && (
                <button
                  className="action-btn"
                  onClick={proofread.run}
                  disabled={isOcrProcessing || proofread.busy || !canProofread(currentTranslation.sourceText)}
                  title={t('translation.proofread')}
                >
                  {proofread.busy ? <Loader2 size={15} className="animate-spin" /> : <SpellCheck size={15} />}
                </button>
              )}
              {tts.ttsEnabled && (
                <button
                  className={`action-btn ${tts.ttsStatus === TTS_STATUS.SPEAKING && tts.ttsTarget === 'source' ? 'active' : ''}`}
                  onClick={() => tts.speakText(currentTranslation.sourceText, 'source', currentTranslation.sourceLanguage)}
                  disabled={!currentTranslation.sourceText || isOcrProcessing}
                  title={tts.ttsStatus === TTS_STATUS.SPEAKING && tts.ttsTarget === 'source' ? t('translation.stopSpeak') : t('translation.speakSource')}
                >
                  {tts.ttsStatus === TTS_STATUS.SPEAKING && tts.ttsTarget === 'source' ? <VolumeX size={15} /> : <Volume2 size={15} />}
                </button>
              )}
            </div>
          </div>

          <div className="textarea-stack">
            <textarea
              ref={sourceTextareaRef}
              className="translation-textarea"
              value={currentTranslation.sourceText}
              onChange={(e) => {
                setSourceText(e.target.value);
                if (isOcrSource) setIsOcrSource(false);
              }}
              onPaste={handlePaste}
              placeholder={isOcrProcessing ? t('translation.ocrProcessing') : (dragOver ? t('translation.dropFile') : t('translation.inputPlaceholder'))}
              spellCheck
              disabled={isOcrProcessing}
              onKeyDown={(e) => {
                if (completion.onKeyDown(e)) return;
                if (e.ctrlKey && e.key === 'Enter') handleTranslate();
              }}
              {...completion.handlers}
            />
            {completion.suffix && (
              <div className="translation-ghost" ref={completion.ghostRef} aria-hidden="true">
                {currentTranslation.sourceText}<wbr /><span className="ghost-suffix">{completion.suffix}</span>
              </div>
            )}
          </div>

          <div className="box-footer">
            <span className="char-count">{(currentTranslation.sourceText || '').length} {t('translation.characters')}</span>
          </div>
        </div>

        <div className="translation-controls">
          {currentTranslation.status === TRANSLATION_STATUS.TRANSLATING ? (
            // The second click of a double click on Translate lands here.
            <button className="translate-btn stop" onClick={(e) => { if (e.detail < 2) stopTranslation(); }}>
              <span className="stop-ring"><Square size={8} fill="currentColor" /></span>
              <span>{t('translation.stop')}</span>
            </button>
          ) : (
            <button
              className="translate-btn"
              onClick={() => handleTranslate()}
              disabled={!currentTranslation.sourceText.trim() || isOcrProcessing}
            >
              <Send size={18} /><span>{t('translation.translate')}</span>
            </button>
          )}
          <div className={`connection-indicator ${isConnected ? 'connected' : 'disconnected'}`}>
            <div className="indicator-dot"></div>
            <span>{isConnected ? t('status.online') : t('status.offline')}</span>
          </div>
        </div>

        <div className="translation-box target-box">
          <div className="box-toolbar">
            <div className="box-title-group">
              <span className="box-title">{t('translation.target')}</span>
              {currentTranslation.versions?.length > 1 && (
                <div className="version-selector">
                  <button className="version-btn" onClick={() => styleRewrite.setShowVersionMenu(!styleRewrite.showVersionMenu)}>
                    <span>{styleRewrite.getVersionName(styleRewrite.currentVersion)}</span>
                    {styleRewrite.showVersionMenu ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  </button>
                  {styleRewrite.showVersionMenu && (
                    <div className="version-menu">
                      {currentTranslation.versions.map(v => (
                        <button
                          key={v.id}
                          className={`version-item ${v.id === currentTranslation.currentVersionId ? 'active' : ''}`}
                          onClick={() => { switchVersion(v.id); styleRewrite.setShowVersionMenu(false); }}
                        >
                          <span className="version-name">{styleRewrite.getVersionName(v)}</span>
                          {v.id === currentTranslation.currentVersionId && <Check size={14} />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
            <div className="box-actions">
              <button className="action-btn" onClick={() => copyToClipboard('translated') && notify(t('translation.copied'), 'success')} disabled={!currentTranslation.translatedText} title={t('translation.copy', '复制')}>
                <Copy size={15} />
              </button>
              <span className="action-with-hint">
                <button className="action-btn style-btn" onClick={styleRewrite.openStyleModal} disabled={!currentTranslation.translatedText || styleRewrite.isRewriting} title={t('translation.styleRewrite', '风格改写')}>
                  {styleRewrite.isRewriting ? <Loader2 size={15} className="animate-spin" /> : <Palette size={15} />}
                </button>
                {activeHint === 'styleRewrite' && (
                  <OneTimeHint
                    id="styleRewrite"
                    text={t('guide.hints.styleRewrite')}
                    onDismiss={onboarding.dismissHint}
                  />
                )}
              </span>
              <span className="action-with-hint">
                <button className="action-btn" onClick={saveModal.openSaveModal} disabled={!currentTranslation.translatedText} title={t('translation.favorite', '收藏')}>
                  <Sparkles size={15} />
                </button>
                {activeHint === 'favorite' && (
                  <OneTimeHint
                    id="favorite"
                    text={t('guide.hints.favorite')}
                    onDismiss={onboarding.dismissHint}
                  />
                )}
              </span>
              {aiActions.map((action) => (
                <button
                  key={action.id}
                  className={`action-btn ${aiResult?.actionId === action.id ? 'active' : ''}`}
                  onClick={() => runAiActionFromPanel(action)}
                  disabled={ai.runningId === action.id}
                  title={ai.pathFor(action, !!captureImage) === 'vision'
                    ? `${resolveActionLabel(action, i18n.language)} · ${t('aiActions.sendsCapture', '会把这张截图发给视觉模型')}`
                    : resolveActionLabel(action, i18n.language)}
                >
                  {ai.runningId === action.id
                    ? <Loader2 size={15} className="animate-spin" />
                    : <AiActionIcon name={action.icon} size={15} />}
                </button>
              ))}
              {tts.ttsEnabled && (
                <button
                  className={`action-btn ${tts.ttsStatus === TTS_STATUS.SPEAKING && tts.ttsTarget === 'target' ? 'active' : ''}`}
                  onClick={() => tts.speakText(currentTranslation.translatedText, 'target', currentTranslation.targetLanguage)}
                  disabled={!currentTranslation.translatedText}
                  title={tts.ttsStatus === TTS_STATUS.SPEAKING && tts.ttsTarget === 'target' ? t('translation.stopSpeak', '停止朗读') : t('translation.speakTarget', '朗读译文')}
                >
                  {tts.ttsStatus === TTS_STATUS.SPEAKING && tts.ttsTarget === 'target' ? <VolumeX size={15} /> : <Volume2 size={15} />}
                </button>
              )}
            </div>
          </div>

          <textarea
            className="translation-textarea"
            value={currentTranslation.translatedText}
            onChange={(e) => setTranslatedText(e.target.value)}
            placeholder={t('translation.outputPlaceholder')}
            spellCheck={false}
          />

          {/* Folds open under the translation it was made from; clicking the
              action again puts it away. */}
          {aiResult && (
            <div className="panel-ai">
              <div className="panel-ai-label">{aiResult.label}</div>
              <div className="panel-ai-text">{aiResult.content}</div>
              <SkippedOrders
                skipped={aiResult.skipped}
                disabled={!!ai.runningId}
                onKeep={() => runAiActionFromPanel(getAiAction(aiResult.actionId), true)}
              />
            </div>
          )}

          {currentTranslation.glossaryApplied && currentTranslation.glossaryApplied.replacements.length > 0 && (() => {
            const replacements = currentTranslation.glossaryApplied.replacements;
            const count = replacements.length;
            const first = `"${replacements[0].from}" → "${replacements[0].to}"`;

            return (
              <GlossaryNotice
                count={count}
                first={first}
                replacements={replacements}
                onUndo={() => {
                  setTranslatedText(currentTranslation.glossaryApplied.originalText);
                  useTranslationStore.setState((draft) => {
                    draft.currentTranslation.glossaryApplied = null;
                  });
                  notify(t('translation.glossaryUndone', '已撤销术语替换'), 'info');
                }}
                t={t}
              />
            );
          })()}

          {termCheck.termSuggestions.length > 0 && (
            <div className="term-suggestions">
              <div className="term-suggestions-header">
                <Lightbulb size={14} />
                <span>{t('translation.termFound', '发现可替换术语')}</span>
              </div>
              {termCheck.termSuggestions.map(suggestion => (
                <div key={suggestion.id} className="term-suggestion-item">
                  <div className="term-info">
                    <span className="term-original">"{suggestion.originalTerm}"</span>
                    <ArrowRight size={12} />
                    <span className="term-saved">"{suggestion.savedTranslation}"</span>
                    {suggestion.note && <span className="term-note">({suggestion.note})</span>}
                  </div>
                  <div className="term-actions">
                    <button className="term-btn apply" onClick={() => termCheck.applyTermSuggestion(suggestion, currentTranslation.translatedText)} title={t('translation.applyTerm', '应用此翻译')}>
                      <Check size={12} /> {t('translation.apply', '应用')}
                    </button>
                    <button className="term-btn ignore" onClick={() => termCheck.dismissTermSuggestion(suggestion)} title={t('translation.ignoreTerm', '忽略此次')}>
                      <X size={12} />
                    </button>
                    <button className="term-btn always" onClick={() => termCheck.alwaysUseTerm(suggestion)} title={t('translation.neverRemind', '不再提示此术语')}>
                      {t('translation.neverRemind', '不再提示')}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="box-footer">
            {currentTranslation.translatedText && (
              <>
                <span className="char-count">{(currentTranslation.translatedText || '').length} {t('translation.characters')}</span>
                {currentTranslation.metadata.duration && (
                  <span className="translation-time">
                    <Clock size={12} style={{ marginRight: 4 }} />
                    {(currentTranslation.metadata.duration / 1000).toFixed(2)}s
                  </span>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,.txt,.md,.doc,.docx"
        onChange={handleFileInputChange}
        style={{ display: 'none' }}
      />

      <Leaving>
        {styleRewrite.showStyleModal && (
          <StyleModal
            favorites={favorites}
            selectedStyle={styleRewrite.selectedStyle}
            styleStrength={styleRewrite.styleStrength}
            onSelectStyle={styleRewrite.setSelectedStyle}
            onStrengthChange={styleRewrite.setStyleStrength}
            onConfirm={styleRewrite.executeStyleRewrite}
            onClose={() => styleRewrite.setShowStyleModal(false)}
          />
        )}
      </Leaving>

      <Leaving>
        {saveModal.showSaveModal && (
          <SaveModal
            sourceText={currentTranslation.sourceText}
            translatedText={currentTranslation.translatedText}
            isAnalyzing={saveModal.isAnalyzing}
            aiSuggestions={saveModal.aiSuggestions}
            editableTags={saveModal.editableTags}
            editableSummary={saveModal.editableSummary}
            saveAsStyleRef={saveModal.saveAsStyleRef}
            onTagsChange={saveModal.setEditableTags}
            onSummaryChange={saveModal.setEditableSummary}
            onStyleRefChange={saveModal.setSaveAsStyleRef}
            onAnalyze={saveModal.analyzeContent}
            onSave={saveModal.executeSave}
            onClose={saveModal.closeSaveModal}
          />
        )}
      </Leaving>
    </div>
  );
};

// Glossary auto-replacement toast: 5 s timer, hover pauses it.
const GlossaryNotice = ({ count, first, replacements, onUndo, t }) => {
  const [visible, setVisible] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [hovered, setHovered] = useState(false);

  // Re-armed per batch (the instance stays mounted across translations).
  useEffect(() => {
    setVisible(true);
    setExpanded(false);
  }, [replacements]);

  useEffect(() => {
    if (hovered || !visible) return;
    const timer = setTimeout(() => setVisible(false), 5000);
    return () => clearTimeout(timer);
  }, [hovered, visible, replacements]);

  if (!visible) return null;

  return (
    <div
      className="glossary-applied-notice"
      onMouseEnter={() => { setHovered(true); setVisible(true); }}
      onMouseLeave={() => setHovered(false)}
    >
      <div className="glossary-notice-content">
        <BookOpen size={14} />
        {count === 1 ? (
          <span>{t('translation.glossaryApplied', '术语库已自动替换')}: {first}</span>
        ) : (
          <span
            className="glossary-notice-expandable"
            onClick={() => setExpanded(!expanded)}
          >
            {t('translation.glossaryApplied', '术语库已自动替换')} ({count} {t('translation.glossaryItems', '项')})
            {!expanded && `: ${first}...`}
          </span>
        )}
      </div>
      <button className="glossary-undo-btn" onClick={onUndo}>
        {t('translation.undo', '撤销')}
      </button>
      {expanded && count > 1 && (
        <div className="glossary-notice-details">
          {replacements.map((r, i) => (
            <div key={i} className="glossary-detail-item">
              "{r.from}" → "{r.to}"
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default TranslationPanel;
