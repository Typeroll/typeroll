// The site's form spam protection (admins only): what protects its forms
// without setup, the content filter switch, and the site's own Cloudflare
// Turnstile widget. The secret key is write-only: the server checks it with
// Cloudflare, encrypts it and only ever reports that one is set.

import { useState } from 'react';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';

export interface SpamProtectionState {
  mode: 'own_widget' | 'platform' | 'server_only';
  platform_turnstile_available: boolean;
  provider: 'turnstile' | null;
  site_key: string | null;
  secret_key: { set: boolean } | null;
  updated_at: string | null;
  crypto_configured: boolean;
  content_filter: 'standard' | 'off';
  live_render_version: number | null;
  live_pages_have_ticket: boolean;
  own_widget_required_on_older_pages: boolean;
  enforced_forms: Array<{ form_id: string; enforced_at: string }>;
}

interface Props {
  siteId: string;
  initial: SpamProtectionState;
  formNames: Record<string, string>;
}

const PROTECTION_RENDER_VERSION = 35;

export default function FormSpamProtection({ siteId, initial, formNames }: Props) {
  const [state, setState] = useState(initial);
  const [siteKey, setSiteKey] = useState(initial.site_key ?? '');
  const [secretKey, setSecretKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const endpoint = `/api/sites/${siteId}/form-spam-protection`;

  async function call(method: 'PUT' | 'DELETE', body?: unknown) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(endpoint, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
      setState(data);
      setSiteKey(data.site_key ?? '');
      setSecretKey('');
      return true;
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : 'Request failed' });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const keepSecret = state.site_key === siteKey.trim() && !secretKey.trim();
    if (await call('PUT', { provider: 'turnstile', site_key: siteKey.trim(), ...(keepSecret ? {} : { secret_key: secretKey.trim() }) })) {
      setMessage({ ok: true, text: 'Saved. Forms on render version 35 use the widget from their next page view; publish the site for pages on earlier versions.' });
    }
  }

  async function remove() {
    if (!await confirmInPage(dangerConfirmation('Remove this site’s own Turnstile widget?', 'Its forms keep the standard protection.', 'Remove widget'))) return;
    if (await call('DELETE')) setMessage({ ok: true, text: 'Removed. Publish the site to remove the widget from pages on render versions before 35.' });
  }

  async function setContentFilter(on: boolean) {
    if (await call('PUT', { content_filter: on ? 'standard' : 'off' })) {
      setMessage({ ok: true, text: on ? 'The content filter is on.' : 'The content filter is off. The other checks stay on.' });
    }
  }

  const ownWidget = state.provider === 'turnstile';
  const live = state.live_render_version;
  const turnstile = state.mode === 'own_widget'
    ? 'Cloudflare Turnstile with this site’s own widget'
    : state.mode === 'platform'
      ? 'Cloudflare Turnstile, with no setup needed'
      : 'no Turnstile check (this server has none set up)';
  return (
    <section className="card stack" aria-labelledby="form-spam-heading">
      <h2 id="form-spam-heading" style={{ fontSize: '1rem' }}>Spam protection</h2>
      <p className="text-sm muted">
        Every form on this site is protected: a hidden field that only bots fill in, checks of every answer, a single-use
        ticket for each page view, {turnstile}, and a content filter. Suspected spam goes to each form’s
        <strong> Spam</strong> view instead of the inbox, and no notifications or webhooks run for it until you release it.
      </p>
      {!state.live_pages_have_ticket && (
        <p className="text-sm" role="note" data-testid="spam-upgrade-note">
          {live === null
            ? 'The live pages were published before Typeroll recorded their render version.'
            : `The live pages use render version ${live}.`}{' '}
          Upgrade the site to render version {PROTECTION_RENDER_VERSION} and publish it to add the page-view ticket and the Turnstile check to its forms.
        </p>
      )}
      <label className="row text-sm" style={{ alignItems: 'flex-start', gap: '0.5rem' }}>
        <input type="checkbox" checked={state.content_filter !== 'off'} disabled={busy} onChange={(e) => setContentFilter(e.target.checked)} />
        <span>
          <strong>Content filter.</strong> Keep messages with several links, link markup, spam terms or known spam templates out of
          the inbox. Turn it off if it catches real enquiries; the other checks stay on.
        </span>
      </label>
      {message && <p className="text-sm" role="status" style={message.ok ? undefined : { color: 'var(--color-danger)' }}>{message.text}</p>}
      <details open={ownWidget}>
        <summary className="text-sm">Use this site’s own Turnstile widget</summary>
        <form onSubmit={save} className="stack" style={{ marginTop: '0.75rem' }}>
          <p className="text-sm muted">
            Optional. In your Cloudflare dashboard, open <strong>Turnstile → Add widget</strong>, choose <strong>Managed</strong>,
            add every domain this site is served on, and paste the widget’s keys here. It replaces Typeroll’s check for this site.
          </p>
          {!state.crypto_configured && <p className="text-sm" role="alert" style={{ color: 'var(--color-danger)' }}>This server cannot store secrets yet. Ask its operator to configure secret encryption.</p>}
          <label className="field">
            <span>Site key</span>
            <input value={siteKey} onChange={(e) => setSiteKey(e.target.value)} autoCapitalize="none" spellCheck={false} placeholder="0x4AAAAAAA…" required />
          </label>
          <label className="field">
            <span>Secret key</span>
            <input type="password" value={secretKey} onChange={(e) => setSecretKey(e.target.value)} autoComplete="off" spellCheck={false}
              placeholder={ownWidget && state.site_key === siteKey.trim() ? 'Stored — leave empty to keep it' : '0x4AAAAAAA…'} required={!(ownWidget && state.site_key === siteKey.trim())} />
          </label>
          {ownWidget && (
            <p className="text-sm muted">
              {`In use${state.updated_at ? ` since ${new Date(state.updated_at).toLocaleDateString()}` : ''}.`}
              {state.enforced_forms.length > 0 && ` Required on older pages of: ${state.enforced_forms.map(entry => formNames[entry.form_id] ?? entry.form_id).join(', ')}.`}
            </p>
          )}
          <div className="row">
            <button type="submit" className="btn" disabled={busy || !state.crypto_configured}>Save Turnstile keys</button>
            {ownWidget && <button type="button" className="btn btn--secondary" disabled={busy} onClick={remove}>Remove widget</button>}
          </div>
        </form>
      </details>
    </section>
  );
}
