import React, { useState, useCallback, useRef, useEffect, useLayoutEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FileText, Upload, X, Play, Pause, RotateCcw, Download,
  ChevronUp, ChevronDown, ChevronRight, AlertCircle, CheckCircle, Clock,
  Loader, ArrowUp, FileDown,
  SkipForward, RefreshCw, Zap, Lock, Key,
  Database, BookOpen, BarChart3,
  Edit3, Check, Copy, Search, Rows2, Columns2, ClipboardList, Sparkles, BookMarked, Crosshair,
  ChevronsLeft, ChevronsRight
} from 'lucide-react';
import createLogger from '../../core/logger.js';
import {
  parseDocument,
  exportBilingual,
  exportTranslatedOnly,
  exportSRT,
  exportVTT,
  exportDOCX,
  exportPDFHTML,
  SUPPORTED_FORMATS,
} from '../../document/document-parser.js';
import translationService from '../../translation/stack-client.js';
import useTranslationStore from '../../stores/translation-store';
import { LANGUAGES, PRIVACY_MODES } from '../../config/constants.js';
import useVisibleHotkey from '../../core/use-visible-hotkey.js';
import LanguagePicker from '../shared/LanguagePicker.jsx';
import { useConfirm } from '../shared/ConfirmDialog.jsx';
import { scanDocumentTerms, renderWithReplacements } from '../../document/term-consistency.js';
import { PROGRESS_VERSION, segmentHash, noteHashes, matchSavedProgress } from '../../document/progress-guard.js';
import { digestNotes, sectionStartIds, LOCAL_BUDGET, ONLINE_BUDGET } from '../../document/digest-batches.js';
import PagePreview from './PagePreview.jsx';
import { notifyTaskDone } from '../../core/system-notify.js';
import HighlightText from '../shared/HighlightText.jsx';
import AiBadge from '../shared/AiBadge.jsx';
import useAiActions from '../../ai/use-ai-actions.js';
import useSegmentNotes from '../../ai/use-segment-notes.js';
import { runAiAction } from '../../ai/ai-action-runner.js';
import { getAiAction, DOCUMENT_SUMMARY } from '../../config/ai-actions.js';
import { mergeLanguages, customCodesOf } from '../../config/custom-languages.js';
import './styles.css';

// Segment status
const STATUS = {
  PENDING: 'pending',
  TRANSLATING: 'translating',
  COMPLETED: 'completed',
  ERROR: 'error',
  SKIPPED: 'skipped',
};

// Settings are read at action time (mount / parse / translate), not
// subscribed. Design notes: docs/design/renderer.md §5.
const DOC_SETTINGS_DEFAULTS = {
  maxCharsPerSegment: 800,
  concurrency: 2,
  displayStyle: 'below',
  filters: { skipShort: true, minLength: 10, skipNumbers: true, skipCode: true, skipTargetLang: true },
};

async function readDocumentSettings() {
  let saved = null;
  try {
    if (window.electron?.store) {
      saved = await window.electron.store.get('settings.document');
    } else {
      saved = JSON.parse(localStorage.getItem('settings') || '{}')?.document;
    }
  } catch { /* fall back to defaults */ }

  const clampInt = (value, min, max, fallback) =>
    Number.isFinite(value) ? Math.min(Math.max(Math.round(value), min), max) : fallback;

  return {
    maxCharsPerSegment: clampInt(saved?.maxCharsPerSegment, 200, 2000, DOC_SETTINGS_DEFAULTS.maxCharsPerSegment),
    concurrency: clampInt(saved?.concurrency, 1, 6, DOC_SETTINGS_DEFAULTS.concurrency),
    displayStyle: ['below', 'side-by-side'].includes(saved?.displayStyle)
      ? saved.displayStyle
      : DOC_SETTINGS_DEFAULTS.displayStyle,
    filters: { ...DOC_SETTINGS_DEFAULTS.filters, ...(saved?.filters || {}) },
  };
}

// Progress persistence
const PROGRESS_KEY = 'dt_progress_';
const PROGRESS_TTL_MS = 7 * 86400000;

function getFileFingerprint(file) {
  return `${file.name}_${file.size}_${file.lastModified}`;
}

function saveProgress(fp, segments, sLang, tLang, notes, digest, digestWhole) {
  try {
    const data = { v: PROGRESS_VERSION, ts: Date.now(), sLang, tLang,
      segs: segments.filter(s => s.status === STATUS.COMPLETED)
        .map(s => ({ id: s.id, t: s.translated, h: segmentHash(s.original || '') }))
    };
    // Explanations ride the same blob.
    if (notes && Object.keys(notes).length) {
      data.notes = notes;
      data.nh = noteHashes(segments, notes);
    }
    if (digest) {
      data.digest = digest;
      data.digestWhole = !!digestWhole;
    }
    localStorage.setItem(PROGRESS_KEY + fp, JSON.stringify(data));
  } catch { /* localStorage full */ }
}

function loadProgress(fp) {
  try {
    const raw = localStorage.getItem(PROGRESS_KEY + fp);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (data.v !== PROGRESS_VERSION || Date.now() - data.ts > PROGRESS_TTL_MS) {
      localStorage.removeItem(PROGRESS_KEY + fp);
      return null;
    }
    return data;
  } catch { return null; }
}

// Expired progress blobs are cleaned once per mount (loadProgress only
// cleans the file being re-opened).
function sweepExpiredProgress() {
  try {
    const now = Date.now();
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (!key?.startsWith(PROGRESS_KEY)) continue;
      try {
        const { ts, v } = JSON.parse(localStorage.getItem(key));
        if (!ts || now - ts > PROGRESS_TTL_MS || v !== PROGRESS_VERSION) localStorage.removeItem(key);
      } catch {
        localStorage.removeItem(key);
      }
    }
  } catch { /* localStorage unavailable */ }
}

// Whether the outline sits collapsed to its rail; a per-machine view choice.
const OUTLINE_COLLAPSED_KEY = 'documentOutlineCollapsed';
function readOutlineCollapsed() {
  try { return localStorage.getItem(OUTLINE_COLLAPSED_KEY) === '1'; } catch { return false; }
}
function writeOutlineCollapsed(value) {
  try { localStorage.setItem(OUTLINE_COLLAPSED_KEY, value ? '1' : '0'); } catch { /* localStorage unavailable */ }
}
// Hover delays for the floating outline: a pointer passing over the rail
// does not open it, and moving from the rail onto it does not close it.
const OUTLINE_OPEN_DELAY_MS = 200;
const OUTLINE_CLOSE_DELAY_MS = 250;

// Placeholder bars shown while a segment translates, sized by its source.
const skeletonLines = (text = '') => (text.length < 40 ? 1 : text.length < 160 ? 2 : 3);

const SegmentItem = React.memo(({ segment, displayStyle, onRetry, onRetranslate, onEdit, onCopy, searchQuery, termMarks, onTermClick, t,
  onExplain, aiNote, noteFolded, aiRunning, canExplain, onLocate }) => {
  const [isEditing, setIsEditing] = useState(false);
  const [editText, setEditText] = useState('');
  const editRef = useRef(null);

  const statusIcon = {
    [STATUS.PENDING]: <Clock size={14} className="status-icon pending" />,
    [STATUS.TRANSLATING]: <Loader size={14} className="status-icon translating" />,
    [STATUS.COMPLETED]: <CheckCircle size={14} className="status-icon completed" />,
    [STATUS.ERROR]: <AlertCircle size={14} className="status-icon error" />,
    [STATUS.SKIPPED]: <SkipForward size={14} className="status-icon skipped" />,
  };

  const isSubtitle = segment.type === 'subtitle';

  const startEdit = () => {
    setEditText(segment.translated || '');
    setIsEditing(true);
    setTimeout(() => editRef.current?.focus(), 50);
  };
  const saveEdit = () => {
    if (editText.trim() !== (segment.translated || '')) onEdit(segment.id, editText.trim());
    setIsEditing(false);
  };
  const cancelEdit = () => { setIsEditing(false); setEditText(''); };

  return (
    <div 
      className={`segment-item ${segment.status} ${displayStyle} ${segment.edited ? 'edited' : ''}`}
      data-segment-id={segment.id}
    >
      {/* index + status */}
      <div className="segment-header">
        <span className="segment-index">#{segment.id + 1}</span>
        {statusIcon[segment.status]}
        {segment.edited && <span className="edited-badge" title={t('documentTranslator.segment.edited')}><Edit3 size={11} /></span>}
        {segment.status === STATUS.SKIPPED && segment.filterReason && (
          <span className="skip-reason">{segment.filterReason}</span>
        )}
        {isSubtitle && <span className="timecode">{segment.timecode}</span>}
        
        {/* per-segment actions */}
        <div className="segment-actions">
          {segment.status === STATUS.ERROR && (
            <button className="seg-btn" onClick={() => onRetry(segment.id)} title={t('documentTranslator.actions.retry')}>
              <RotateCcw size={12} />
            </button>
          )}
          {segment.status === STATUS.COMPLETED && (
            <>
              <button className="seg-btn" onClick={() => onRetranslate(segment.id)} title={t('documentTranslator.segment.retranslate')}>
                <RefreshCw size={12} />
              </button>
              <button className="seg-btn" onClick={startEdit} title={t('documentTranslator.segment.edit')}>
                <Edit3 size={12} />
              </button>
              <button className="seg-btn" onClick={() => onCopy(segment.translated)} title={t('documentTranslator.segment.copy')}>
                <Copy size={12} />
              </button>

            </>
          )}
          {/* Outside the status branches: an explanation is built from the
              source paragraph. */}
          {canExplain && segment.status !== STATUS.SKIPPED && (
            <button
              className={`seg-btn ${aiNote && !noteFolded ? 'has-note' : ''}`}
              onClick={() => onExplain(segment)}
              disabled={aiRunning}
              title={t('documentTranslator.segment.explain', '讲解这一段')}
            >
              {aiRunning ? <Loader size={12} className="spinning" /> : <AiBadge size={12} />}
            </button>
          )}
          {onLocate && segment.loc?.length > 0 && (
            <button className="seg-btn" onClick={() => onLocate(segment)} title={t('documentTranslator.segment.locate')}>
              <Crosshair size={12} />
            </button>
          )}
        </div>
      </div>

      {/* source */}
      <div className="segment-original">
        <HighlightText
          text={segment.original}
          search={searchQuery}
          terms={termMarks?.sources}
          onTermClick={onTermClick}
        />
      </div>

      {/* translation */}
      {segment.status !== STATUS.SKIPPED && (
        <div className={`segment-translated ${segment.status}`}>
          {segment.status === STATUS.TRANSLATING && (
            <span className="translating-skeleton" role="status" aria-label={t('documentTranslator.status.translating')}>
              {Array.from({ length: skeletonLines(segment.original) }, (_, i) => <span key={i} />)}
            </span>
          )}
          {segment.status === STATUS.COMPLETED && !isEditing && (
            <span onDoubleClick={startEdit} className="translated-text">
              <HighlightText
                text={segment.translated}
                search={searchQuery}
                terms={termMarks?.targets}
                onTermClick={onTermClick}
              />
            </span>
          )}
          {segment.status === STATUS.COMPLETED && isEditing && (
            <div className="edit-area">
              <textarea
                ref={editRef}
                value={editText}
                onChange={e => setEditText(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && e.ctrlKey) saveEdit(); if (e.key === 'Escape') cancelEdit(); }}
                className="edit-textarea"
                rows={Math.max(2, editText.split('\n').length)}
              />
              <div className="edit-actions">
                <button className="edit-btn save" onClick={saveEdit} title="Ctrl+Enter">
                  <Check size={12} /> {t('documentTranslator.segment.save')}
                </button>
                <button className="edit-btn cancel" onClick={cancelEdit} title="Esc">
                  <X size={12} /> {t('documentTranslator.segment.cancel')}
                </button>
              </div>
            </div>
          )}
          {segment.status === STATUS.ERROR && (
            <span className="error-hint">
              <AlertCircle size={14} /> {segment.error || t('documentTranslator.status.failed')}
            </span>
          )}
          {segment.status === STATUS.PENDING && (
            <span className="pending-hint">{t('documentTranslator.status.pending')}</span>
          )}
        </div>
      )}

      {/* Last, below the source and the translation. */}
      {aiNote && !noteFolded && (
        <div className="segment-ai-note">
          <div className="segment-ai-label">
            <AiBadge size={11} />
            {t('aiActions.explain.name')}
          </div>
          <div className="segment-ai-body">{aiNote}</div>
        </div>
      )}
    </div>
  );
});

const OutlineItem = ({ item, onNavigate, level = 0 }) => {
  const [expanded, setExpanded] = useState(true);
  const hasChildren = item.children && item.children.length > 0;
  
  return (
    <div className="outline-item" style={level > 0 ? { paddingLeft: 12, paddingRight: 0 } : undefined}>
      <div
        className="outline-item-header"
        onClick={() => onNavigate(item.segmentId)}
      >
        {hasChildren ? (
          <button
            className="outline-toggle"
            onClick={(e) => { e.stopPropagation(); setExpanded(!expanded); }}
          >
            {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
        ) : (
          <span className="outline-toggle-spacer" aria-hidden="true" />
        )}
        <span className={`outline-text level-${item.level}`}>
          {item.text}
        </span>
      </div>
      {hasChildren && expanded && (
        <div className="outline-children">
          {item.children.map((child, idx) => (
            <OutlineItem 
              key={idx} 
              item={child} 
              onNavigate={onNavigate}
              level={level + 1}
            />
          ))}
        </div>
      )}
    </div>
  );
};

const logger = createLogger('DocTranslator');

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

  // Source allows auto; target does not. Same catalogue as the main panel,
  // custom entries included.
  const allLanguages = useMemo(() => mergeLanguages(LANGUAGES, customLanguages), [customLanguages]);
  const targetLanguages = useMemo(() => allLanguages.filter(l => l.code !== 'auto'), [allLanguages]);
  const sourceLanguages = allLanguages;
  const customCodes = useMemo(() => customCodesOf(customLanguages), [customLanguages]);
  
  const DISPLAY_STYLES = useMemo(() => [
    { id: 'below', name: t('documentTranslator.displayStyles.below'), icon: Rows2 },
    { id: 'side-by-side', name: t('documentTranslator.displayStyles.sideBySide'), icon: Columns2 },
  ], [t]);
  
  // File state
  const [document, setDocument] = useState(null);
  const [segments, setSegments] = useState([]);

  const [isLoading, setIsLoading] = useState(false);
  // { page, total, ocr } during PDF parse — OCR pages are slow enough to need feedback.
  const [parseProgress, setParseProgress] = useState(null);
  
  // Fingerprint used to key progress in localStorage.
  const fileFingerprint = useRef(null);
  // Source file and the password that opened it, for the page preview.
  const sourceFileRef = useRef(null);
  const sourcePasswordRef = useRef(null);
  // Segment the page preview outlines; null keeps the preview closed.
  const [previewTarget, setPreviewTarget] = useState(null);
  const locateSegment = useCallback((segment) => {
    setPreviewTarget({ page: segment.loc[0].page, loc: segment.loc });
  }, []);

  // Outline navigation
  const [outline, setOutline] = useState([]);
  const [outlineCollapsed, setOutlineCollapsed] = useState(readOutlineCollapsed);
  const [outlineFloating, setOutlineFloating] = useState(false);
  const outlineHoverTimer = useRef(null);
  const toggleOutline = (collapsed) => {
    clearTimeout(outlineHoverTimer.current);
    setOutlineFloating(false);
    setOutlineCollapsed(collapsed);
    writeOutlineCollapsed(collapsed);
  };
  const hoverOutline = (open) => {
    clearTimeout(outlineHoverTimer.current);
    outlineHoverTimer.current = setTimeout(
      () => setOutlineFloating(open),
      open ? OUTLINE_OPEN_DELAY_MS : OUTLINE_CLOSE_DELAY_MS
    );
  };
  useEffect(() => () => clearTimeout(outlineHoverTimer.current), []);

  // In-memory translation memory for this session.
  const translationCache = useRef(new Map());
  
  // Translation lifecycle flags
  const [isTranslating, setIsTranslating] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const pauseRef = useRef(false);
  const pausedAtRef = useRef(null);
  // The pool run in progress; each start gets its own object.
  const runRef = useRef({ stopped: true, docToken: 0 });
  // Which document the paragraphs on screen belong to. Async work notes it at
  // the start and drops its result once another document is open.
  const docTokenRef = useRef(0);

  // Paragraphs already sent finish and keep their result; no new ones start.
  const stopTranslation = useCallback(() => {
    runRef.current.stopped = true;
    pauseRef.current = false;
    pausedAtRef.current = null;
    setIsPaused(false);
    setIsTranslating(false);
  }, []);
  
  const [parallelMode, setParallelMode] = useState(true);
  // Wired to settings.document.concurrency in loadDocumentSettings below.
  const [concurrency, setConcurrency] = useState(2);
  const [useGlossary, setUseGlossary] = useState(true);
  
  const getGlossaryTerms = useTranslationStore(state => state.getGlossaryTerms);
  // Scalar selector: only the count decides whether the check is offered.
  const glossaryCount = useTranslationStore(
    state => state.favorites.filter(f => f.folderId === 'glossary').length
  );
  const translationMode = useTranslationStore(state => state.translationMode);

  // ===== AI actions on a document =====
  // Capability probe and availability filter from the shared hook; the notes
  // themselves live in use-segment-notes.
  const { capabilities, availableActions } = useAiActions('document', null);
  const noteError = useCallback(
    (error) => notify(error || t('aiActions.failed'), 'error'),
    [notify, t]
  );
  const {
    notes: aiNotes, folded: foldedNotes, runningId: aiRunningId, batch: aiBatch,
    explain: explainSegment, explainAll, stopBatch, seed: seedNotes, reset: resetNotes,
  } = useSegmentNotes({ capabilities, sourceLang, targetLang, onError: noteError });
  const [digest, setDigest] = useState(null);
  const [digestRunning, setDigestRunning] = useState(false);
  // True once the notes the digest was built from covered the whole document.
  const [digestWholeDoc, setDigestWholeDoc] = useState(false);
  // 'segments' | 'digest'; the summary tab only exists while there is one.
  const [listView, setListView] = useState('segments');
  const showDigest = listView === 'digest' && !!digest;
  // Each tab keeps its own scroll position in the shared list.
  const listScrollRef = useRef({ segments: 0, digest: 0 });
  const shownViewRef = useRef('segments');
  const switchListView = useCallback((view) => {
    if (listRef.current) listScrollRef.current[shownViewRef.current] = listRef.current.scrollTop;
    setListView(view);
  }, []);
  useLayoutEffect(() => {
    const view = showDigest ? 'digest' : 'segments';
    // A summary arriving or closing must not move the paragraphs.
    if (view === 'segments' && shownViewRef.current === 'segments') return;
    shownViewRef.current = view;
    if (listRef.current) listRef.current.scrollTop = listScrollRef.current[view];
  }, [showDigest, digest]);
  useEffect(() => {
    if (!digest) setListView('segments');
  }, [digest]);
  // Ref mirrors for the beforeunload flush.
  const aiNotesRef = useRef(aiNotes);
  useEffect(() => { aiNotesRef.current = aiNotes; }, [aiNotes]);
  const digestRef = useRef({ content: null, whole: false });
  useEffect(() => {
    digestRef.current = { content: digest, whole: digestWholeDoc };
  }, [digest, digestWholeDoc]);

  // The document surface has no understanding switch; it opts in itself.
  const documentActions = useMemo(
    () => availableActions({ understandMode: true, text: 'x' }),
    [availableActions]
  );
  const canExplain = documentActions.some((a) => a.id === 'explain');
  const noteCount = Object.keys(aiNotes).length;

  // Paragraphs an explanation could be built from (skipped ones excluded).
  const explainable = useMemo(
    () => segments.filter((s) => s.status !== STATUS.SKIPPED && String(s.original || '').trim()),
    [segments]
  );

  // One summary over texts keyed by segment id, in document order; shown on
  // the summary tab once done.
  const runSummary = useCallback(async (action, textById, wholeDoc) => {
    if (!action || digestRunning) return false;
    const sectionStarts = sectionStartIds(outline);
    const items = segments
      .filter((seg) => textById[seg.id])
      .map((seg) => ({ text: textById[seg.id], sectionStart: sectionStarts.has(seg.id) }));
    if (!items.length) return false;

    const docToken = docTokenRef.current;
    setDigestRunning(true);
    try {
      const stagePrompts = { whole: action.prompts, ...action.stagePrompts };
      const run = (stage, sourceText) => runAiAction({ ...action, prompts: stagePrompts[stage] }, {
        sourceText,
        sourceLanguage: sourceLang,
        targetLanguage: targetLang,
        capabilities,
      });
      const result = await digestNotes(items, {
        budget: capabilities.textLocal ? LOCAL_BUDGET : ONLINE_BUDGET,
        run,
      });
      if (docToken !== docTokenRef.current) return false;
      if (result.success) {
        setDigest(result.content);
        setDigestWholeDoc(wholeDoc);
        switchListView('digest');
        listScrollRef.current.digest = 0;
        return true;
      }
      notify(result.error || t('aiActions.failed'), 'error');
      return false;
    } finally {
      setDigestRunning(false);
    }
  }, [digestRunning, segments, outline, sourceLang, targetLang, capabilities, notify, t, switchListView]);

  // notesOverride: the batch pass hands its own result in.
  const runDigest = useCallback(
    (wholeDoc = false, notesOverride = null) => runSummary(getAiAction('digest'), notesOverride || aiNotes, wholeDoc),
    [runSummary, aiNotes]
  );

  // A local model summarizes the original paragraphs directly; others explain
  // every paragraph first, then summarize those explanations.
  const summarizeDocument = useCallback(async () => {
    if (capabilities.textLocal) {
      const originals = Object.fromEntries(explainable.map((s) => [s.id, s.original]));
      if (await runSummary(DOCUMENT_SUMMARY, originals, true)) {
        notifyTaskDone(
          t('documentTranslator.sysNotify.summaryDoneTitle'),
          t('documentTranslator.sysNotify.summaryDoneBody', { name: document?.filename || '' }),
          onActivate
        );
      }
      return;
    }

    const docToken = docTokenRef.current;
    const todo = explainable.filter((s) => !aiNotes[s.id]).length;
    if (todo > 0) {
      const ok = await confirm(
        t('documentTranslator.summarizeAllConfirm', { count: todo }),
        { danger: false }
      );
      if (!ok || docToken !== docTokenRef.current) return;
    }

    const outcome = await explainAll(explainable, { concurrency });
    if (!outcome) return;

    const covered = explainable.filter((s) => outcome.notes[s.id]).length;
    if (covered === 0) return;
    if (covered < explainable.length) {
      notify(t('documentTranslator.summarizeAllPartial', {
        done: covered, total: explainable.length,
      }), 'warning');
    }

    const digestOk = await runDigest(covered === explainable.length, outcome.notes);
    if (digestOk) {
      notifyTaskDone(
        t('documentTranslator.sysNotify.summaryDoneTitle'),
        t('documentTranslator.sysNotify.summaryDoneBody', { name: document?.filename || '' }),
        onActivate
      );
    }
  }, [capabilities.textLocal, explainable, aiNotes, runSummary, explainAll, concurrency, confirm, runDigest, notify, t, document, onActivate]);

  // ===== Glossary consistency (document/term-consistency.js) =====
  // `fixes` survives the modal closing: the marks in the paragraphs need
  // their before-text to undo.
  const [termModal, setTermModal] = useState(null);
  const [termFixes, setTermFixes] = useState([]);
  const [undoneTerms, setUndoneTerms] = useState(() => new Set());
  const [termPopover, setTermPopover] = useState(null);

  const runTermCheck = useCallback(() => {
    const report = scanDocumentTerms(segments, getGlossaryTerms(targetLang));
    if (!report.fixable.length) {
      notify?.(t('documentTranslator.terms.allConsistent'), 'success');
      return;
    }
    setTermModal(report);
  }, [segments, getGlossaryTerms, targetLang, notify, t]);

  const applyTermFixes = useCallback(() => {
    const fixes = termModal?.fixable || [];
    if (!fixes.length) return;
    const byId = new Map(fixes.map((f) => [f.segmentId, f]));

    setSegments((prev) => prev.map((seg) => {
      const fix = byId.get(seg.id);
      return fix ? { ...seg, translated: renderWithReplacements(fix.before, fix.replacements, () => true) } : seg;
    }));
    setTermFixes(fixes);
    setUndoneTerms(new Set());
    setTermModal(null);
    notify?.(t('documentTranslator.terms.applied', {
      count: fixes.reduce((n, f) => n + f.replacements.length, 0),
    }), 'success');
  }, [termModal, notify, t]);

  // Undo one substitution: the paragraph is rebuilt from its untouched text
  // with the remaining terms re-applied.
  const undoOneTerm = useCallback((segmentId, from) => {
    const fix = termFixes.find((f) => f.segmentId === segmentId);
    if (!fix) return;
    const nextUndone = new Set(undoneTerms);
    nextUndone.add(`${segmentId}|${from}`);

    setSegments((prev) => prev.map((seg) => (
      seg.id === segmentId
        ? { ...seg, translated: renderWithReplacements(fix.before, fix.replacements, (f) => !nextUndone.has(`${segmentId}|${f}`)) }
        : seg
    )));
    setUndoneTerms(nextUndone);
    setTermPopover(null);
  }, [termFixes, undoneTerms]);

  // segmentId -> what to mark and what each mark stands for, on both sides.
  const termMarks = useMemo(() => {
    if (!termFixes.length) return null;
    const map = {};
    for (const fix of termFixes) {
      const active = fix.replacements.filter((r) => !undoneTerms.has(`${fix.segmentId}|${r.from}`));
      if (!active.length) continue;
      map[fix.segmentId] = {
        sources: active.map((r) => r.from),
        targets: active.map((r) => r.to),
        pairs: active,
      };
    }
    return map;
  }, [termFixes, undoneTerms]);

  const openTermPopover = useCallback((segmentId, value, event) => {
    const marks = termMarks?.[segmentId];
    const pair = marks?.pairs.find(
      (p) => p.from.toLowerCase() === value.toLowerCase() || p.to.toLowerCase() === value.toLowerCase()
    );
    if (!pair) return;
    const rect = event.currentTarget.getBoundingClientRect();
    setTermPopover({ segmentId, from: pair.from, to: pair.to, x: rect.left, y: rect.bottom + 6 });
  }, [termMarks]);

  // privacyMode / useCache are injected by the main-process facade;
  // translationMode stays for the OCR allowlist below.
  const buildTranslateOptions = () => ({
    glossaryTerms: useGlossary ? getGlossaryTerms(targetLang) : [],
  });

  // The paragraph before this one, as context for a model that reads it.
  const contextFor = (segment) => {
    const i = segments.findIndex((s) => s.id === segment.id);
    const prev = i > 0 ? segments[i - 1].original : '';
    return prev ? [prev] : [];
  };
  
  const [startTime, setStartTime] = useState(null);
  const [elapsedTime, setElapsedTime] = useState(0);
  
  // UI state
  const [displayStyle, setDisplayStyle] = useState('below');
  const [showExport, setShowExport] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  
  // Search: -1 in matchIndex means "not yet positioned"; matchIds is derived
  // from query + segments below.
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMatchIndex, setSearchMatchIndex] = useState(-1);
  
  // Progress restore prompt
  const [pendingRestore, setPendingRestore] = useState(null);
  
  // Password modal
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [pendingFile, setPendingFile] = useState(null);
  const [password, setPassword] = useState('');
  
  // Seeded from settings once per mount; re-read in loadFile / startTranslation.
  useEffect(() => {
    let alive = true;
    readDocumentSettings().then((ds) => {
      if (!alive) return;
      setConcurrency(ds.concurrency);
      setDisplayStyle(ds.displayStyle);
    });
    return () => { alive = false; };
  }, []);

  // Drop-zone refs
  const dropZoneRef = useRef(null);
  const fileInputRef = useRef(null);
  const [isDragOver, setIsDragOver] = useState(false);
  
  // Root + segment list refs (root drives the hidden-tab visibility check)
  const rootRef = useRef(null);
  const listRef = useRef(null);
  
  // Stats
  const stats = useMemo(() => {
    const total = segments.length;
    const completed = segments.filter(s => s.status === STATUS.COMPLETED).length;
    const failed = segments.filter(s => s.status === STATUS.ERROR).length;
    const skipped = segments.filter(s => s.status === STATUS.SKIPPED).length;
    const pending = segments.filter(s => s.status === STATUS.PENDING).length;
    const translating = segments.filter(s => s.status === STATUS.TRANSLATING).length;
    const totalTokens = segments.reduce((sum, s) => sum + (s.tokens || 0), 0);
    const usedTokens = segments
      .filter(s => s.status === STATUS.COMPLETED)
      .reduce((sum, s) => sum + (s.tokens || 0), 0);
    const cacheHits = segments.filter(s => s.fromCache).length;
    const edited = segments.filter(s => s.edited).length;
    const translatable = total - skipped;
    const progress = translatable > 0 ? Math.round((completed / translatable) * 100) : 0;
    
    return { 
      total, completed, failed, skipped, pending, translating,
      totalTokens, usedTokens, cacheHits, edited, progress 
    };
  }, [segments]);

  // Timer effect
  useEffect(() => {
    let timer;
    if (isTranslating && startTime && !isPaused) {
      timer = setInterval(() => {
        setElapsedTime(Date.now() - startTime);
      }, 1000);
    }
    return () => clearInterval(timer);
  }, [isTranslating, startTime, isPaused]);

  // Recomputes ids without touching searchMatchIndex.
  const searchMatchIds = useMemo(() => {
    if (!searchQuery) return [];
    const query = searchQuery.toLowerCase();
    return segments
      .filter(s => s.status === STATUS.COMPLETED && s.translated && s.translated.toLowerCase().includes(query))
      .map(s => s.id);
  }, [searchQuery, segments]);
  const searchMatchCount = searchMatchIds.length;

  // Reset the cursor only when the query itself changes.
  useEffect(() => {
    setSearchMatchIndex(-1);
  }, [searchQuery]);

  // Latest segments for synchronous handlers (beforeunload).
  const segmentsRef = useRef(segments);
  useEffect(() => { segmentsRef.current = segments; }, [segments]);

  // Persist progress as it accumulates (throttled).
  const lastSaveRef = useRef(0);
  // True once this document session held output in secure mode; outlives
  // the mode.
  const secureTaintRef = useRef(false);
  useEffect(() => {
    if (!fileFingerprint.current) return;
    const hasNotes = Object.keys(aiNotes).length > 0 || !!digest;
    if (stats.completed === 0 && stats.edited === 0 && !hasNotes) return;
    if (translationMode === PRIVACY_MODES.SECURE) {
      secureTaintRef.current = true;
      return;
    }
    if (secureTaintRef.current) return;
    const now = Date.now();
    // Same throttle for notes.
    if ((isTranslating || aiBatch) && now - lastSaveRef.current < 3000) return;
    lastSaveRef.current = now;
    saveProgress(fileFingerprint.current, segments, sourceLang, targetLang, aiNotes, digest, digestWholeDoc);
  }, [stats.completed, stats.edited, isTranslating, segments, sourceLang, targetLang, aiNotes, digest, digestWholeDoc, aiBatch, translationMode]);

  // Synchronous flush of whatever completed.
  useEffect(() => {
    const flush = () => {
      if (translationMode === PRIVACY_MODES.SECURE || secureTaintRef.current) return;
      const hasWork = segmentsRef.current.some(s => s.status === STATUS.COMPLETED)
        || Object.keys(aiNotesRef.current).length > 0
        || !!digestRef.current.content;
      if (fileFingerprint.current && hasWork) {
        saveProgress(
          fileFingerprint.current, segmentsRef.current, sourceLang, targetLang,
          aiNotesRef.current, digestRef.current.content, digestRef.current.whole
        );
      }
    };
    window.addEventListener('beforeunload', flush);
    return () => window.removeEventListener('beforeunload', flush);
  }, [sourceLang, targetLang, translationMode]);

  // One-time cleanup of expired progress blobs.
  useEffect(() => { sweepExpiredProgress(); }, []);

  // Ctrl+F toggles in-document search (visibility-guarded).
  useVisibleHotkey(
    rootRef,
    (e) => (e.ctrlKey || e.metaKey) && e.key === 'f',
    (e) => {
      if (!document) return;
      e.preventDefault();
      setShowSearch(prev => !prev);
    }
  );

  // Format elapsed time
  const formatTime = (ms) => {
    const seconds = Math.floor(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    
    if (hours > 0) {
      return `${hours}:${String(minutes % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
    }
    return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
  };

  // Lets go of the open document: its run, notes, summary and glossary fixes
  // are all keyed by paragraph ids the next document reuses.
  const leaveDocument = useCallback(() => {
    docTokenRef.current += 1;
    stopTranslation();
    resetNotes();
    setDigest(null);
    setTermModal(null);
    setTermFixes([]);
    setUndoneTerms(new Set());
    setTermPopover(null);
  }, [stopTranslation, resetNotes]);

  // Drag-drop handlers
  const handleDragOver = useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(true);
  }, []);

  const handleDragLeave = useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
  }, []);

  // Load file
  const loadFile = useCallback(async (file, filePassword = null) => {
    logger.debug('Loading file:', file.name, file.type, file.size);
    setIsLoading(true);
    
    try {
      const docSettings = await readDocumentSettings();
      // Layout analysis runs only with the model installed and GPU on.
      const layout = /\.pdf$/i.test(file.name)
        ? await Promise.resolve(window.electron?.ocr?.layoutStatus?.()).catch(() => null)
        : null;
      const result = await parseDocument(file, {
        maxCharsPerSegment: docSettings.maxCharsPerSegment,
        password: filePassword,
        filters: {
          ...docSettings.filters,
          targetLang,
        },
        ocrRecognize: async (imageData) => {
          try {
            // Scanned-page OCR runs in the main-process stack.
            return await translationService.ocr.recognize(imageData);
          } catch {
            return { success: false, error: 'OCR unavailable' };
          }
        },
        detectLanguages: (texts, lang) => translationService.detectLanguages(texts, lang),
        layoutAnalyze: layout?.usable ? (image) => window.electron.ocr.analyzeLayout(image) : undefined,
        onProgress: setParseProgress,
      });
      
      logger.debug('parseDocument result:', result);
      
      if (result.success) {
        const fingerprint = getFileFingerprint(file);
        fileFingerprint.current = fingerprint;
        sourceFileRef.current = file;
        sourcePasswordRef.current = filePassword;
        setPreviewTarget(null);

        leaveDocument();
        setDocument({
          filename: result.filename,
          format: result.format,
          formatName: result.formatName,
          stats: result.stats,
          pageCount: result.pageCount,
        });
        setSegments(result.segments);
        setOutline(result.outline || []);
        // A fresh parse lifts the secure-mode taint and drops the in-memory
        // translation cache with it.
        if (secureTaintRef.current) {
          translationCache.current.clear();
          secureTaintRef.current = false;
        }
        setShowPasswordModal(false);
        setPendingFile(null);
        setPassword('');
        // Reset timer
        setStartTime(null);
        setElapsedTime(0);
        
        // Check for resumable progress (explanations alone count).
        const saved = matchSavedProgress(loadProgress(fingerprint), result.segments);
        const savedNoteCount = saved?.notes ? Object.keys(saved.notes).length : 0;
        if (saved && (saved.segs.length > 0 || savedNoteCount > 0 || saved.digest)
            && saved.sLang === sourceLang && saved.tLang === targetLang) {
          setPendingRestore(saved);
        } else {
          setPendingRestore(null);
        }
        
        // Notify user
        if (result.warning === 'scanned_no_ocr') {
          notify?.(t('documentTranslator.notify.scannedNoOcr'), 'warning');
        } else {
          const ocrNote = result.usedOcr ? ' (OCR)' : '';
          const message = result.pageCount
            ? t('documentTranslator.notify.fileLoadedWithPages', { count: result.segments.length, pages: result.pageCount }) + ocrNote
            : t('documentTranslator.notify.fileLoaded', { count: result.segments.length }) + ocrNote;
          notify?.(message, 'success');
          // PDF hint
          if (result.isPdf) {
            setTimeout(() => {
              notify?.(t('documentTranslator.notify.pdfHint'), 'info');
            }, 1500);
          }
        }
      } else if (result.needPassword) {
        // PDF requires a password — open the password modal.
        setPendingFile(file);
        setShowPasswordModal(true);
        setIsLoading(false);
        if (filePassword) {
          notify?.(t('documentTranslator.password.wrongPassword'), 'error');
        }
        return;
      } else {
        notify?.(result.error || t('documentTranslator.notify.parseFailed'), 'error');
      }
    } catch (error) {
      if (error?.code === 'UNSUPPORTED_FORMAT') {
        logger.warn(`Rejected ${file?.name}: ${error.message}`);
      } else {
        logger.error(`Load failed: ${file?.name || 'unknown file'}`, error);
      }
      notify?.(error.message, 'error');
    } finally {
      setIsLoading(false);
      setParseProgress(null);
    }
  }, [sourceLang, targetLang, translationMode, leaveDocument, notify, t]);

  // Submit password
  const handlePasswordSubmit = useCallback(async () => {
    if (!pendingFile || !password) return;
    await loadFile(pendingFile, password);
  }, [pendingFile, password, loadFile]);

  // Cancel password input
  const handlePasswordCancel = useCallback(() => {
    setShowPasswordModal(false);
    setPendingFile(null);
    setPassword('');
  }, []);

  // Drop file
  const handleDrop = useCallback(async (e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    
    logger.debug('File dropped:', e.dataTransfer.files);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      logger.debug('Loading dropped file:', file.name);
      await loadFile(file);
    }
  }, [loadFile]);

  // Pick file
  const handleFileSelect = useCallback(async (e) => {
    logger.debug('File selected:', e.target.files);
    const file = e.target.files?.[0];
    if (file) {
      logger.debug('Loading file:', file.name, file.type, file.size);
      await loadFile(file);
    }
    e.target.value = null;
  }, [loadFile]);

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

  // Start translation
  const startTranslation = async () => {
    if (isTranslating) return;
    
    setIsTranslating(true);
    setIsPaused(false);
    pauseRef.current = false;
    const run = { stopped: false, docToken: docTokenRef.current };
    runRef.current = run;
    setStartTime(Date.now());
    
    // Collect pending segments
    const pendingSegments = segments.filter(s => s.status === STATUS.PENDING || s.status === STATUS.ERROR);
    
    // Fill in any cached translations up front — saves a round trip.
    const toTranslate = [];
    for (const segment of pendingSegments) {
      const cacheKey = `${segment.original}|${sourceLang}|${targetLang}`;
      const cachedTranslation = translationCache.current.get(cacheKey);
      
      if (cachedTranslation) {
        // Cache hit
        setSegments(prev => prev.map(s => 
          s.id === segment.id ? { 
            ...s, 
            status: STATUS.COMPLETED, 
            translated: cachedTranslation,
            fromCache: true,
          } : s
        ));
      } else {
        toTranslate.push(segment);
      }
    }
    
    if (toTranslate.length === 0) {
      setIsTranslating(false);
      notify?.(t('documentTranslator.notify.translationCompleteFromCache'), 'success');
      notifyTaskDone(
        t('documentTranslator.sysNotify.translateDoneTitle'),
        t('documentTranslator.sysNotify.translateDoneBody', { name: document?.filename || '' }),
        onActivate
      );
      return;
    }
    
    // Re-read so a settings change applies to the next run without remount.
    const docSettings = await readDocumentSettings();
    setConcurrency(docSettings.concurrency);
    await translateWithPool(toTranslate, parallelMode ? docSettings.concurrency : 1, run);

    // Stopped: a newer run may own the state by now.
    if (run.stopped) return;
    setIsTranslating(false);
    notify?.(t('documentTranslator.notify.translationComplete'), 'success');
    notifyTaskDone(
      t('documentTranslator.sysNotify.translateDoneTitle'),
      t('documentTranslator.sysNotify.translateDoneBody', { name: document?.filename || '' }),
      onActivate
    );
  };

  // Worker pool over single-segment translation; each segment gets its own
  // success / error state.
  const translateWithPool = async (toTranslate, poolSize, run) => {
    let cursor = 0;
    const worker = async () => {
      for (;;) {
        while (pauseRef.current && !run.stopped) {
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        if (run.stopped) return;
        const index = cursor++;
        if (index >= toTranslate.length) return;
        await translateSingleSegment(toTranslate[index], run.docToken);
      }
    };
    await Promise.all(
      Array.from({ length: Math.max(1, poolSize) }, () => worker())
    );
  };

  // Updates one paragraph; false once the document it was for is gone.
  const patchSegment = (docToken, segmentId, patch) => {
    if (docToken !== docTokenRef.current) return false;
    setSegments(prev => prev.map(s => (s.id === segmentId ? { ...s, ...patch } : s)));
    return true;
  };

  const translateSingleSegment = async (segment, docToken) => {
    if (!patchSegment(docToken, segment.id, { status: STATUS.TRANSLATING })) return;

    try {
      const result = await translationService.translate(segment.original, {
        sourceLang,
        targetLang,
        ...buildTranslateOptions(),
        context: contextFor(segment),
      });

      const translated = result.success ? (result.text || result.translatedText || '') : '';
      if (!translated) {
        throw new Error(result.error || 'Empty translation result');
      }
      if (!patchSegment(docToken, segment.id, { status: STATUS.COMPLETED, translated })) return;
      const cacheKey = `${segment.original}|${sourceLang}|${targetLang}`;
      translationCache.current.set(cacheKey, translated);
    } catch (error) {
      patchSegment(docToken, segment.id, { status: STATUS.ERROR, error: error.message });
    }
  };

  // Pause / resume: resuming shifts the timer epoch by the paused span.
  const togglePause = () => {
    const next = !pauseRef.current;
    pauseRef.current = next;
    setIsPaused(next);
    if (next) {
      pausedAtRef.current = Date.now();
    } else if (pausedAtRef.current) {
      setStartTime(prev => prev + (Date.now() - pausedAtRef.current));
      pausedAtRef.current = null;
    }
  };

  // Retry one segment
  const retrySegment = async (segmentId) => {
    const segment = segments.find(s => s.id === segmentId);
    if (!segment) return;

    const docToken = docTokenRef.current;
    patchSegment(docToken, segmentId, { status: STATUS.TRANSLATING });
    
    try {
      const result = await translationService.translate(segment.original, {
        sourceLang,
        targetLang,
        ...buildTranslateOptions(),
        context: contextFor(segment),
      });

      if (!result.success) throw new Error(result.error);
      const translated = result.text || result.translatedText || '';
      if (!patchSegment(docToken, segmentId, { status: STATUS.COMPLETED, translated })) return;
      notify?.(t('documentTranslator.notify.retrySuccess'), 'success');
    } catch (error) {
      if (!patchSegment(docToken, segmentId, { status: STATUS.ERROR, error: error.message })) return;
      notify?.(t('documentTranslator.notify.retryFailed', { error: error.message }), 'error');
    }
  };

  // Retry all failed
  const retryAllFailed = async () => {
    const docToken = docTokenRef.current;
    const failedIds = segments.filter(s => s.status === STATUS.ERROR).map(s => s.id);
    for (const id of failedIds) {
      if (docToken !== docTokenRef.current) return;
      await retrySegment(id);
    }
  };

  // Re-translate a completed segment
  const retranslateSegment = async (segmentId) => {
    const segment = segments.find(s => s.id === segmentId);
    if (!segment || segment.status !== STATUS.COMPLETED) return;
    const cacheKey = `${segment.original}|${sourceLang}|${targetLang}`;
    translationCache.current.delete(cacheKey);
    const docToken = docTokenRef.current;
    patchSegment(docToken, segmentId, { status: STATUS.TRANSLATING, edited: false });
    try {
      const result = await translationService.translate(segment.original, { sourceLang, targetLang, ...buildTranslateOptions(), context: contextFor(segment) });
      if (result.success) {
        const translated = result.text || result.translatedText || '';
        if (!patchSegment(docToken, segmentId, { status: STATUS.COMPLETED, translated, edited: false })) return;
        translationCache.current.set(cacheKey, translated);
        notify?.(t('documentTranslator.notify.retranslateSuccess'), 'success');
      } else { throw new Error(result.error); }
    } catch (error) {
      if (!patchSegment(docToken, segmentId, { status: STATUS.ERROR, error: error.message })) return;
      notify?.(t('documentTranslator.notify.retryFailed', { error: error.message }), 'error');
    }
  };

  // Edit segment translation
  const editSegment = useCallback((segmentId, newText) => {
    setSegments(prev => prev.map(s => s.id === segmentId ? { ...s, translated: newText, edited: true } : s));
    const segment = segments.find(s => s.id === segmentId);
    if (segment) {
      const cacheKey = `${segment.original}|${sourceLang}|${targetLang}`;
      translationCache.current.set(cacheKey, newText);
    }
  }, [segments, sourceLang, targetLang]);

  // Copy translation
  const copySegmentText = useCallback((text) => {
    if (text) { navigator.clipboard.writeText(text); notify?.(t('documentTranslator.notify.copied'), 'success'); }
  }, [notify, t]);

  // Restore progress
  const restoreProgress = useCallback(() => {
    if (!pendingRestore) return;
    const restoredMap = new Map(pendingRestore.segs.map(s => [s.id, s.t]));
    setSegments(prev => prev.map(s => {
      const restored = restoredMap.get(s.id);
      if (restored) {
        const cacheKey = `${s.original}|${sourceLang}|${targetLang}`;
        translationCache.current.set(cacheKey, restored);
        return { ...s, status: STATUS.COMPLETED, translated: restored, fromCache: true };
      }
      return s;
    }));
    // Notes and digest come back with the translations.
    seedNotes(pendingRestore.notes);
    if (typeof pendingRestore.digest === 'string' && pendingRestore.digest && !digest) {
      setDigest(pendingRestore.digest);
      setDigestWholeDoc(!!pendingRestore.digestWhole);
    }
    const noteCount = pendingRestore.notes ? Object.keys(pendingRestore.notes).length : 0;
    setPendingRestore(null);
    notify?.(
      noteCount > 0
        ? t('documentTranslator.notify.progressRestoredNotes', { count: restoredMap.size, notes: noteCount })
        : t('documentTranslator.notify.progressRestored', { count: restoredMap.size }),
      'success'
    );
  }, [pendingRestore, sourceLang, targetLang, digest, seedNotes, notify, t]);

  // Dismiss the restore banner
  const dismissRestore = useCallback(() => {
    setPendingRestore(null);
    if (fileFingerprint.current) localStorage.removeItem(PROGRESS_KEY + fileFingerprint.current);
  }, []);

  const handleExport = async (type) => {
    if (segments.length === 0) return;
    
    let content = '';
    let filename = document?.filename?.replace(/\.[^.]+$/, '') || 'translated';
    let ext = 'txt';
    let filterName = 'Text';
    
    try {
      switch (type) {
        case 'bilingual-txt':
          content = exportBilingual(segments, { style: 'below' });
          filename += t('documentTranslator.fileSuffix.bilingual');
          filterName = 'Text';
          break;
        case 'bilingual-md':
          content = exportBilingual(segments, { style: 'below', format: 'md' });
          filename += t('documentTranslator.fileSuffix.bilingual');
          ext = 'md';
          filterName = 'Markdown';
          break;
        case 'translated-only':
          content = exportTranslatedOnly(segments);
          filename += t('documentTranslator.fileSuffix.translatedOnly');
          filterName = 'Text';
          break;
        case 'srt':
          content = exportSRT(segments);
          filename += '_translated';
          ext = 'srt';
          filterName = 'SRT Subtitle';
          break;
        case 'vtt':
          content = exportVTT(segments);
          filename += '_translated';
          ext = 'vtt';
          filterName = 'VTT Subtitle';
          break;
        case 'docx': {
          const blob = exportDOCX(segments, { 
            style: 'bilingual', 
            title: document?.filename || t('documentTranslator.defaultDocTitle')
          });
          content = await blob.text();
          filename += t('documentTranslator.fileSuffix.bilingual');
          ext = 'doc';
          filterName = 'Word Document';
          break;
        }
        case 'docx-translated': {
          const blob = exportDOCX(segments, { 
            style: 'translated-only', 
            title: document?.filename || t('documentTranslator.defaultDocTitle')
          });
          content = await blob.text();
          filename += t('documentTranslator.fileSuffix.translatedOnly');
          ext = 'doc';
          filterName = 'Word Document';
          break;
        }
        case 'pdf':
          content = exportPDFHTML(segments, {
            style: 'bilingual',
            title: document?.filename || t('documentTranslator.defaultDocTitle')
          });
          filename += t('documentTranslator.fileSuffix.bilingual');
          ext = 'html';
          filterName = 'HTML (Print to PDF)';
          break;
        case 'pdf-translated':
          content = exportPDFHTML(segments, {
            style: 'translated-only',
            title: document?.filename || t('documentTranslator.defaultDocTitle')
          });
          filename += t('documentTranslator.fileSuffix.translatedOnly');
          ext = 'html';
          filterName = 'HTML (Print to PDF)';
          break;
        default:
          return;
      }
      
      // Electron save dialog
      const saveFile = window.electron?.dialog?.saveFile;
      if (saveFile) {
        const result = await saveFile({
          defaultPath: `${filename}.${ext}`,
          filters: [
            { name: filterName, extensions: [ext] },
            { name: 'All Files', extensions: ['*'] },
          ],
          data: content,
          encoding: 'utf8',
        });
        
        if (result.success) {
          setShowExport(false);
          notify?.(t('documentTranslator.notify.exportSuccess'), 'success');
        } else if (!result.canceled) {
          throw new Error(result.error || 'Save failed');
        }
      } else {
        // Fallback: browser blob download (preload unavailable).
        const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = window.document.createElement('a');
        a.href = url;
        a.download = `${filename}.${ext}`;
        a.click();
        URL.revokeObjectURL(url);
        setShowExport(false);
        notify?.(t('documentTranslator.notify.exportSuccess'), 'success');
      }
    } catch (error) {
      logger.error('Export error:', error);
      notify?.(t('documentTranslator.notify.exportFailed', { error: error.message }), 'error');
    }
  };

  // Clear current document
  const clearDocument = () => {
    leaveDocument();
    setDocument(null);
    setSegments([]);
    setOutline([]);
    setStartTime(null);
    setElapsedTime(0);
    setPendingRestore(null);
    setShowSearch(false);
    setSearchQuery('');
    setPreviewTarget(null);
    sourceFileRef.current = null;
    
    fileFingerprint.current = null;
  };

  // Scroll handler — only used to toggle the scroll-to-top button.
  const lastScrollTopState = useRef(false);
  
  const handleScroll = useCallback((e) => {
    const scrollTop = e.target.scrollTop;
    const shouldShow = scrollTop > 400;
    
    if (shouldShow !== lastScrollTopState.current) {
      lastScrollTopState.current = shouldShow;
      setShowScrollTop(shouldShow);
    }
  }, []);

  // Scroll to top
  const scrollToTop = () => {
    listRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Scroll a segment node into view, leaving the summary tab first.
  const revealInList = (selector) => {
    const go = () => {
      const element = listRef.current?.querySelector(selector);
      if (element) element.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };
    if (showDigest) {
      switchListView('segments');
      requestAnimationFrame(go);
    } else {
      go();
    }
  };
  const scrollToSegment = (segmentId) => revealInList(`[data-segment-id="${segmentId}"]`);

  // Cycle through search matches. From the unpositioned (-1) state or any
  // out-of-bounds index, jump to the first (next) or last (prev) match.
  const navigateSearch = (direction) => {
    if (searchMatchIds.length === 0) return;
    const cur = searchMatchIndex;
    const unpositioned = cur < 0 || cur >= searchMatchIds.length;
    let nextIndex;
    if (unpositioned) {
      nextIndex = direction === 'next' ? 0 : searchMatchIds.length - 1;
    } else {
      nextIndex = direction === 'next'
        ? (cur + 1) % searchMatchIds.length
        : (cur - 1 + searchMatchIds.length) % searchMatchIds.length;
    }
    setSearchMatchIndex(nextIndex);
    scrollToSegment(searchMatchIds[nextIndex]);
  };

  // Clear in-memory translation cache
  const clearCache = () => {
    translationCache.current.clear();
    notify?.(t('documentTranslator.notify.cacheCleared'), 'success');
  };

  // Supported extensions, for the file picker hint
  const supportedExtensions = Object.keys(SUPPORTED_FORMATS)
    .map(ext => `.${ext}`)
    .join(', ');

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
            options={sourceLanguages}
            onChange={setSourceLang}
            recent={languagePicker.recent}
            lastLetter={languagePicker.lastLetter}
            letterLang={languagePicker.letterLang}
            onBrowse={recordLanguageBrowse}
            customCodes={customCodes}
            size="compact"
            disabled={isTranslating}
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
            disabled={isTranslating}
            title={t('documentTranslator.targetLang')}
          />
        </div>
        
        <div className="dt-actions">
          {document && (
            <>
              {/* New document — clears the current file. */}
              <button 
                className="dt-btn"
                onClick={clearDocument}
                title={t('documentTranslator.newDocument')}
                disabled={isTranslating}
              >
                <RotateCcw size={16} />
                <span>{t('documentTranslator.newDocument')}</span>
              </button>
              
              {/* Consolidate the explanations collected so far (two or more). */}
              {noteCount >= 2 && (
                <button
                  className="dt-btn"
                  onClick={() => runDigest()}
                  disabled={digestRunning}
                  title={t('documentTranslator.digestHint', '把已讲解的段落整理成一份笔记')}
                >
                  {digestRunning ? <Loader size={16} className="spinning" /> : <ClipboardList size={16} />}
                  <span>{t('aiActions.digest.name')} ({noteCount})</span>
                </button>
              )}

              {/* Explain every paragraph, then summarize those explanations. */}
              {canExplain && explainable.length > 0 && (
                aiBatch ? (
                  <button
                    className="dt-btn dt-batch-stop"
                    onClick={stopBatch}
                    title={t('documentTranslator.summarizeAllStop')}
                  >
                    <Loader size={16} className="spinning" />
                    <span>{aiBatch.done}/{aiBatch.total}</span>
                    <X size={14} />
                  </button>
                ) : (
                  <button
                    className="dt-btn"
                    onClick={summarizeDocument}
                    disabled={digestRunning}
                    title={t(capabilities.textLocal ? 'documentTranslator.summarizeSourceHint' : 'documentTranslator.summarizeAllHint')}
                  >
                    {digestRunning ? <Loader size={16} className="spinning" /> : <Sparkles size={16} />}
                    <span>{t('documentTranslator.summarizeAll')}</span>
                  </button>
                )
              )}

              {/* Glossary consistency: offered whenever there are terms and
                  something translated to check. */}
              {glossaryCount > 0 && stats.completed > 0 && (
                <button
                  className="dt-btn"
                  onClick={runTermCheck}
                  title={t('documentTranslator.terms.hint')}
                >
                  <BookMarked size={16} />
                  <span>{t('documentTranslator.terms.check')}</span>
                </button>
              )}

              {/* Search toggle */}
              <button 
                className={`dt-btn icon-only ${showSearch ? 'active' : ''}`}
                onClick={() => { const next = !showSearch; setShowSearch(next); if (!next) { setSearchQuery(''); setSearchMatchIndex(-1); } }}
                title={t('documentTranslator.search.title') + ' (Ctrl+F)'}
              >
                <Search size={16} />
              </button>

              {/* Display style toggle */}
              <div className="style-selector">
                {DISPLAY_STYLES.map(style => (
                  <button
                    key={style.id}
                    className={displayStyle === style.id ? 'active' : ''}
                    onClick={() => setDisplayStyle(style.id)}
                    title={style.name}
                  >
                    <style.icon size={15} />
                  </button>
                ))}
              </div>
              
              {/* Export menu */}
              <div className="export-dropdown">
                <button 
                  className="dt-btn"
                  onClick={() => setShowExport(!showExport)}
                >
                  <Download size={16} />
                  <span>{t('documentTranslator.actions.export')}</span>
                  <ChevronDown size={14} />
                </button>
                {showExport && (
                  <div className="export-menu">
                    <div className="export-section-title">{t('documentTranslator.export.textFormat')}</div>
                    <button onClick={() => handleExport('bilingual-txt')}>
                      <FileDown size={14} /> {t('documentTranslator.export.bilingualTxt')}
                    </button>
                    <button onClick={() => handleExport('bilingual-md')}>
                      <FileDown size={14} /> {t('documentTranslator.export.bilingualMd')}
                    </button>
                    <button onClick={() => handleExport('translated-only')}>
                      <FileDown size={14} /> {t('documentTranslator.export.translatedOnlyTxt')}
                    </button>
                    
                    <div className="export-divider" />
                    <div className="export-section-title">{t('documentTranslator.export.docFormat')}</div>
                    <button onClick={() => handleExport('docx')}>
                      <FileText size={14} /> {t('documentTranslator.export.bilingualWord')}
                    </button>
                    <button onClick={() => handleExport('docx-translated')}>
                      <FileText size={14} /> {t('documentTranslator.export.translatedOnlyWord')}
                    </button>
                    <button onClick={() => handleExport('pdf')}>
                      <FileText size={14} /> {t('documentTranslator.export.bilingualPdf')}
                    </button>
                    <button onClick={() => handleExport('pdf-translated')}>
                      <FileText size={14} /> {t('documentTranslator.export.translatedOnlyPdf')}
                    </button>
                    
                    {segments[0]?.type === 'subtitle' && (
                      <>
                        <div className="export-divider" />
                        <div className="export-section-title">{t('documentTranslator.export.subtitleFormat')}</div>
                        <button onClick={() => handleExport('srt')}>
                          <FileDown size={14} /> {t('documentTranslator.export.srtSubtitle')}
                        </button>
                        <button onClick={() => handleExport('vtt')}>
                          <FileDown size={14} /> {t('documentTranslator.export.vttSubtitle')}
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Search bar */}
      {showSearch && document && (
        <div className="dt-search-bar">
          <div className="search-row">
            <input type="text" placeholder={t('documentTranslator.search.searchPlaceholder')} value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)} autoFocus className="search-input"
              onKeyDown={e => { if (e.key === 'Enter') navigateSearch(e.shiftKey ? 'prev' : 'next'); }}
            />
            {searchQuery && (
              <span className="search-count">
                {searchMatchCount === 0
                  ? `0 ${t('documentTranslator.search.matches')}`
                  : searchMatchIndex < 0
                    ? `${searchMatchCount} ${t('documentTranslator.search.matches')}`
                    : `${searchMatchIndex + 1}/${searchMatchCount}`}
              </span>
            )}
            <button className="search-nav-btn" onClick={() => navigateSearch('prev')} disabled={searchMatchCount === 0} title={t('documentTranslator.search.prev')}>
              <ChevronUp size={14} />
            </button>
            <button className="search-nav-btn" onClick={() => navigateSearch('next')} disabled={searchMatchCount === 0} title={t('documentTranslator.search.next')}>
              <ChevronDown size={14} />
            </button>
          </div>

        </div>
      )}

      {/* Body */}
      <div className="dt-body">
        {/* Upload zone when no document is loaded */}
        {!document && (
          <div 
            className={`dt-dropzone ${isDragOver ? 'drag-over' : ''}`}
            ref={dropZoneRef}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
          >
            {isLoading ? (
              <div className="loading-state">
                <Loader size={32} className="spinning" />
                <p>
                  {parseProgress?.ocr
                    ? t('documentTranslator.upload.ocrProgress', { page: parseProgress.page, total: parseProgress.total })
                    : parseProgress?.layout
                      ? t('documentTranslator.upload.layoutProgress', { page: parseProgress.page, total: parseProgress.total })
                      : t('documentTranslator.upload.parsing')}
                </p>
              </div>
            ) : (
              <>
                <div className="dropzone-icon">
                  <Upload size={32} />
                </div>
                <h3>{t('documentTranslator.upload.dropHere')}</h3>
                <p>{t('documentTranslator.upload.orClick')}</p>
                <p className="format-hint">{t('documentTranslator.upload.supported', { formats: supportedExtensions })}</p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".txt,.md,.srt,.vtt,.pdf,.docx,.csv,.json,.epub"
                  onChange={handleFileSelect}
                  style={{ display: 'none' }}
                />
              </>
            )}
          </div>
        )}

        {/* Translation UI when a document is loaded */}
        {document && stats && (
          <>
            {/* Progress restore banner */}
            {pendingRestore && (
              <div className="dt-restore-banner">
                <div className="restore-info">
                  <RefreshCw size={16} />
                  <span>
                    {pendingRestore.notes && Object.keys(pendingRestore.notes).length > 0
                      ? t('documentTranslator.restore.foundWithNotes', {
                        count: pendingRestore.segs.length,
                        notes: Object.keys(pendingRestore.notes).length,
                      })
                      : t('documentTranslator.restore.found', { count: pendingRestore.segs.length })}
                  </span>
                </div>
                <div className="restore-actions">
                  <button className="restore-btn primary" onClick={restoreProgress}>{t('documentTranslator.restore.restore')}</button>
                  <button className="restore-btn secondary" onClick={dismissRestore}>{t('documentTranslator.restore.dismiss')}</button>
                </div>
              </div>
            )}

            {/* File info bar */}
            <div className="dt-file-info">
              <div className="file-details">
                <FileText size={18} />
                <span className="filename">{document.filename}</span>
                <span className="format-badge">{t(`documentTranslator.formats.${document.formatName}`, document.formatName)}</span>
                <span 
                  className="stats clickable" 
                  onClick={() => setShowStats(!showStats)}
                  title={t('documentTranslator.stats.title')}
                >
                  {stats.total} {t('documentTranslator.stats.totalSegments')} · {document.stats?.totalChars?.toLocaleString() || 0} {t('documentTranslator.stats.totalChars')} · ~{stats.totalTokens?.toLocaleString()} tokens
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
                {isTranslating && (
                  <span className="elapsed-time">
                    <Clock size={12} /> {formatTime(elapsedTime)}
                  </span>
                )}
              </div>
            </div>

            {/* Main content area with optional outline sidebar */}
            <div className="dt-main-content">
              {/* Outline sidebar: docked, or a rail that floats it out on hover */}
              {outline && outline.length > 0 && (
                outlineCollapsed ? (
                  <div
                    className="dt-outline-dock"
                    onMouseEnter={() => hoverOutline(true)}
                    onMouseLeave={() => hoverOutline(false)}
                  >
                    <div className="dt-outline-rail">
                      <button
                        className="outline-fold-btn"
                        onClick={() => toggleOutline(false)}
                        title={t('documentTranslator.outline.expand')}
                      >
                        <ChevronsRight size={14} />
                      </button>
                      <span className="dt-outline-rail-label">{t('documentTranslator.outline.title')}</span>
                    </div>
                    {outlineFloating && (
                      <div className="dt-outline dt-outline-float">
                        <div className="outline-header">
                          <BookOpen size={14} />
                          <span>{t('documentTranslator.outline.title')}</span>
                        </div>
                        <div className="outline-tree">
                          {outline.map((item, idx) => (
                            <OutlineItem
                              key={idx}
                              item={item}
                              onNavigate={(id) => { setOutlineFloating(false); scrollToSegment(id); }}
                            />
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="dt-outline">
                    <div className="outline-header">
                      <BookOpen size={14} />
                      <span>{t('documentTranslator.outline.title')}</span>
                      <button
                        className="outline-fold-btn"
                        onClick={() => toggleOutline(true)}
                        title={t('documentTranslator.outline.collapse')}
                      >
                        <ChevronsLeft size={14} />
                      </button>
                    </div>
                    <div className="outline-tree">
                      {outline.map((item, idx) => (
                        <OutlineItem
                          key={idx}
                          item={item}
                          onNavigate={scrollToSegment}
                        />
                      ))}
                    </div>
                  </div>
                )
              )}

              {/* Segment list — CSS content-visibility keeps rendering cheap */}
              <div
                className={`dt-segments ${outline?.length > 0 ? 'with-outline' : ''}`}
                ref={listRef}
                onScroll={handleScroll}
              >
                {digest && (
                  <div className="dt-view-bar">
                    <div className="style-selector dt-view-tabs" role="tablist">
                      <button
                        role="tab"
                        aria-selected={!showDigest}
                        className={showDigest ? '' : 'active'}
                        onClick={() => switchListView('segments')}
                      >
                        {t('documentTranslator.view.segments')}
                      </button>
                      <button
                        role="tab"
                        aria-selected={showDigest}
                        className={showDigest ? 'active' : ''}
                        onClick={() => switchListView('digest')}
                      >
                        {t('documentTranslator.view.digest')}
                      </button>
                    </div>
                  </div>
                )}

                {showDigest && (
                  <div className="dt-digest-page">
                    <div className="dt-digest-head">
                      <ClipboardList size={15} />
                      <span>{digestWholeDoc ? t('documentTranslator.view.wholeTitle') : t('aiActions.digest.name')}</span>
                      {/* What the summary covers. */}
                      <span className="dt-digest-scope">
                        {digestWholeDoc
                          ? t('documentTranslator.digestScopeAll', { count: explainable.length })
                          : t('documentTranslator.digestScope', { count: noteCount })}
                      </span>
                      <span className="dt-digest-tools">
                        <button
                          className="dt-digest-close"
                          onClick={() => { navigator.clipboard.writeText(digest); notify?.(t('translation.copied'), 'success'); }}
                          title={t('translation.copy')}
                        >
                          <Copy size={14} />
                        </button>
                        <button
                          className="dt-digest-close"
                          onClick={() => setDigest(null)}
                          title={t('documentTranslator.view.closeDigest')}
                        >
                          <X size={14} />
                        </button>
                      </span>
                    </div>
                    <div className="dt-digest-body">{digest}</div>
                  </div>
                )}

                {!showDigest && segments.map(segment => (
                  <SegmentItem
                    key={segment.id}
                    segment={segment}
                    displayStyle={displayStyle}
                    onRetry={retrySegment}
                    onRetranslate={retranslateSegment}
                    onEdit={editSegment}
                    onCopy={copySegmentText}
                    searchQuery={showSearch ? searchQuery : ''}
                    onExplain={explainSegment}
                    termMarks={termMarks?.[segment.id]}
                    onTermClick={(value, e) => openTermPopover(segment.id, value, e)}
                    aiNote={aiNotes[segment.id]}
                    noteFolded={!!foldedNotes[segment.id]}
                    aiRunning={aiRunningId === segment.id}
                    canExplain={canExplain}
                    onLocate={locateSegment}
                    t={t}
                  />
                ))}
              </div>

              {previewTarget && sourceFileRef.current && (
                <PagePreview
                  file={sourceFileRef.current}
                  password={sourcePasswordRef.current}
                  target={previewTarget}
                  onClose={() => setPreviewTarget(null)}
                />
              )}
            </div>

            {/* Scroll-to-top */}
            <button 
              className={`scroll-top-btn ${showScrollTop ? 'visible' : ''}`} 
              onClick={scrollToTop}
              aria-hidden={!showScrollTop}
            >
              <ArrowUp size={18} />
            </button>

            {/* Stats popover */}
            {showStats && (
              <>
                <div className="stats-overlay" onClick={() => setShowStats(false)} />
                <div className="stats-popup">
                  <div className="stats-popup-header">
                    <span className="stats-popup-title"><BarChart3 size={15} /> {t('documentTranslator.stats.title')}</span>
                    <button className="close-btn" onClick={() => setShowStats(false)}>
                      <X size={14} />
                    </button>
                  </div>
                  <div className="stats-popup-content">
                    <div className="stats-grid">
                      <div className="stat-card">
                        <span className="stat-number">{stats.total}</span>
                        <span className="stat-desc">{t('documentTranslator.stats.totalSegments')}</span>
                      </div>
                      <div className="stat-card completed">
                        <span className="stat-number">{stats.completed}</span>
                        <span className="stat-desc">{t('documentTranslator.stats.translated')}</span>
                      </div>
                      <div className="stat-card">
                        <span className="stat-number">{stats.pending}</span>
                        <span className="stat-desc">{t('documentTranslator.stats.pending')}</span>
                      </div>
                      <div className="stat-card skipped">
                        <span className="stat-number">{stats.skipped}</span>
                        <span className="stat-desc">{t('documentTranslator.stats.skipped')}</span>
                      </div>
                      {stats.failed > 0 && (
                        <div className="stat-card error">
                          <span className="stat-number">{stats.failed}</span>
                          <span className="stat-desc">{t('documentTranslator.stats.failed')}</span>
                        </div>
                      )}
                      {stats.cacheHits > 0 && (
                        <div className="stat-card cache">
                          <span className="stat-number">{stats.cacheHits}</span>
                          <span className="stat-desc">{t('documentTranslator.stats.cacheHits')}</span>
                        </div>
                      )}
                      {stats.edited > 0 && (
                        <div className="stat-card edited">
                          <span className="stat-number">{stats.edited}</span>
                          <span className="stat-desc">{t('documentTranslator.stats.edited')}</span>
                        </div>
                      )}
                    </div>
                    
                    <div className="stats-detail">
                      <div className="detail-row">
                        <span>{t('documentTranslator.stats.totalChars')}</span>
                        <span>{document.stats?.totalChars?.toLocaleString() || 0}</span>
                      </div>
                      <div className="detail-row">
                        <span>{t('documentTranslator.stats.estimatedTokens')}</span>
                        <span>{stats.totalTokens?.toLocaleString()}</span>
                      </div>
                      <div className="detail-row">
                        <span>{t('documentTranslator.stats.usedTokens')}</span>
                        <span>{stats.usedTokens?.toLocaleString()}</span>
                      </div>
                      {elapsedTime > 0 && (
                        <div className="detail-row">
                          <span>{t('documentTranslator.stats.elapsedTime')}</span>
                          <span>{formatTime(elapsedTime)}</span>
                        </div>
                      )}
                    </div>
                    
                    <div className="stats-footer">
                      <button className="cache-btn" onClick={clearCache}>
                        <Database size={12} /> {t('documentTranslator.stats.clearCache')} ({translationCache.current?.size || 0})
                      </button>
                    </div>
                  </div>
                </div>
              </>
            )}
          </>
        )}
      </div>

      {/* Footer controls */}
      {document && (
        <div className="dt-footer">
          <div className="control-left">
            {/* Parallel mode toggle */}
            <label className="batch-mode-toggle" title={parallelMode ? t('documentTranslator.footer.parallelOnHint', { count: concurrency }) : t('documentTranslator.footer.parallelOffHint')}>
              <input
                type="checkbox"
                checked={parallelMode}
                onChange={(e) => setParallelMode(e.target.checked)}
                disabled={isTranslating}
              />
              <Zap size={14} />
              <span>{t('documentTranslator.footer.parallel')}</span>
            </label>
            {/* Glossary toggle */}
            <label 
              className="batch-mode-toggle glossary-toggle" 
              title={useGlossary ? t('documentTranslator.footer.glossaryEnabledHint') : t('documentTranslator.footer.glossaryDisabledHint')}
            >
              <input 
                type="checkbox" 
                checked={useGlossary}
                onChange={(e) => setUseGlossary(e.target.checked)}
                disabled={isTranslating}
              />
              <BookOpen size={14} />
              <span>{t('documentTranslator.footer.glossary')}</span>
            </label>
          </div>
          
          <div className="control-center">
            {!isTranslating ? (
              <button 
                className="btn-primary"
                onClick={startTranslation}
                disabled={stats.pending === 0 && stats.failed === 0}
              >
                <Play size={16} />
                <span>{t('documentTranslator.actions.startTranslation')}</span>
              </button>
            ) : (
              <>
                <button 
                  className={`btn-secondary ${isPaused ? 'paused' : ''}`}
                  onClick={togglePause}
                >
                  {isPaused ? <Play size={16} /> : <Pause size={16} />}
                  <span>{isPaused ? t('documentTranslator.actions.resume') : t('documentTranslator.actions.pause')}</span>
                </button>
                <button 
                  className="btn-danger"
                  onClick={stopTranslation}
                >
                  <X size={16} />
                  <span>{t('documentTranslator.actions.stop')}</span>
                </button>
              </>
            )}
            
            {stats.failed > 0 && !isTranslating && (
              <button 
                className="btn-secondary"
                onClick={retryAllFailed}
              >
                <RefreshCw size={16} />
                <span>{t('documentTranslator.actions.retryFailed', { count: stats.failed })}</span>
              </button>
            )}
          </div>
          
          <div className="control-right">
            {isTranslating && (
              <span className="translating-status">
                <Loader size={14} className="spinning" />
                {t('documentTranslator.footer.translatingStatus')} {stats.translating > 0 && `(${stats.completed + 1}/${stats.total - stats.skipped})`}
              </span>
            )}
          </div>
        </div>
      )}
      
      {/* Password prompt modal */}
      {showPasswordModal && (
        <div className="password-modal-overlay" onClick={handlePasswordCancel}>
          <div className="password-modal" onClick={e => e.stopPropagation()}>
            <div className="password-modal-header">
              <Lock size={24} />
              <h3>{t('documentTranslator.password.title')}</h3>
            </div>
            {/* Filename is attacker-controlled: rendered as a React child,
                never through dangerouslySetInnerHTML. */}
            <p className="password-modal-desc">
              {t('documentTranslator.password.descBefore')}
              <strong>{pendingFile?.name}</strong>
              {t('documentTranslator.password.descAfter')}
            </p>
            <div className="password-input-group">
              <Key size={18} />
              <input
                type="password"
                placeholder={t('documentTranslator.password.placeholder')}
                value={password}
                onChange={e => setPassword(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && handlePasswordSubmit()}
                autoFocus
              />
            </div>
            <div className="password-modal-actions">
              <button className="btn-secondary" onClick={handlePasswordCancel}>
                {t('documentTranslator.password.cancel')}
              </button>
              <button 
                className="btn-primary" 
                onClick={handlePasswordSubmit}
                disabled={!password}
              >
                {t('documentTranslator.password.confirm')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* What can be substituted, before anything is touched. */}
      {termModal && (
        <div className="password-modal-overlay" onClick={() => setTermModal(null)}>
          <div className="password-modal dt-term-modal" onClick={e => e.stopPropagation()}>
            {/* The list is the explanation. */}
            <div className="password-modal-header">
              <BookMarked size={24} />
              <h3>{t('documentTranslator.terms.check')}</h3>
              <span className="dt-term-modal-count">
                {t('documentTranslator.terms.count', {
                  count: termModal.fixable.reduce((n, f) => n + f.replacements.length, 0),
                })}
              </span>
            </div>
            <ul className="dt-term-modal-list">
              {[...new Map(
                termModal.fixable.flatMap((f) => f.replacements.map((r) => [`${r.from}|${r.to}`, r]))
              ).values()].map((r) => (
                <li key={`${r.from}|${r.to}`}>
                  <span className="dt-term-pair">
                    {r.from} <span className="dt-term-arrow">→</span> {r.to}
                  </span>
                </li>
              ))}
            </ul>
            <div className="password-modal-actions">
              <button className="dt-btn" onClick={() => setTermModal(null)}>
                {t('documentTranslator.password.cancel')}
              </button>
              <button className="dt-btn primary" onClick={applyTermFixes}>
                {t('documentTranslator.terms.applyAll')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Anchored to the mark that was clicked; fixed positioning. */}
      {termPopover && (
        <>
          <div className="dt-term-popover-scrim" onClick={() => setTermPopover(null)} />
          <div
            className="dt-term-popover"
            style={{ left: termPopover.x, top: termPopover.y }}
          >
            <div className="dt-term-pair">
              {termPopover.from} <span className="dt-term-arrow">→</span> {termPopover.to}
            </div>
            <button
              className="dt-term-action small"
              onClick={() => undoOneTerm(termPopover.segmentId, termPopover.from)}
            >
              {t('documentTranslator.terms.undoOne')}
            </button>
          </div>
        </>
      )}

      {confirmDialog}
    </div>
  );
};

export default DocumentTranslator;
