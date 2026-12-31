import { useCallback, useLayoutEffect, useRef } from 'react';

// A function with a fixed identity that runs the latest `fn`: for listeners
// and effects that register once. Not for calls during render.
export default function useEvent(fn) {
  const ref = useRef(fn);
  useLayoutEffect(() => {
    ref.current = fn;
  });
  return useCallback((...args) => ref.current(...args), []);
}
