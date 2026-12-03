import { useEffect, useState } from 'react';
import { PUBLISHED_EVENT } from './saved-notice';

/** The site's last publication, also when it was published from the notice on this page. */
export function useLastDeployedAt(initial: string | null): string | null {
  const [at, setAt] = useState(initial);
  useEffect(() => {
    const published = (event: Event) => setAt((event as CustomEvent<{ at: string }>).detail.at);
    window.addEventListener(PUBLISHED_EVENT, published);
    return () => window.removeEventListener(PUBLISHED_EVENT, published);
  }, []);
  return at;
}
