// Lets what it wraps fade out instead of vanishing:
//   <Leaving>{open && <Dialog />}</Leaving>
// The last content stays for the leave animation, out of reach (inert).
// Look and timing: .leaving in styles/App.css.

import { useEffect, useState } from 'react';

const LEAVE_MS = 140;

export default function Leaving({ children }) {
  const open = !!children;
  const [last, setLast] = useState(null);
  if (open && last !== children) setLast(children);

  useEffect(() => {
    if (open) return undefined;
    const timer = setTimeout(() => setLast(null), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [open]);

  if (open) return <div className="presence">{children}</div>;
  if (!last) return null;
  return <div className="presence leaving" inert="">{last}</div>;
}
