import { useCallback, useEffect, useState } from 'react';

const STORE_KEY = 'onboarding';

/**
 * What the user has already been shown. Lives in electron-store (cleared
 * by the full settings reset). Every read defaults to "already seen"
 * (docs/design/renderer.md §9).
 */
export default function useOnboarding() {
  const [state, setState] = useState(null);

  useEffect(() => {
    let cancelled = false;
    window.electron?.store?.get?.(STORE_KEY)
      .then((value) => { if (!cancelled) setState(value || { welcomeSeen: false, hints: {} }); })
      // A store that cannot be read: treat everything as already seen.
      .catch(() => { if (!cancelled) setState({ welcomeSeen: true, hints: {}, unavailable: true }); });
    return () => { cancelled = true; };
  }, []);

  // Several components hold this hook, each with its own copy: a change is
  // applied to what is stored now, not to the copy read at mount.
  const change = useCallback(async (apply) => {
    setState((s) => apply(s || { welcomeSeen: true, hints: {} }));
    const store = window.electron?.store;
    const saved = await store?.get?.(STORE_KEY).catch(() => null);
    store?.set?.(STORE_KEY, apply(saved || { welcomeSeen: false, hints: {} }));
  }, []);

  const markWelcomeSeen = useCallback(
    () => change((s) => ({ ...s, welcomeSeen: true, hints: s.hints || {} })),
    [change]
  );

  const dismissHint = useCallback(
    (id) => change((s) => ({ ...s, hints: { ...(s.hints || {}), [id]: true } })),
    [change]
  );

  const reset = useCallback(() => change(() => ({ welcomeSeen: false, hints: {} })), [change]);

  return {
    // null until the store answers — callers show nothing while it is null.
    loaded: state !== null,
    showWelcome: state !== null && !state.welcomeSeen,
    hintSeen: useCallback(
      (id) => state?.unavailable === true || state?.hints?.[id] === true,
      [state]
    ),
    markWelcomeSeen,
    dismissHint,
    reset,
  };
}
