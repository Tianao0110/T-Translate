// The accent pill behind the active tab: it slides to whichever button
// carries .active in the same row (MainWindow/index.jsx).

import { useLayoutEffect, useRef, useState } from 'react';

export default function TabIndicator({ activeTab }) {
  const ref = useRef(null);
  const [box, setBox] = useState(null);

  useLayoutEffect(() => {
    const row = ref.current.parentElement;
    const measure = () => {
      const tab = row.querySelector('.tab-button.active');
      if (!tab) return;
      const { offsetLeft: left, offsetTop: top, offsetWidth: width, offsetHeight: height } = tab;
      setBox((b) => (b && b.left === left && b.top === top && b.width === width && b.height === height
        ? b : { left, top, width, height }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    // Labels hide on narrow windows and change with the language.
    const observer = new ResizeObserver(measure);
    row.querySelectorAll('.tab-button').forEach((tab) => observer.observe(tab));
    return () => observer.disconnect();
  }, [activeTab]);

  const style = box && { transform: `translate(${box.left}px, ${box.top}px)`, width: box.width, height: box.height };
  return <span ref={ref} className="tab-indicator" style={style || undefined} aria-hidden="true" />;
}
