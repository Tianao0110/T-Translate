// Saves what a document has so far and offers it back when the same file is
// opened again. Stored through document/progress-store.js; what still fits
// the file: document/progress-guard.js.

import { useState, useRef, useEffect } from 'react';
import createLogger from '../../core/logger.js';
import { PROGRESS_VERSION, segmentHash, noteHashes, matchSavedProgress } from '../../document/progress-guard.js';
import { readProgress, writeProgress, removeProgress, moveLegacyProgress } from '../../document/progress-store.js';
import { STATUS } from './segment-status.js';

const logger = createLogger('DocProgress');
const SAVE_EVERY_MS = 3000;

const fingerprintOf = (file) => `${file.name}_${file.size}_${file.lastModified}`;
const hasContent = (saved) => saved.segs.length > 0 || Object.keys(saved.notes || {}).length > 0 || !!saved.digest;

// The part of a file's saved progress that still matches its paragraphs.
export const savedProgressOf = async (file, segments) =>
  matchSavedProgress(await readProgress(fingerprintOf(file)), segments);

function progressBlob({ segments, sourceLang, targetLang, notes, digest, wholeDoc }) {
  const data = {
    v: PROGRESS_VERSION, ts: Date.now(), sLang: sourceLang, tLang: targetLang,
    segs: segments
      .filter((s) => s.status === STATUS.COMPLETED)
      .map((s) => ({ id: s.id, t: s.translated, h: segmentHash(s.original || '') })),
  };
  if (Object.keys(notes).length) {
    data.notes = notes;
    data.nh = noteHashes(segments, notes);
  }
  if (digest) {
    data.digest = digest;
    data.digestWhole = !!wholeDoc;
  }
  return data;
}

// content: { segments, sourceLang, targetLang, notes, digest, wholeDoc }.
// busy: paragraphs are still coming in, so saves are spaced out.
export default function useDocumentProgress({ content, busy, secure, notify, t }) {
  const { segments, sourceLang, targetLang, notes, digest, wholeDoc } = content;
  const [offer, setOffer] = useState(null);
  const fingerprintRef = useRef(null);
  const lastSaveRef = useRef(0);
  // True once this document held output in secure mode; outlives the mode.
  const secureTaintRef = useRef(false);
  // Said once per document, not on every failed write.
  const saveFailedRef = useRef(false);

  const worthSaving = segments.some((s) => s.status === STATUS.COMPLETED) || Object.keys(notes).length > 0 || !!digest;

  useEffect(() => {
    if (!fingerprintRef.current || !worthSaving) return;
    if (secure) {
      secureTaintRef.current = true;
      return;
    }
    if (secureTaintRef.current) return;
    const now = Date.now();
    if (busy && now - lastSaveRef.current < SAVE_EVERY_MS) return;
    lastSaveRef.current = now;
    writeProgress(fingerprintRef.current, progressBlob(content)).then(({ success, reason }) => {
      if (success || reason === 'secure' || saveFailedRef.current) return;
      saveFailedRef.current = true;
      logger.warn('Progress not saved:', reason);
      notify?.(t('documentTranslator.notify.progressNotSaved'), 'warning');
    });
    // By content, not by the wrapper object; and a new notify or t must not
    // write the blob again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [segments, sourceLang, targetLang, notes, digest, wholeDoc, worthSaving, busy, secure]);

  // The window closing saves whatever the spacing above still holds back.
  const latestRef = useRef(null);
  useEffect(() => { latestRef.current = { content, worthSaving, secure }; });
  useEffect(() => {
    const flush = () => {
      const latest = latestRef.current;
      if (!fingerprintRef.current || !latest.worthSaving || latest.secure || secureTaintRef.current) return;
      writeProgress(fingerprintRef.current, progressBlob(latest.content));
    };
    window.addEventListener('beforeunload', flush);
    return () => window.removeEventListener('beforeunload', flush);
  }, []);

  useEffect(() => { moveLegacyProgress(); }, []);

  // A file was opened, with what savedProgressOf found for it. Returns
  // whether the document before it held secure-mode output.
  const open = (file, saved) => {
    fingerprintRef.current = fingerprintOf(file);
    saveFailedRef.current = false;
    const wasSecure = secureTaintRef.current;
    secureTaintRef.current = false;
    const fits = saved && hasContent(saved) && saved.sLang === sourceLang && saved.tLang === targetLang;
    setOffer(fits ? saved : null);
    return wasSecure;
  };
  const close = () => {
    fingerprintRef.current = null;
    setOffer(null);
  };
  const accept = () => setOffer(null);
  const dismiss = () => {
    setOffer(null);
    if (fingerprintRef.current) removeProgress(fingerprintRef.current);
  };

  return { offer, open, close, accept, dismiss };
}
