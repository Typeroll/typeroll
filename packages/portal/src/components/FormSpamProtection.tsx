// The site's form spam protection (admins only): what protects its forms
// without setup, the content filter switch, and the site's own Cloudflare
// Turnstile widget. The secret key is write-only: the server checks it with
// Cloudflare, encrypts it and only ever reports that one is set.

import { useState } from 'react';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';
import { dateLocale, formsTranslator, rich, type FormsTranslator, type Labels } from './forms-i18n';

export interface SpamProtectionState {
  mode: 'own_widget' | 'platform' | 'server_only';
  platform_turnstile_available: boolean;
  provider: 'turnstile' | null;
  site_key: string | null;
  secret_key: { set: boolean } | null;
  updated_at: string | null;
  crypto_configured: boolean;
  content_filter: 'standard' | 'off';
  /** Absent from servers before this field: the site then counts as published, as before. */
  live_pages_published?: boolean;
  site_render_version?: number;
  live_render_version: number | null;
  live_pages_have_ticket: boolean;
  own_widget_required_on_older_pages: boolean;
  enforced_forms: Array<{ form_id: string; enforced_at: string }>;
}

interface Props {
  siteId: string;
  initial: SpamProtectionState;
  formNames: Record<string, string>;
  /** The component's words in the person's interface language; English when left out. */
  labels?: Labels;
}

const PROTECTION_RENDER_VERSION = 35;

/**
 * What the live pages lack and how to add it. A site that was never published has no live pages: it gets the
 * ticket and the Turnstile check with its first publication, after an upgrade only when it is on an earlier
 * render version. Null: the live pages have them.
 */
export function spamUpgradeNote(state: Pick<SpamProtectionState, 'live_pages_published' | 'site_render_version' | 'live_render_version' | 'live_pages_have_ticket'>, t: FormsTranslator = formsTranslator()): string | null {
  if (state.live_pages_have_ticket) return null;
  const version = PROTECTION_RENDER_VERSION;
  if (state.live_pages_published === false) {
    return (state.site_render_version ?? PROTECTION_RENDER_VERSION) >= PROTECTION_RENDER_VERSION
      ? t('forms.spam.note.unpublished')
      : t('forms.spam.note.unpublished_upgrade', { version });
  }
  return state.live_render_version === null
    ? t('forms.spam.note.live_unrecorded', { version })
    : t('forms.spam.note.live_version', { live: state.live_render_version, version });
}

export default function FormSpamProtection({ siteId, initial, formNames, labels }: Props) {
  const t = formsTranslator(labels);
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
      if (!res.ok) throw new Error(data.error ?? t('forms.spam.request_failed_status', { status: res.status }));
      setState(data);
      setSiteKey(data.site_key ?? '');
      setSecretKey('');
      return true;
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : t('forms.spam.request_failed') });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const keepSecret = state.site_key === siteKey.trim() && !secretKey.trim();
    if (await call('PUT', { provider: 'turnstile', site_key: siteKey.trim(), ...(keepSecret ? {} : { secret_key: secretKey.trim() }) })) {
      setMessage({ ok: true, text: t('forms.spam.saved') });
    }
  }

  async function remove() {
    if (!await confirmInPage({ ...dangerConfirmation(t('forms.spam.remove_title'), t('forms.spam.remove_body'), t('forms.spam.remove_widget')), cancelLabel: t('forms.common.cancel') })) return;
    if (await call('DELETE')) setMessage({ ok: true, text: t('forms.spam.removed') });
  }

  async function setContentFilter(on: boolean) {
    if (await call('PUT', { content_filter: on ? 'standard' : 'off' })) {
      setMessage({ ok: true, text: t(on ? 'forms.spam.filter_on' : 'forms.spam.filter_off') });
    }
  }

  const ownWidget = state.provider === 'turnstile';
  const upgradeNote = spamUpgradeNote(state, t);
  const turnstile = t(state.mode === 'own_widget'
    ? 'forms.spam.turnstile.own_widget'
    : state.mode === 'platform'
      ? 'forms.spam.turnstile.platform'
      : 'forms.spam.turnstile.server_only');
  return (
    <section className="card stack" aria-labelledby="form-spam-heading">
      <h2 id="form-spam-heading" style={{ fontSize: '1rem' }}>{t('forms.spam.heading')}</h2>
      <p className="text-sm muted">
        {rich(t('forms.spam.intro'), { turnstile, spam: <strong>{t('forms.spam.view_name')}</strong> })}
      </p>
      {upgradeNote && <p className="text-sm" role="note" data-testid="spam-upgrade-note">{upgradeNote}</p>}
      <label className="row text-sm" style={{ alignItems: 'flex-start', gap: '0.5rem' }}>
        <input type="checkbox" checked={state.content_filter !== 'off'} disabled={busy} onChange={(e) => setContentFilter(e.target.checked)} />
        <span>
          {rich(t('forms.spam.content_filter'), { name: <strong>{t('forms.spam.content_filter_name')}</strong> })}
        </span>
      </label>
      {message && <p className="text-sm" role="status" style={message.ok ? undefined : { color: 'var(--color-danger)' }}>{message.text}</p>}
      <details open={ownWidget}>
        <summary className="text-sm">{t('forms.spam.own_widget_summary')}</summary>
        <form onSubmit={save} className="stack" style={{ marginTop: '0.75rem' }}>
          <p className="text-sm muted">
            {rich(t('forms.spam.own_widget_help'), { path: <strong>Turnstile → Add widget</strong>, mode: <strong>Managed</strong> })}
          </p>
          {!state.crypto_configured && <p className="text-sm" role="alert" style={{ color: 'var(--color-danger)' }}>{t('forms.spam.no_crypto')}</p>}
          <label className="field">
            <span>{t('forms.spam.site_key')}</span>
            <input value={siteKey} onChange={(e) => setSiteKey(e.target.value)} autoCapitalize="none" spellCheck={false} placeholder="0x4AAAAAAA…" required />
          </label>
          <label className="field">
            <span>{t('forms.spam.secret_key')}</span>
            <input type="password" value={secretKey} onChange={(e) => setSecretKey(e.target.value)} autoComplete="off" spellCheck={false}
              placeholder={ownWidget && state.site_key === siteKey.trim() ? t('forms.spam.secret_stored') : '0x4AAAAAAA…'} required={!(ownWidget && state.site_key === siteKey.trim())} />
          </label>
          {ownWidget && (
            <p className="text-sm muted">
              {state.updated_at ? t('forms.spam.in_use_since', { date: new Date(state.updated_at).toLocaleDateString(dateLocale(labels)) }) : t('forms.spam.in_use')}
              {state.enforced_forms.length > 0 && ` ${t('forms.spam.required_on', { forms: state.enforced_forms.map(entry => formNames[entry.form_id] ?? entry.form_id).join(', ') })}`}
            </p>
          )}
          <div className="row">
            <button type="submit" className="btn" disabled={busy || !state.crypto_configured}>{t('forms.spam.save_keys')}</button>
            {ownWidget && <button type="button" className="btn btn--secondary" disabled={busy} onClick={remove}>{t('forms.spam.remove_widget')}</button>}
          </div>
        </form>
      </details>
    </section>
  );
}
