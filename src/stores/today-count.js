// Status-bar "today" count, derived from history; MainWindow renders it.

import { useEffect, useMemo, useState } from 'react';

const DAY_CHECK_MS = 60000;
const todayString = () => new Date().toDateString();

export function countTranslationsOn(history, day) {
  return history.filter(
    (h) => h.kind !== 'understand' && new Date(h.timestamp).toDateString() === day
  ).length;
}

export default function useTodayCount(history) {
  const [day, setDay] = useState(todayString);

  useEffect(() => {
    let current = todayString();
    setDay(current);
    const timer = setInterval(() => {
      const next = todayString();
      if (next === current) return;
      current = next;
      setDay(next);
    }, DAY_CHECK_MS);
    return () => clearInterval(timer);
  }, []);

  return useMemo(() => countTranslationsOn(history, day), [history, day]);
}
