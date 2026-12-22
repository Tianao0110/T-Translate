// Search in the translations: the matching paragraphs and the step through
// them. Shown by SearchBar.jsx.

import { useState, useEffect, useMemo } from 'react';
import { STATUS } from './segment-status.js';

export default function useDocumentSearch(segments, onReveal) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  // -1: nothing stepped to yet.
  const [matchIndex, setMatchIndex] = useState(-1);

  const matchIds = useMemo(() => {
    if (!query) return [];
    const wanted = query.toLowerCase();
    return segments
      .filter((s) => s.status === STATUS.COMPLETED && s.translated?.toLowerCase().includes(wanted))
      .map((s) => s.id);
  }, [query, segments]);

  useEffect(() => { setMatchIndex(-1); }, [query]);

  // 'next' starts from the first match, 'prev' from the last; both wrap.
  const navigate = (direction) => {
    const count = matchIds.length;
    if (!count) return;
    const placed = matchIndex >= 0 && matchIndex < count;
    const next = direction === 'next'
      ? (placed ? (matchIndex + 1) % count : 0)
      : (placed ? (matchIndex - 1 + count) % count : count - 1);
    setMatchIndex(next);
    onReveal(matchIds[next]);
  };

  // Hiding the row keeps the query; closing drops it.
  const toggle = () => setOpen((shown) => !shown);
  const close = () => {
    setOpen(false);
    setQuery('');
    setMatchIndex(-1);
  };

  return { open, toggle, close, query, setQuery, matchCount: matchIds.length, matchIndex, navigate };
}
