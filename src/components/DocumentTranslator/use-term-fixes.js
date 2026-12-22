// Glossary consistency (document/term-consistency.js): the report to confirm,
// the fixes applied, and undoing them one by one. Drawn by TermDialogs.jsx
// and the marks in SegmentItem.jsx.

import { useState, useCallback, useMemo } from 'react';
import { scanDocumentTerms, renderWithReplacements } from '../../document/term-consistency.js';

export default function useTermFixes({ segments, setSegments, getTerms, notify, t }) {
  const [report, setReport] = useState(null);
  // Kept once applied: undoing needs each paragraph's untouched text.
  const [fixes, setFixes] = useState([]);
  const [undone, setUndone] = useState(() => new Set());
  const [popover, setPopover] = useState(null);

  const check = () => {
    const found = scanDocumentTerms(segments, getTerms());
    if (found.fixable.length) setReport(found);
    else notify?.(t('documentTranslator.terms.allConsistent'), 'success');
  };

  const apply = () => {
    const fixable = report?.fixable || [];
    if (!fixable.length) return;
    const byId = new Map(fixable.map((f) => [f.segmentId, f]));
    setSegments((prev) => prev.map((seg) => {
      const fix = byId.get(seg.id);
      return fix ? { ...seg, translated: renderWithReplacements(fix.before, fix.replacements, () => true) } : seg;
    }));
    setFixes(fixable);
    setUndone(new Set());
    setReport(null);
    notify?.(t('documentTranslator.terms.applied', {
      count: fixable.reduce((n, f) => n + f.replacements.length, 0),
    }), 'success');
  };

  // The paragraph is rebuilt from its untouched text with the remaining terms.
  const undo = (segmentId, from) => {
    const fix = fixes.find((f) => f.segmentId === segmentId);
    if (!fix) return;
    const next = new Set(undone).add(`${segmentId}|${from}`);
    setSegments((prev) => prev.map((seg) => (
      seg.id === segmentId
        ? { ...seg, translated: renderWithReplacements(fix.before, fix.replacements, (f) => !next.has(`${segmentId}|${f}`)) }
        : seg
    )));
    setUndone(next);
    setPopover(null);
  };

  // segmentId -> what to mark and what each mark stands for, on both sides.
  const marks = useMemo(() => {
    const map = {};
    for (const fix of fixes) {
      const pairs = fix.replacements.filter((r) => !undone.has(`${fix.segmentId}|${r.from}`));
      if (pairs.length) map[fix.segmentId] = { pairs, sources: pairs.map((r) => r.from), targets: pairs.map((r) => r.to) };
    }
    return map;
  }, [fixes, undone]);

  const openPopover = (segmentId, value, event) => {
    const clicked = value.toLowerCase();
    const pair = marks[segmentId]?.pairs.find((p) => p.from.toLowerCase() === clicked || p.to.toLowerCase() === clicked);
    if (!pair) return;
    const rect = event.currentTarget.getBoundingClientRect();
    setPopover({ segmentId, from: pair.from, to: pair.to, x: rect.left, y: rect.bottom + 6 });
  };

  const reset = useCallback(() => {
    setReport(null);
    setFixes([]);
    setUndone(new Set());
    setPopover(null);
  }, []);

  return {
    report, check, apply, closeReport: () => setReport(null),
    marks, popover, openPopover, closePopover: () => setPopover(null), undo, reset,
  };
}
