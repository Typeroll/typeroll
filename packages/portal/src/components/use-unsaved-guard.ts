import { useEffect, useRef } from 'react';

/** Ask before the page is closed while `unsaved` says that something typed has not reached the server. */
export function useUnsavedGuard(unsaved: () => boolean): void {
  const check = useRef(unsaved);
  check.current = unsaved;
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => { if (check.current()) event.preventDefault(); };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, []);
}
