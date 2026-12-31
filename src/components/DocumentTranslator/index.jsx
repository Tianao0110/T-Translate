// The document panel: opens a file, shows its paragraphs, and wires up the
// hooks that work on them (use-*.js here). Parsing and export formats:
// src/document/. Design notes: docs/design/renderer.md §5.

import { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FileText, X, RotateCcw, Clock, Loader, ArrowUp, RefreshCw, Search,
  Rows2, Columns2, ClipboardList, Sparkles, BookMarked
} from 'lucide-react';
import createLogger from '../../core/logger.js';
import { notifyTaskDone } from '../../core/system-notify.js';
import useVisibleHotkey from '../../core/use-visible-hotkey.js';
import { parseDocument, showHidden, isWithheld } from '../../document/document-parser.js';
import translationService from '../../translation/stack-client.js';
import useTranslationStore from '../../stores/translation-store';
import { LANGUAGES, PRIVACY_MODES } from '../../config/constants.js';
import { mergeLanguages, customCodesOf } from '../../config/custom-languages.js';
import useAiActions from '../../ai/use-ai-actions.js';
import useSegmentNotes from '../../ai/use-segment-notes.js';
import LanguagePicker from '../shared/LanguagePicker.jsx';
import { useConfirm } from '../shared/ConfirmDialog.jsx';
import DigestPage from './DigestPage.jsx';
import Dropzone from './Dropzone.jsx';
import ExportMenu from './ExportMenu.jsx';
import HiddenNotice from './HiddenNotice.jsx';
import Outline from './Outline.jsx';
import PagePreview from './PagePreview.jsx';
import PasswordModal from './PasswordModal.jsx';
import Leaving from '../shared/Leaving.jsx';
import RunControls from './RunControls.jsx';
import SearchBar from './SearchBar.jsx';
import SegmentItem from './SegmentItem.jsx';
import StatsPopup from './StatsPopup.jsx';
import { TermReport, TermPopover } from './TermDialogs.jsx';
import { readDocumentSettings } from './document-settings.js';
import { exportDocument } from './export-document.js';
import { segmentStats } from './segment-status.js';
import useDocumentDigest from './use-document-digest.js';
import useDocumentProgress, { savedProgressOf } from './use-document-progress.js';
import useDocumentRun, { formatElapsed } from './use-document-run.js';
import useDocumentSearch from './use-document-search.js';
import useTermFixes from './use-term-fixes.js';
import './styles.css';

const logger = createLogger('DocTranslator');

const DISPLAY_STYLES = [
  { id: 'below', name: 'documentTranslator.displayStyles.below', icon: Rows2 },
  { id: 'side-by-side', name: 'documentTranslator.displayStyles.sideBySide', icon: Columns2 },
];

const DocumentTranslator = ({
  notify,
  sourceLang: initialSourceLang = 'auto',
  targetLang: initialTargetLang = 'zh',
  externalFile = null,
  onExternalFileConsumed,
  onActivate,
}) => {
  const { t } = useTranslation();
  const [confirm, confirmDialog] = useConfirm();

  // Own language state, seeded from the main UI.
  const [sourceLang, setSourceLang] = useState(initialSourceLang);
  const [targetLang, setTargetLang] = useState(initialTargetLang);
  const customLanguages = useTranslationStore(state => state.customLanguages);
  const languagePicker = useTranslationStore(state => state.languagePicker);
  const recordLanguageUse = useTranslationStore(state => state.recordLanguageUse);
  const recordLanguageBrowse = useTranslationStore(state => state.recordLanguageBrowse);
  // Source allows auto; target does not.
  const allLanguages = useMemo(() => mergeLanguages(LANGUAGES, customLanguages), [customLanguages]);
  const targetLanguages = useMemo(() => allLanguages.filter(l => l.code !== 'auto'), [allLanguages]);
  const customCodes = useMemo(() => customCodesOf(customLanguages), [customLanguages]);

  const getGlossaryTerms = useTranslationStore(state => state.getGlossaryTerms);
  // Scalar selector: only the count decides whether the check is offered.
  const glossaryCount = useTranslationStore(
    state => state.favorites.filter(f => f.folderId === 'glossary').length
  );
  const secure = useTranslationStore(state => state.translationMode) === PRIVACY_MODES.SECURE;

  // ===== The open document =====
  // { filename, format, formatName, stats }, and its paragraphs beside it.
  const [doc, setDoc] = useState(null);
  const [segments, setSegments] = useState([]);
  const [outline, setOutline] = useState([]);
  const stats = useMemo(() => segmentStats(segments), [segments]);
  // Changes with the open document. Async work notes it at the start and
  // drops its result once another document is open.
  const docTokenRef = useRef(0);
  // The file and the password that opened it, for the page preview.
  const sourceRef = useRef({ file: null, password: null });

  const [isLoading, setIsLoading] = useState(false);
  // { page, total, ocr, layout } while a PDF is parsed.
  const [parseProgress, setParseProgress] = useState(null);
  // An encrypted PDF waiting for its password.
  const [lockedFile, setLockedFile] = useState(null);

  // ===== View =====
  const rootRef = useRef(null);
  const listRef = useRef(null);
  const [displayStyle, setDisplayStyle] = useState('below');
  const [showStats, setShowStats] = useState(false);
  const [showScrollTop, setShowScrollTop] = useState(false);
  // What the page preview outlines; null keeps it closed.
  const [previewTarget, setPreviewTarget] = useState(null);
  const locateSegment = useCallback((segment) => {
    setPreviewTarget({ page: segment.loc[0].page, loc: segment.loc });
  }, []);

  // ===== Work on the paragraphs =====
  const getTerms = () => getGlossaryTerms(targetLang);
  const sayDone = (what, body, params) => notifyTaskDone(
    t(`documentTranslator.sysNotify.${what}DoneTitle`),
    t(`documentTranslator.sysNotify.${body}`, { name: doc?.filename || '', ...params }),
    onActivate
  );

  const run = useDocumentRun({
    segments, setSegments, docTokenRef, sourceLang, targetLang, getTerms, notify, t,
    onFinished: (failed) => (failed > 0
      ? sayDone('translate', 'translateDoneFailedBody', { count: failed })
      : sayDone('translate', 'translateDoneBody')),
  });

  const { capabilities, availableActions } = useAiActions('document', null);
  const noteError = useCallback(
    (error) => notify(error || t('aiActions.failed'), 'error'),
    [notify, t]
  );
  const notes = useSegmentNotes({ capabilities, sourceLang, targetLang, onError: noteError });
  const noteCount = Object.keys(notes.notes).length;
  // The document surface has no understanding switch; it opts in itself.
  const canExplain = useMemo(
    () => availableActions({ understandMode: true, text: 'x' }).some((a) => a.id === 'explain'),
    [availableActions]
  );

  const digest = useDocumentDigest({
    segments, outline, notes: notes.notes, explainAll: notes.explainAll, capabilities,
    concurrency: run.concurrency, sourceLang, targetLang, docTokenRef, listRef, confirm, notify, t,
    onDone: () => sayDone('summary', 'summaryDoneBody'),
  });

  const terms = useTermFixes({ segments, setSegments, getTerms, notify, t });

  const progress = useDocumentProgress({
    content: { segments, sourceLang, targetLang, notes: notes.notes, digest: digest.digest, wholeDoc: digest.wholeDoc },
    busy: run.isTranslating || !!notes.batch,
    secure, notify, t,
  });

  // Scrolls a paragraph into view, leaving the summary tab first.
  const revealInList = (selector) => {
    const go = () => listRef.current?.querySelector(selector)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (digest.showDigest) {
      digest.switchTab('segments');
      requestAnimationFrame(go);
    } else {
      go();
    }
  };
  // Hidden text joins the paragraphs to translate: one, or all of it.
  const translateHidden = useCallback((segmentId = null) => {
    setSegments((prev) => prev.map((s) => (isWithheld(s) && (segmentId === null || s.id === segmentId) ? showHidden(s) : s)));
  }, []);

  const scrollToSegment = (segmentId) => revealInList(`[data-segment-id="${segmentId}"]`);
  const search = useDocumentSearch(segments, scrollToSegment);
  useVisibleHotkey(
    rootRef,
    (e) => (e.ctrlKey || e.metaKey) && e.key === 'f',
    (e) => {
      if (!doc) return;
      e.preventDefault();
      search.toggle();
    }
  );

  // Seeded from settings once per mount.
  const { setConcurrency } = run;
  useEffect(() => {
    let alive = true;
    readDocumentSettings().then((settings) => {
      if (!alive) return;
      setConcurrency(settings.concurrency);
      setDisplayStyle(settings.displayStyle);
    });
    return () => { alive = false; };
  }, [setConcurrency]);

  // ===== Opening and closing =====
  // Lets go of the open document: its run, notes, summary and glossary fixes
  // are all keyed by paragraph ids the next document reuses.
  const leaveDocument = () => {
    docTokenRef.current += 1;
    run.reset();
    notes.reset();
    digest.close();
    terms.reset();
    setPreviewTarget(null);
  };

  const clearDocument = () => {
    leaveDocument();
    progress.close();
    search.close();
    sourceRef.current = { file: null, password: null };
    setDoc(null);
    setSegments([]);
    setOutline([]);
  };

  const sayLoaded = (result) => {
    if (result.warning === 'scanned_no_ocr') {
      notify?.(t('documentTranslator.notify.scannedNoOcr'), 'warning');
      return;
    }
    const count = result.segments.length;
    const message = result.pageCount
      ? t('documentTranslator.notify.fileLoadedWithPages', { count, pages: result.pageCount })
      : t('documentTranslator.notify.fileLoaded', { count });
    notify?.(message + (result.usedOcr ? ' (OCR)' : ''), 'success');
    if (result.isPdf) setTimeout(() => notify?.(t('documentTranslator.notify.pdfHint'), 'info'), 1500);
  };

  const loadFile = async (file, password = null) => {
    logger.debug('Loading file:', file.name, file.type, file.size);
    setIsLoading(true);
    try {
      const settings = await readDocumentSettings();
      // Layout analysis runs only with the model installed and GPU on.
      const layout = /\.pdf$/i.test(file.name)
        ? await Promise.resolve(window.electron?.ocr?.layoutStatus?.()).catch(() => null)
        : null;
      const result = await parseDocument(file, {
        maxCharsPerSegment: settings.maxCharsPerSegment,
        password,
        filters: { ...settings.filters, targetLang },
        // Scanned pages are read in the main-process stack.
        ocrRecognize: (image) => Promise.resolve(translationService.ocr.recognize(image))
          .catch(() => ({ success: false, error: 'OCR unavailable' })),
        // Text layers are compared with their pages on this machine only.
        readLocally: (image) => translationService.ocr.recognize(image, { engine: 'rapid-ocr' }),
        detectLanguages: (texts, lang) => translationService.detectLanguages(texts, lang),
        layoutAnalyze: layout?.usable ? (image) => window.electron.ocr.analyzeLayout(image) : undefined,
        onProgress: setParseProgress,
      });

      if (result.needPassword) {
        setLockedFile(file);
        if (password) notify?.(t('documentTranslator.password.wrongPassword'), 'error');
        return;
      }
      if (!result.success) {
        notify?.(result.error || t('documentTranslator.notify.parseFailed'), 'error');
        return;
      }

      const saved = await savedProgressOf(file, result.segments);
      leaveDocument();
      // Nothing translated in secure mode outlives its document.
      if (progress.open(file, saved)) run.cacheRef.current.clear();
      sourceRef.current = { file, password };
      setLockedFile(null);
      setDoc({
        filename: result.filename,
        format: result.format,
        formatName: result.formatName,
        stats: result.stats,
      });
      setSegments(result.segments);
      setOutline(result.outline || []);
      sayLoaded(result);
    } catch (error) {
      if (error?.code === 'UNSUPPORTED_FORMAT') logger.warn(`Rejected ${file?.name}: ${error.message}`);
      else logger.error(`Load failed: ${file?.name || 'unknown file'}`, error);
      notify?.(error.message, 'error');
    } finally {
      setIsLoading(false);
      setParseProgress(null);
    }
  };

  // "Open with T-Translate" hand-off from MainWindow: loads like a picked
  // file. Keyed on externalFile alone (docs/design/renderer.md §5).
  const externalFileRef = useRef(null);
  useEffect(() => {
    if (!externalFile || externalFileRef.current === externalFile) return;
    externalFileRef.current = externalFile;
    loadFile(externalFile);
    onExternalFileConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalFile]);

  const restoreProgress = () => {
    const { segs, notes: savedNotes, digest: savedDigest, digestWhole } = progress.offer;
    const textById = new Map(segs.map((s) => [s.id, s.t]));
    run.restore(textById);
    notes.seed(savedNotes);
    digest.restore(savedDigest, digestWhole);
    progress.accept();
    const count = textById.size;
    const restoredNotes = Object.keys(savedNotes || {}).length;
    notify?.(
      restoredNotes > 0
        ? t('documentTranslator.notify.progressRestoredNotes', { count, notes: restoredNotes })
        : t('documentTranslator.notify.progressRestored', { count }),
      'success'
    );
  };

  // Resolves to whether a file was written.
  const handleExport = async (type) => {
    if (!segments.length) return false;
    try {
      const saved = await exportDocument(type, { segments, filename: doc?.filename, t });
      if (saved) notify?.(t('documentTranslator.notify.exportSuccess'), 'success');
      return saved;
    } catch (error) {
      logger.error('Export error:', error);
      notify?.(t('documentTranslator.notify.exportFailed', { error: error.message }), 'error');
      return false;
    }
  };

  const copyText = (text, message) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    notify?.(message, 'success');
  };

  const clearCache = () => {
    run.cacheRef.current.clear();
    notify?.(t('documentTranslator.notify.cacheCleared'), 'success');
  };

  const offerNotes = Object.keys(progress.offer?.notes || {}).length;

  return (
    <div className="document-translator" ref={rootRef}>
      {/* Header */}
      <div className="dt-header">
        <div className="dt-title">
          <FileText size={20} />
          <span>{t('documentTranslator.title')}</span>
        </div>

        {/* Language selectors */}
        <div className="dt-lang-selector">
          <LanguagePicker
            value={sourceLang}
            options={allLanguages}
            onChange={setSourceLang}
            recent={languagePicker.recent}
            lastLetter={languagePicker.lastLetter}
            letterLang={languagePicker.letterLang}
            onBrowse={recordLanguageBrowse}
            customCodes={customCodes}
            size="compact"
            disabled={run.isTranslating}
            title={t('documentTranslator.sourceLang')}
          />
          <span className="dt-lang-arrow">→</span>
          <LanguagePicker
            value={targetLang}
            options={targetLanguages}
            onChange={(code) => { setTargetLang(code); recordLanguageUse(code); }}
            recent={languagePicker.recent}
            lastLetter={languagePicker.lastLetter}
            letterLang={languagePicker.letterLang}
            onBrowse={recordLanguageBrowse}
            customCodes={customCodes}
            size="compact"
            disabled={run.isTranslating}
            title={t('documentTranslator.targetLang')}
          />
        </div>

        <div className="dt-actions">
          {doc && (
            <>
            <button
              className="dt-btn"
              onClick={clearDocument}
              title={t('documentTranslator.newDocument')}
              disabled={run.isTranslating}
            >
              <RotateCcw size={16} />
              <span>{t('documentTranslator.newDocument')}</span>
            </button>

            {/* Consolidate the explanations collected so far (two or more). */}
            {noteCount >= 2 && (
              <button
                className="dt-btn"
                onClick={digest.digestSoFar}
                disabled={digest.running}
                title={t('documentTranslator.digestHint', '把已讲解的段落整理成一份笔记')}
              >
                {digest.running ? <Loader size={16} className="spinning" /> : <ClipboardList size={16} />}
                <span>{t('aiActions.digest.name')} ({noteCount})</span>
              </button>
            )}

            {/* Explain every paragraph, then summarize those explanations. */}
            {canExplain && digest.explainable.length > 0 && (
              notes.batch ? (
                <button
                  className="dt-btn dt-batch-stop"
                  onClick={notes.stopBatch}
                  title={t('documentTranslator.summarizeAllStop')}
                >
                  <Loader size={16} className="spinning" />
                  <span>{notes.batch.done}/{notes.batch.total}</span>
                  <X size={14} />
                </button>
              ) : (
                <button
                  className="dt-btn"
                  onClick={() => digest.summarizeAll()}
                  disabled={digest.running}
                  title={t(capabilities.textLocal ? 'documentTranslator.summarizeSourceHint' : 'documentTranslator.summarizeAllHint')}
                >
                  {digest.running ? <Loader size={16} className="spinning" /> : <Sparkles size={16} />}
                  <span>{t('documentTranslator.summarizeAll')}</span>
                </button>
              )
            )}

            {/* Glossary consistency: offered whenever there are terms and
                something translated to check. */}
            {glossaryCount > 0 && stats.completed > 0 && (
              <button
                className="dt-btn"
                onClick={terms.check}
                title={t('documentTranslator.terms.hint')}
              >
                <BookMarked size={16} />
                <span>{t('documentTranslator.terms.check')}</span>
              </button>
            )}

            <button
              className={`dt-btn icon-only ${search.open ? 'active' : ''}`}
              onClick={search.open ? search.close : search.toggle}
              title={t('documentTranslator.search.title') + ' (Ctrl+F)'}
            >
              <Search size={16} />
            </button>

            <div className="style-selector">
              {DISPLAY_STYLES.map(style => (
                <button
                  key={style.id}
                  className={displayStyle === style.id ? 'active' : ''}
                  onClick={() => setDisplayStyle(style.id)}
                  title={t(style.name)}
                >
                  <style.icon size={15} />
                </button>
              ))}
            </div>

            <ExportMenu isSubtitle={segments[0]?.type === 'subtitle'} onExport={handleExport} />
            </>
          )}
        </div>
      </div>

      {search.open && doc && <SearchBar search={search} />}

      {/* Body */}
      <div className="dt-body">
        {!doc && <Dropzone isLoading={isLoading} parseProgress={parseProgress} onFile={loadFile} />}

        {doc && (
          <>
            {/* Progress restore banner */}
            {progress.offer && (
              <div className="dt-restore-banner">
                <div className="restore-info">
                  <RefreshCw size={16} />
                  <span>
                    {offerNotes > 0
                      ? t('documentTranslator.restore.foundWithNotes', { count: progress.offer.segs.length, notes: offerNotes })
                      : t('documentTranslator.restore.found', { count: progress.offer.segs.length })}
                  </span>
                </div>
                <div className="restore-actions">
                  <button className="restore-btn primary" onClick={restoreProgress}>{t('documentTranslator.restore.restore')}</button>
                  <button className="restore-btn secondary" onClick={progress.dismiss}>{t('documentTranslator.restore.dismiss')}</button>
                </div>
              </div>
            )}

            <HiddenNotice
              key={docTokenRef.current}
              segments={segments}
              onReveal={scrollToSegment}
              onTranslate={translateHidden}
            />

            {/* File info bar */}
            <div className="dt-file-info">
              <div className="file-details">
                <FileText size={18} />
                <span className="filename">{doc.filename}</span>
                <span className="format-badge">{t(`documentTranslator.formats.${doc.formatName}`, doc.formatName)}</span>
                <span
                  className="stats clickable"
                  onClick={() => setShowStats(!showStats)}
                  title={t('documentTranslator.stats.title')}
                >
                  {stats.total} {t('documentTranslator.stats.totalSegments')} · {doc.stats?.totalChars?.toLocaleString() || 0} {t('documentTranslator.stats.totalChars')} · ~{stats.totalTokens.toLocaleString()} tokens
                </span>
              </div>
            </div>

            {/* Progress bar */}
            <div className="dt-progress">
              <div className="progress-bar">
                <div
                  className="progress-fill"
                  style={{ width: `${stats.progress}%` }}
                />
              </div>
              <div className="progress-stats">
                <span className="progress-percent">{stats.progress}%</span>
                <span className="progress-detail">
                  {t('documentTranslator.progress.completed')} {stats.completed}/{stats.total - stats.skipped}
                  {stats.skipped > 0 && <span> · {t('documentTranslator.progress.skipped')} {stats.skipped}</span>}
                  {stats.failed > 0 && <span className="failed"> · {t('documentTranslator.progress.failed')} {stats.failed}</span>}
                  {stats.cacheHits > 0 && <span className="cache-hits"> · {t('documentTranslator.progress.cached')} {stats.cacheHits}</span>}
                  {stats.edited > 0 && (
                    <button
                      className="edited-count edited-locate-btn"
                      onClick={() => revealInList('.segment-item.edited')}
                      title={t('documentTranslator.progress.editedHint')}
                    >
                       · {t('documentTranslator.progress.edited')} {stats.edited}
                    </button>
                  )}
                </span>
                {run.isTranslating && (
                  <span className="elapsed-time">
                    <Clock size={12} /> {formatElapsed(run.elapsedTime)}
                  </span>
                )}
              </div>
            </div>

            <div className="dt-main-content">
              {outline.length > 0 && <Outline items={outline} onNavigate={scrollToSegment} />}

              {/* Segment list: CSS content-visibility keeps rendering cheap */}
              <div
                className={`dt-segments ${outline.length > 0 ? 'with-outline' : ''}`}
                ref={listRef}
                onScroll={(e) => setShowScrollTop(e.target.scrollTop > 400)}
              >
                {digest.digest && (
                  <div className="dt-view-bar">
                    <div className="style-selector dt-view-tabs" role="tablist">
                      <button
                        role="tab"
                        aria-selected={!digest.showDigest}
                        className={digest.showDigest ? '' : 'active'}
                        onClick={() => digest.switchTab('segments')}
                      >
                        {t('documentTranslator.view.segments')}
                      </button>
                      <button
                        role="tab"
                        aria-selected={digest.showDigest}
                        className={digest.showDigest ? 'active' : ''}
                        onClick={() => digest.switchTab('digest')}
                      >
                        {t('documentTranslator.view.digest')}
                      </button>
                    </div>
                  </div>
                )}

                {digest.showDigest ? (
                  <DigestPage
                    digest={digest.digest}
                    wholeDoc={digest.wholeDoc}
                    paragraphCount={digest.explainable.length}
                    noteCount={noteCount}
                    skipped={digest.skipped}
                    busy={digest.running}
                    onKeepSkipped={() => digest.summarizeAll({ keepOrders: true })}
                    onCopy={(text) => copyText(text, t('translation.copied'))}
                    onClose={digest.close}
                  />
                ) : segments.map(segment => (
                  <SegmentItem
                    key={segment.id}
                    segment={segment}
                    displayStyle={displayStyle}
                    onRetry={run.retry}
                    onRetranslate={run.retranslate}
                    onEdit={run.edit}
                    onCopy={(text) => copyText(text, t('documentTranslator.notify.copied'))}
                    searchQuery={search.open ? search.query : ''}
                    onExplain={notes.explain}
                    termMarks={terms.marks[segment.id]}
                    onTermClick={(value, e) => terms.openPopover(segment.id, value, e)}
                    aiNote={notes.notes[segment.id]}
                    noteFolded={!!notes.folded[segment.id]}
                    aiRunning={notes.runningId === segment.id}
                    canExplain={canExplain}
                    onLocate={locateSegment}
                    onShowHidden={translateHidden}
                    t={t}
                  />
                ))}
              </div>

              {previewTarget && sourceRef.current.file && (
                <PagePreview
                  file={sourceRef.current.file}
                  password={sourceRef.current.password}
                  target={previewTarget}
                  onClose={() => setPreviewTarget(null)}
                />
              )}
            </div>

            <button
              className={`scroll-top-btn ${showScrollTop ? 'visible' : ''}`}
              onClick={() => listRef.current?.scrollTo({ top: 0, behavior: 'smooth' })}
              aria-hidden={!showScrollTop}
            >
              <ArrowUp size={18} />
            </button>

            {showStats && (
              <StatsPopup
                stats={stats}
                totalChars={doc.stats?.totalChars}
                elapsedTime={run.elapsedTime}
                cacheSize={run.cacheRef.current.size}
                onClearCache={clearCache}
                onClose={() => setShowStats(false)}
              />
            )}
          </>
        )}
      </div>

      {doc && <RunControls run={run} stats={stats} />}

      <Leaving>
        {lockedFile && (
          <PasswordModal
            filename={lockedFile.name}
            onSubmit={(password) => loadFile(lockedFile, password)}
            onCancel={() => setLockedFile(null)}
          />
        )}
      </Leaving>
      <Leaving>
        {terms.report && (
          <TermReport fixable={terms.report.fixable} onApply={terms.apply} onClose={terms.closeReport} />
        )}
      </Leaving>
      {terms.popover && (
        <TermPopover at={terms.popover} onUndo={terms.undo} onClose={terms.closePopover} />
      )}

      {confirmDialog}
    </div>
  );
};

export default DocumentTranslator;
