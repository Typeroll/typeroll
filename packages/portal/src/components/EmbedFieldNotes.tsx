// Notes under the Embed block's fields in the inspector: an embed set to
// wait for cookie consent on a site without a cookie banner, and an iframe
// on a host the published page does not allow. Both look fine in the editor
// but show nothing (or only the consent note) to visitors.
import { useEffect, useState } from 'react';
import { blockedIframeSources } from '@typeroll/shared';

export interface EmbedSettings { cookie_banner_enabled: boolean; iframe_allowed_hosts: string[] }

const cache = new Map<string, Promise<EmbedSettings | null>>();

/** The site's banner state and iframe hosts, read once per site and page load; null when unknown. */
export function loadEmbedSettings(siteId: string): Promise<EmbedSettings | null> {
  let pending = cache.get(siteId);
  if (!pending) {
    pending = fetch(`/api/sites/${encodeURIComponent(siteId)}/embed-settings`, { credentials: 'same-origin' })
      .then(async response => response.ok ? await response.json() as EmbedSettings : null)
      .catch(() => null);
    cache.set(siteId, pending);
    // A failed read is tried again the next time a note mounts.
    pending.then(result => { if (!result) cache.delete(siteId); });
  }
  return pending;
}

/** Forget the cached settings (tests; a settings change in another tab shows after a reload). */
export function clearEmbedSettingsCache(): void { cache.clear(); }

function useEmbedSettings(siteId: string): EmbedSettings | null {
  const [settings, setSettings] = useState<EmbedSettings | null>(null);
  useEffect(() => {
    let live = true;
    void loadEmbedSettings(siteId).then(result => { if (live) setSettings(result); });
    return () => { live = false; };
  }, [siteId]);
  return settings;
}

/** The blocked hosts of an embed's html, one entry per host; null stands for a relative address. */
export function blockedEmbedHosts(html: string, settings: EmbedSettings | null): Array<string | null> {
  if (!settings) return [];
  return [...new Set(blockedIframeSources(html, settings.iframe_allowed_hosts).map(iframe => iframe.host))];
}

const note: React.CSSProperties = { fontSize: '.8rem', color: '#fcd34d', margin: '.35rem 0 0', lineHeight: 1.45 };
const link: React.CSSProperties = { color: '#a5b4fc' };

/** Under "Load after cookie consent" set to "Only after…", when the site has no cookie banner. */
export function EmbedConsentBannerNote({ siteId }: { siteId: string }) {
  const settings = useEmbedSettings(siteId);
  if (!settings || settings.cookie_banner_enabled) return null;
  return (
    <p role="status" data-embed-note="consent-without-banner" style={note}>
      The site's cookie banner is off, so visitors can never accept all cookies and see only the note instead of this embed.{' '}
      <a href={`/app/sites/${encodeURIComponent(siteId)}/settings?section=integrations`} target="_blank" rel="noopener" style={link}>Turn on the cookie banner in Site settings › Integrations</a>
      {' '}or choose "Always".
    </p>
  );
}

/** Under the Embed block's HTML, for each iframe host the published page drops. */
export function EmbedIframeHostNote({ siteId, html }: { siteId: string; html: string }) {
  const settings = useEmbedSettings(siteId);
  const hosts = blockedEmbedHosts(html, settings);
  if (!hosts.length) return null;
  const named = hosts.filter((host): host is string => !!host);
  return (
    <p role="status" data-embed-note="iframe-host-blocked" style={note}>
      {named.length > 0 && <>{named.length === 1 ? 'The iframe host ' : 'The iframe hosts '}<code>{named.join(', ')}</code>{named.length === 1 ? ' is' : ' are'} not allowed, so the published page drops the iframe's address and it stays empty, also after cookie consent.{' '}
        <a href={`/app/sites/${encodeURIComponent(siteId)}/settings?section=advanced`} target="_blank" rel="noopener" style={link}>Add {named.length === 1 ? 'it' : 'them'} under Site settings › Advanced › Additional iframe hosts</a>.</>}
      {hosts.includes(null) && <>{named.length > 0 ? ' ' : ''}An iframe with a relative address stays empty on the published page; use a full https:// address on an allowed host.</>}
    </p>
  );
}
