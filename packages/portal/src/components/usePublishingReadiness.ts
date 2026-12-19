import { useCallback, useEffect, useRef, useState } from 'react';

export interface PublishingSetup {
  ready: boolean;
  /** Every mode publishes production only. */
  mode: 'customer_git' | 'hosted';
  required: Array<{ code: string; message: string; settings_url: string }>;
  /** Where a production deploy lands; production is true once the site serves a live custom domain. */
  publication?: import('./liveDomainConfirmation').PublicationTargetsView;
}

/** Fail closed while checking, on errors and when the selected site/version changes. */
export function usePublishingReadiness(siteId: string, enabled = true) {
  const [state, setState] = useState<{ siteId: string; value: PublishingSetup } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const load = useCallback(async (checkContent: boolean): Promise<PublishingSetup | null> => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setState(null);
    setError(null);
    try {
      const response = await fetch(`/api/sites/${siteId}/publishing${checkContent ? '' : '?content=unchecked'}`, { cache: 'no-store', signal: controller.signal });
      const data = await response.json();
      if (!response.ok || typeof data.ready !== 'boolean' || !Array.isArray(data.required)) throw new Error('Publishing setup could not be checked. Try again.');
      if (controller.signal.aborted) return null;
      setState({ siteId, value: data });
      return data;
    } catch {
      if (!controller.signal.aborted) setError('Publishing setup could not be checked. Try again.');
      return null;
    }
  }, [siteId]);
  /** The full check, with the saved content: before a publication starts and when one was refused. */
  const refresh = useCallback(() => load(true), [load]);
  useEffect(() => {
    setState(null);
    if (!enabled) return;
    // Checking the content reads the whole site, so showing the setup leaves it out.
    void load(false);
    const onFocus = () => { void load(false); };
    window.addEventListener('focus', onFocus);
    return () => { active.current?.abort(); window.removeEventListener('focus', onFocus); };
  }, [enabled, load]);
  return { setup: enabled && state?.siteId === siteId ? state.value : null, error, refresh };
}
