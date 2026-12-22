// The document's summary and the tab that shows it: built from the paragraph
// explanations, or by a local model from the paragraphs themselves
// (document/digest-batches.js). Drawn by DigestPage.jsx.

import { useState, useRef, useEffect, useLayoutEffect, useMemo, useCallback } from 'react';
import { digestNotes, sectionStartIds, LOCAL_BUDGET, ONLINE_BUDGET } from '../../document/digest-batches.js';
import { runAiAction } from '../../ai/ai-action-runner.js';
import { getAiAction, DOCUMENT_SUMMARY } from '../../config/ai-actions.js';
import { STATUS } from './segment-status.js';

// listRef: the scrolling list both tabs share. onDone runs after a summary of
// the whole document.
export default function useDocumentDigest({
  segments, outline, notes, explainAll, capabilities, concurrency, sourceLang, targetLang,
  docTokenRef, listRef, confirm, onDone, notify, t,
}) {
  const [digest, setDigest] = useState(null);
  // Whether it was built from every paragraph.
  const [wholeDoc, setWholeDoc] = useState(false);
  const [running, setRunning] = useState(false);

  // The tab, 'segments' or 'digest'; each keeps its own scroll position.
  const [tab, setTab] = useState('segments');
  const showDigest = tab === 'digest' && !!digest;
  const scrollRef = useRef({ segments: 0, digest: 0 });
  const shownRef = useRef('segments');
  const switchTab = (next) => {
    if (listRef.current) scrollRef.current[shownRef.current] = listRef.current.scrollTop;
    setTab(next);
  };
  useLayoutEffect(() => {
    const shown = showDigest ? 'digest' : 'segments';
    // A summary arriving or closing must not move the paragraphs.
    if (shown === 'segments' && shownRef.current === 'segments') return;
    shownRef.current = shown;
    if (listRef.current) listRef.current.scrollTop = scrollRef.current[shown];
  }, [showDigest, digest, listRef]);
  useEffect(() => {
    if (!digest) setTab('segments');
  }, [digest]);

  // Paragraphs an explanation could be built from.
  const explainable = useMemo(
    () => segments.filter((s) => s.status !== STATUS.SKIPPED && String(s.original || '').trim()),
    [segments]
  );

  // One summary over texts keyed by paragraph id, in document order. Resolves
  // to whether there is one.
  const run = async (action, textById, whole) => {
    if (!action || running) return false;
    const sectionStarts = sectionStartIds(outline);
    const items = segments
      .filter((seg) => textById[seg.id])
      .map((seg) => ({ text: textById[seg.id], sectionStart: sectionStarts.has(seg.id) }));
    if (!items.length) return false;

    const docToken = docTokenRef.current;
    setRunning(true);
    try {
      const stagePrompts = { whole: action.prompts, ...action.stagePrompts };
      const result = await digestNotes(items, {
        budget: capabilities.textLocal ? LOCAL_BUDGET : ONLINE_BUDGET,
        run: (stage, sourceText) => runAiAction({ ...action, prompts: stagePrompts[stage] }, {
          sourceText,
          sourceLanguage: sourceLang,
          targetLanguage: targetLang,
          capabilities,
        }),
      });
      if (docToken !== docTokenRef.current) return false;
      if (!result.success) {
        notify(result.error || t('aiActions.failed'), 'error');
        return false;
      }
      setDigest(result.content);
      setWholeDoc(whole);
      switchTab('digest');
      scrollRef.current.digest = 0;
      return true;
    } finally {
      setRunning(false);
    }
  };

  // The explanations made so far.
  const digestSoFar = () => run(getAiAction('digest'), notes, false);

  // A local model summarizes the original paragraphs directly; others explain
  // every paragraph first, then summarize those explanations.
  const summarizeAll = async () => {
    if (capabilities.textLocal) {
      const originals = Object.fromEntries(explainable.map((s) => [s.id, s.original]));
      if (await run(DOCUMENT_SUMMARY, originals, true)) onDone();
      return;
    }

    const docToken = docTokenRef.current;
    const todo = explainable.filter((s) => !notes[s.id]).length;
    if (todo > 0) {
      const ok = await confirm(t('documentTranslator.summarizeAllConfirm', { count: todo }), { danger: false });
      if (!ok || docToken !== docTokenRef.current) return;
    }

    const outcome = await explainAll(explainable, { concurrency });
    if (!outcome) return;
    const total = explainable.length;
    const covered = explainable.filter((s) => outcome.notes[s.id]).length;
    if (!covered) return;
    if (covered < total) notify(t('documentTranslator.summarizeAllPartial', { done: covered, total }), 'warning');
    if (await run(getAiAction('digest'), outcome.notes, covered === total)) onDone();
  };

  // Seats a summary saved with the document, unless there is one already.
  const restore = (saved, whole) => {
    if (typeof saved !== 'string' || !saved || digest) return;
    setDigest(saved);
    setWholeDoc(!!whole);
  };
  const close = useCallback(() => setDigest(null), []);

  return { digest, wholeDoc, running, explainable, showDigest, switchTab, digestSoFar, summarizeAll, restore, close };
}
