// The document's summary and the tab that shows it: built from the paragraph
// explanations, or by a local model from the paragraphs themselves
// (document/digest-batches.js). Drawn by DigestPage.jsx.

import { useState, useRef, useEffect, useLayoutEffect, useMemo, useCallback } from 'react';
import { digestNotes, sectionStartIds, LOCAL_BUDGET, ONLINE_BUDGET } from '../../document/digest-batches.js';
import { runAiAction } from '../../ai/ai-action-runner.js';
import { takeOutOrders } from '../../ai/ai-orders.js';
import translationService from '../../translation/stack-client.js';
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
  // What the summary on screen left out because it speaks to an AI.
  const [skipped, setSkipped] = useState([]);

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
  // to whether there is one. leftOut: shown under it.
  const run = async (action, textById, whole, leftOut = []) => {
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
      setSkipped(leftOut);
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
  // every paragraph first, then summarize those explanations. What speaks to
  // an AI stays out unless keepOrders.
  const summarizeAll = async ({ keepOrders = false } = {}) => {
    if (running) return;
    const docToken = docTokenRef.current;
    let texts = explainable.map((s) => s.original);
    let leftOut = [];
    if (!keepOrders) {
      setRunning(true);
      try {
        const checked = await takeOutOrders(texts, (messages, options) => translationService.chatCompletion(messages, options));
        texts = checked.kept;
        leftOut = checked.skipped.map((s) => s.text);
      } finally {
        setRunning(false);
      }
      if (docToken !== docTokenRef.current) return;
    }

    if (capabilities.textLocal) {
      const originals = Object.fromEntries(explainable.map((s, i) => [s.id, texts[i]]));
      if (await run(DOCUMENT_SUMMARY, originals, true, leftOut)) onDone();
      return;
    }

    const wanted = explainable.map((s, i) => ({ ...s, original: texts[i] })).filter((s) => s.original);
    const todo = wanted.filter((s) => !notes[s.id]).length;
    if (todo > 0) {
      const ok = await confirm(t('documentTranslator.summarizeAllConfirm', { count: todo }), { danger: false });
      if (!ok || docToken !== docTokenRef.current) return;
    }

    const outcome = await explainAll(wanted, { concurrency });
    if (!outcome) return;
    const total = wanted.length;
    const covered = wanted.filter((s) => outcome.notes[s.id]).length;
    if (!covered) return;
    if (covered < total) notify(t('documentTranslator.summarizeAllPartial', { done: covered, total }), 'warning');
    const wantedNotes = Object.fromEntries(wanted.map((s) => [s.id, outcome.notes[s.id]]));
    if (await run(getAiAction('digest'), wantedNotes, covered === total, leftOut)) onDone();
  };

  // Seats a summary saved with the document, unless there is one already.
  const restore = (saved, whole) => {
    if (typeof saved !== 'string' || !saved || digest) return;
    setDigest(saved);
    setWholeDoc(!!whole);
  };
  const close = useCallback(() => {
    setDigest(null);
    setSkipped([]);
  }, []);

  return { digest, wholeDoc, skipped, running, explainable, showDigest, switchTab, digestSoFar, summarizeAll, restore, close };
}
