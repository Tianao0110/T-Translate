import { useCallback, useRef, useState } from 'react';
import { getAiAction } from '../config/ai-actions.js';
import { runAiAction } from './ai-action-runner.js';

// Give up on a batch once the provider has clearly stopped answering.
const MAX_CONSECUTIVE_FAILURES = 3;

/**
 * Per-paragraph explanations for a document, keyed by segment. Same fold
 * contract as use-ai-actions: the first click runs the action, later clicks
 * put the note away and back. Notes live in a ref as well as state so
 * `explain` keeps its identity. reset() clears them for a new document and
 * drops whatever was still running for the old one.
 */
export default function useSegmentNotes({ capabilities, sourceLang, targetLang, onError }) {
  const [notes, setNotes] = useState({});
  const [folded, setFolded] = useState({});
  const [runningId, setRunningId] = useState(null);
  // { done, total } while a batch is walking the document, else null.
  const [batch, setBatch] = useState(null);

  const notesRef = useRef({});
  const busyRef = useRef(false);
  // The batch in progress; each one gets its own object.
  const batchRef = useRef({ stopped: true });
  // Which document the notes belong to; reset() moves on to the next.
  const epochRef = useRef(0);

  const putNote = useCallback((id, content) => {
    notesRef.current = { ...notesRef.current, [id]: content };
    setNotes(notesRef.current);
  }, []);

  // Returns the error string, or null on success.
  const runOne = useCallback(async (segment) => {
    const action = getAiAction('explain');
    if (!action) return 'no action';
    const epoch = epochRef.current;
    const result = await runAiAction(action, {
      sourceText: segment.original,
      translatedText: segment.translated || '',
      sourceLanguage: sourceLang,
      targetLanguage: targetLang,
      capabilities,
    });
    if (epoch !== epochRef.current) return null;
    if (result.success) {
      putNote(segment.id, result.content);
      return null;
    }
    return result.error || 'failed';
  }, [sourceLang, targetLang, capabilities, putNote]);

  const explain = useCallback(async (segment) => {
    if (notesRef.current[segment.id]) {
      setFolded((prev) => ({ ...prev, [segment.id]: !prev[segment.id] }));
      return;
    }
    if (busyRef.current) return;

    const epoch = epochRef.current;
    busyRef.current = true;
    setRunningId(segment.id);
    try {
      const error = await runOne(segment);
      if (error) onError?.(error);
    } finally {
      if (epoch === epochRef.current) {
        busyRef.current = false;
        setRunningId(null);
      }
    }
  }, [runOne, onError]);

  /**
   * Explain every paragraph that has no note yet (worker pool). Resolves
   * with the finished note map as well as the counts, or null when it could
   * not run or the document changed under it.
   *
   * @returns {{done: number, failed: number, skipped: number, stopped: boolean, notes: object} | null}
   */
  const explainAll = useCallback(async (segments, { concurrency = 2 } = {}) => {
    if (busyRef.current) return null;

    const pending = (segments || []).filter(
      (s) => !notesRef.current[s.id] && String(s.original || '').trim()
    );
    const skipped = (segments || []).length - pending.length;
    if (!pending.length) {
      return { done: 0, failed: 0, skipped, stopped: false, notes: notesRef.current };
    }

    const epoch = epochRef.current;
    const run = { stopped: false };
    batchRef.current = run;
    busyRef.current = true;
    setBatch({ done: 0, total: pending.length });

    let cursor = 0;
    let done = 0;
    let failed = 0;
    let streak = 0;
    let firstError = null;

    const worker = async () => {
      for (;;) {
        if (run.stopped) return;
        const index = cursor++;
        if (index >= pending.length) return;

        const error = await runOne(pending[index]);
        if (epoch !== epochRef.current) return;
        if (error) {
          failed += 1;
          streak += 1;
          if (!firstError) firstError = error;
          if (streak >= MAX_CONSECUTIVE_FAILURES) run.stopped = true;
        } else {
          done += 1;
          streak = 0;
        }
        setBatch({ done: done + failed, total: pending.length });
      }
    };

    try {
      await Promise.all(
        Array.from({ length: Math.max(1, concurrency) }, () => worker())
      );
    } finally {
      if (epoch === epochRef.current) {
        busyRef.current = false;
        setBatch(null);
      }
    }
    if (epoch !== epochRef.current) return null;

    // One report for the batch.
    if (firstError) onError?.(firstError);
    return { done, failed, skipped, stopped: run.stopped, notes: notesRef.current };
  }, [runOne, onError]);

  const stopBatch = useCallback(() => { batchRef.current.stopped = true; }, []);

  // Restore path: re-seat notes saved with the document's progress blob.
  // Existing notes win; non-string values are dropped.
  const seed = useCallback((map) => {
    if (!map || typeof map !== 'object') return;
    const clean = {};
    for (const [id, content] of Object.entries(map)) {
      if (typeof content === 'string' && content) clean[id] = content;
    }
    if (!Object.keys(clean).length) return;
    notesRef.current = { ...clean, ...notesRef.current };
    setNotes(notesRef.current);
  }, []);

  const reset = useCallback(() => {
    epochRef.current += 1;
    batchRef.current.stopped = true;
    busyRef.current = false;
    notesRef.current = {};
    setNotes({});
    setFolded({});
    setRunningId(null);
    setBatch(null);
  }, []);

  return { notes, folded, runningId, batch, explain, explainAll, stopBatch, seed, reset };
}
