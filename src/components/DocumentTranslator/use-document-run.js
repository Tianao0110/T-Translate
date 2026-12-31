// Translates the open document's paragraphs: the worker pool with pause and
// stop, single retries, and this session's translation cache. Driven by
// RunControls.jsx and the buttons on each paragraph.

import { useState, useRef, useEffect, useCallback } from 'react';
import translationService from '../../translation/stack-client.js';
import defaults from '../../../electron/shared/settings-defaults.json';
import { readDocumentSettings } from './document-settings.js';
import { isWithheld } from '../../document/document-parser.js';
import { STATUS } from './segment-status.js';

export function formatElapsed(ms) {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const two = (n) => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${two(minutes % 60)}:${two(seconds % 60)}` : `${minutes}:${two(seconds % 60)}`;
}

// docTokenRef changes with the open document: an answer that arrives for
// another one is dropped. onFinished(failed) runs when a whole pass ends.
export default function useDocumentRun({
  segments, setSegments, docTokenRef, sourceLang, targetLang, getTerms, onFinished, notify, t,
}) {
  const [isTranslating, setIsTranslating] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const pauseRef = useRef(false);
  const pausedAtRef = useRef(null);
  // The pool run in progress; each start gets its own object.
  const runRef = useRef({ stopped: true, docToken: 0 });

  const [parallelMode, setParallelMode] = useState(true);
  const [concurrency, setConcurrency] = useState(defaults.document.concurrency);
  const [useGlossary, setUseGlossary] = useState(true);

  const [startTime, setStartTime] = useState(null);
  const [elapsedTime, setElapsedTime] = useState(0);
  useEffect(() => {
    if (!isTranslating || !startTime || isPaused) return undefined;
    const timer = setInterval(() => setElapsedTime(Date.now() - startTime), 1000);
    return () => clearInterval(timer);
  }, [isTranslating, startTime, isPaused]);

  const cacheRef = useRef(new Map());
  const cacheKey = (text) => `${text}|${sourceLang}|${targetLang}`;

  // Updates one paragraph; false once the document it was for is gone.
  const patchSegment = (docToken, id, patch) => {
    if (docToken !== docTokenRef.current) return false;
    setSegments((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
    return true;
  };

  // The paragraph before this one that the page shows, as context for a model
  // that reads it.
  const contextFor = (segment) => {
    const i = segments.findIndex((s) => s.id === segment.id);
    const prev = segments.slice(0, Math.max(0, i)).findLast((s) => !isWithheld(s))?.original;
    return prev ? [prev] : [];
  };

  // Resolves to the paragraph's { status, error, lanes }, or null once its
  // document is gone.
  const translateSegment = async (segment, docToken) => {
    if (!patchSegment(docToken, segment.id, { status: STATUS.TRANSLATING })) return null;
    let outcome;
    let lanes = 0;
    try {
      const result = await translationService.translate(segment.original, {
        sourceLang,
        targetLang,
        glossaryTerms: useGlossary ? getTerms() : [],
        context: contextFor(segment),
      });
      const translated = result.success ? (result.text || result.translatedText || '') : '';
      if (!translated) throw new Error(result.error || 'Empty translation result');
      outcome = { status: STATUS.COMPLETED, translated, suspect: !!result.suspect };
      // An answer from the cache says nothing about the source.
      lanes = result.fromCache ? null : result.lanes || 0;
    } catch (error) {
      outcome = { status: STATUS.ERROR, error: error.message };
    }
    if (!patchSegment(docToken, segment.id, outcome)) return null;
    if (outcome.translated && !outcome.suspect) cacheRef.current.set(cacheKey(segment.original), outcome.translated);
    return { ...outcome, lanes };
  };

  // Each worker takes the next paragraph. A source that says how many it
  // answers side by side (`lanes`) gets that many workers while it is the one
  // answering; one worker stays one. Resolves to how many failed.
  const runPool = async (queue, workers, run) => {
    const asked = Math.max(1, workers);
    let wanted = asked;
    let running = 0;
    let cursor = 0;
    let failed = 0;
    await new Promise((resolve) => {
      const worker = async () => {
        while (running <= wanted) {
          while (pauseRef.current && !run.stopped) await new Promise((next) => setTimeout(next, 100));
          if (run.stopped || cursor >= queue.length) break;
          const outcome = await translateSegment(queue[cursor++], run.docToken);
          if (outcome?.status === STATUS.ERROR) failed += 1;
          if (outcome && outcome.lanes !== null && asked > 1) {
            wanted = Math.max(asked, outcome.lanes);
            fill();
          }
        }
        running -= 1;
        if (running === 0) resolve();
      };
      const fill = () => {
        while (running < wanted && cursor < queue.length && !run.stopped) {
          running += 1;
          worker();
        }
      };
      fill();
      if (running === 0) resolve();
    });
    return failed;
  };

  const start = async () => {
    if (isTranslating) return;
    setIsTranslating(true);
    setIsPaused(false);
    pauseRef.current = false;
    const run = { stopped: false, docToken: docTokenRef.current };
    runRef.current = run;
    setStartTime(Date.now());

    // What this session already translated is filled in without a request.
    const queue = [];
    for (const segment of segments) {
      if (segment.status !== STATUS.PENDING && segment.status !== STATUS.ERROR) continue;
      const translated = cacheRef.current.get(cacheKey(segment.original));
      if (translated) patchSegment(run.docToken, segment.id, { status: STATUS.COMPLETED, translated, fromCache: true });
      else queue.push(segment);
    }
    if (!queue.length) {
      setIsTranslating(false);
      notify?.(t('documentTranslator.notify.translationCompleteFromCache'), 'success');
      onFinished(0);
      return;
    }

    // Read again, so a change in settings counts from the next run.
    const settings = await readDocumentSettings();
    setConcurrency(settings.concurrency);
    const failed = await runPool(queue, parallelMode ? settings.concurrency : 1, run);

    // Stopped: a newer run may own the state by now.
    if (run.stopped) return;
    setIsTranslating(false);
    if (failed > 0) notify?.(t('documentTranslator.notify.translationCompleteFailed', { count: failed }), 'warning');
    else notify?.(t('documentTranslator.notify.translationComplete'), 'success');
    onFinished(failed);
  };

  // Paragraphs already sent finish and keep their result; no new ones start.
  const stop = useCallback(() => {
    runRef.current.stopped = true;
    pauseRef.current = false;
    pausedAtRef.current = null;
    setIsPaused(false);
    setIsTranslating(false);
  }, []);

  // For a document being left: stops and clears the clock.
  const reset = useCallback(() => {
    stop();
    setStartTime(null);
    setElapsedTime(0);
  }, [stop]);

  // Resuming moves the start by the time spent paused.
  const togglePause = () => {
    const next = !pauseRef.current;
    pauseRef.current = next;
    setIsPaused(next);
    if (next) {
      pausedAtRef.current = Date.now();
    } else if (pausedAtRef.current) {
      const paused = Date.now() - pausedAtRef.current;
      setStartTime((prev) => prev + paused);
      pausedAtRef.current = null;
    }
  };

  const translateAgain = async (segment, doneKey) => {
    const outcome = await translateSegment(segment, docTokenRef.current);
    if (outcome?.status === STATUS.COMPLETED) notify?.(t(doneKey), 'success');
    else if (outcome) notify?.(t('documentTranslator.notify.retryFailed', { error: outcome.error }), 'error');
  };

  const retry = async (segmentId) => {
    const segment = segments.find((s) => s.id === segmentId);
    if (segment) await translateAgain(segment, 'documentTranslator.notify.retrySuccess');
  };

  const retryAllFailed = async () => {
    const docToken = docTokenRef.current;
    for (const { id } of segments.filter((s) => s.status === STATUS.ERROR)) {
      if (docToken !== docTokenRef.current) return;
      await retry(id);
    }
  };

  const retranslate = async (segmentId) => {
    const segment = segments.find((s) => s.id === segmentId);
    if (segment?.status !== STATUS.COMPLETED) return;
    cacheRef.current.delete(cacheKey(segment.original));
    patchSegment(docTokenRef.current, segmentId, { edited: false });
    await translateAgain(segment, 'documentTranslator.notify.retranslateSuccess');
  };

  const edit = (segmentId, translated) => {
    patchSegment(docTokenRef.current, segmentId, { translated, edited: true, suspect: false });
    const segment = segments.find((s) => s.id === segmentId);
    if (segment) cacheRef.current.set(cacheKey(segment.original), translated);
  };

  // Translations saved with the document earlier: { id: text }.
  const restore = (textById) => {
    for (const { id, original } of segments) {
      if (textById.get(id)) cacheRef.current.set(cacheKey(original), textById.get(id));
    }
    setSegments((prev) => prev.map((s) => {
      const translated = textById.get(s.id);
      return translated ? { ...s, status: STATUS.COMPLETED, translated, fromCache: true } : s;
    }));
  };

  return {
    isTranslating, isPaused, elapsedTime,
    parallelMode, setParallelMode, concurrency, setConcurrency, useGlossary, setUseGlossary,
    start, stop, togglePause, reset, retry, retryAllFailed, retranslate, edit, restore,
    cacheRef,
  };
}
