// Manage public-API keys for one site. Renders the keys list + the
// "Create new key" affordance + the show-once reveal modal.
//
// The key value is shown ONLY in the modal that appears right after
// creation. Subsequent listings (from /api/sites/.../api-keys GET) never
// return the secret again — only metadata. We make this loud in the UI
// so a user who clicks "Copy" understands they can't come back later.

import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };
import { clientTranslator, type Labels } from '../i18n/client';
import { Copy, Check, KeyRound, Trash2 } from 'lucide-react';
import PasswordConfirmation from './PasswordConfirmation';
import { asksForPassword } from '../lib/recent-sign-in';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';

interface ApiKeySummary {
  id: string;
  name: string;
  created_at: string;
  created_by: string;
  last_used_at?: string;
  last_used_ip?: string;
  revoked_at?: string;
}

interface Props {
  siteId: string;
  initialKeys: ApiKeySummary[];
  /** A link asked for the form for a new key, with this name suggested (may be empty). */
  newName?: string | null;
  /** The component's words in the person's interface language (labelsFor(language, 'site.api_keys.', 'site.sharing.', 'site.common.', 'core.password_confirmation.', 'core.common.')); English when left out. */
  labels?: Labels;
}

/** A translated sentence with elements in place of its {name} markers. */
function rich(text: string, parts: Record<string, ReactNode>): ReactNode[] {
  return text.split(/(\{\w+\})/).map((piece, index) => {
    const name = /^\{(\w+)\}$/.exec(piece)?.[1];
    return name && name in parts ? <Fragment key={index}>{parts[name]}</Fragment> : piece;
  });
}

export default function ApiKeyManager({ siteId, initialKeys, newName = null, labels }: Props) {
  const t = useMemo(() => clientTranslator(english, labels), [labels]);
  // Dates follow the person's language; the browser's own form without labels, as before. The server
  // cannot know that form or the person's time zone: it writes dates in UTC and a fixed form, and the
  // browser takes over once the page is theirs, so the first render matches the server's markup.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const locale = hydrated ? labels?.language : labels?.language ?? 'en-GB';
  const timeZone = hydrated ? undefined : 'UTC';
  const [keys, setKeys] = useState<ApiKeySummary[]>(initialKeys);
  const [creating, setCreating] = useState(newName !== null);
  const [name, setName] = useState(newName ?? '');
  const [newToken, setNewToken] = useState<string | null>(null);
  const [newKeyMeta, setNewKeyMeta] = useState<ApiKeySummary | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [askPassword, setAskPassword] = useState(false);
  const [password, setPassword] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (creating) inputRef.current?.focus();
  }, [creating]);

  async function createKey(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const trimmed = name.trim();
    if (!trimmed) return;
    try {
      const res = await fetch(`/api/sites/${siteId}/api-keys`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed, ...(askPassword ? { password } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // A key outlives the session: after an older sign-in the server asks for the password.
        if (asksForPassword(data.code)) setAskPassword(true);
        setPassword('');
        throw new Error(data.error ?? t('site.sharing.create_failed_status', { status: res.status }));
      }
      setNewToken(data.token);
      setNewKeyMeta(data.key);
      setKeys((existing) => [data.key, ...existing]);
      setName('');
      setCreating(false);
      setAskPassword(false);
      setPassword('');
    } catch (e) {
      setError(e instanceof Error ? e.message : t('site.sharing.create_failed'));
    }
  }

  async function revoke(prefix: string, label: string) {
    if (!await confirmInPage(dangerConfirmation(t('site.api_keys.revoke_confirm_title', { name: label }), t('site.api_keys.revoke_confirm_body'), t('site.api_keys.revoke_key')))) return;
    try {
      const res = await fetch(`/api/sites/${siteId}/api-keys/${prefix}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(t('site.sharing.revoke_failed_status', { status: res.status }));
      const revokedAt = new Date().toISOString();
      setKeys((existing) => existing.map((k) => (k.id === prefix ? { ...k, revoked_at: revokedAt } : k)));
    } catch (e) {
      setError(e instanceof Error ? e.message : t('site.sharing.revoke_failed'));
    }
  }

  function copyToken() {
    if (!newToken) return;
    navigator.clipboard?.writeText(newToken);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  }

  const active = keys.filter((k) => !k.revoked_at);
  const revoked = keys.filter((k) => !!k.revoked_at);

  const mcpSnippet = newToken
    ? JSON.stringify(
        {
          mcpServers: {
            typeroll: {
              command: 'npx',
              args: ['-y', '@typeroll/mcp-server'],
              env: {
                TYPEROLL_API_URL: typeof window === 'undefined' ? 'https://app.typeroll.com' : window.location.origin,
                TYPEROLL_API_KEY: newToken,
              },
            },
          },
        },
        null,
        2,
      )
    : '';

  return (
    <div className="stack">
      <div className="card stack">
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h2 style={{ fontSize: '1.125rem', margin: 0 }}>{t('site.api_keys.heading')}</h2>
            <p className="muted text-sm" style={{ margin: '0.25rem 0 0' }}>
              {rich(t('site.api_keys.lead'), { link: <a href="https://www.npmjs.com/package/@typeroll/mcp-server" target="_blank" rel="noopener">{t('site.api_keys.mcp_server')}</a> })}
            </p>
          </div>
          {!creating && (
            <button type="button" className="btn" onClick={() => setCreating(true)}>
              <KeyRound size={14} /> {t('site.api_keys.new_key')}
            </button>
          )}
        </div>

        {creating && (
          <form className="stack" onSubmit={createKey}>
            {askPassword && <PasswordConfirmation value={password} onChange={setPassword} labels={labels} />}
            <div className="row" style={{ gap: '0.5rem' }}>
            <input
              ref={inputRef}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('site.api_keys.name_placeholder')}
              maxLength={80}
              style={{ flex: 1 }}
            />
            <button type="submit" className="btn">{t('site.common.create')}</button>
            <button type="button" onClick={() => { setCreating(false); setName(''); setError(null); setAskPassword(false); setPassword(''); }}>
              {t('site.common.cancel')}
            </button>
            </div>
          </form>
        )}

        {error && (
          <p className="text-sm" role="alert" style={{ color: 'var(--color-danger)' }}>
            {error}
          </p>
        )}

        {keys.length === 0 && !creating && (
          <p className="muted text-sm" style={{ margin: 0 }}>
            {t('site.api_keys.empty')}
          </p>
        )}

        {active.length > 0 && (
          <ul className="api-keys">
            {active.map((k) => (
              <li key={k.id} className="api-keys__row">
                <div className="api-keys__main">
                  <div className="api-keys__name">{k.name}</div>
                  <div className="api-keys__meta muted text-sm">
                    <code>typeroll_live_{k.id}_…</code>
                    {' · '}{t('site.api_keys.created_by', { date: new Date(k.created_at).toLocaleDateString(locale, { timeZone }), person: k.created_by })}
                    {k.last_used_at && (
                      <> · {t('site.api_keys.last_used', { date: new Date(k.last_used_at).toLocaleString(locale, { timeZone }) })}</>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  className="api-keys__revoke"
                  onClick={() => revoke(k.id, k.name)}
                  title={t('site.api_keys.revoke_tooltip')}
                >
                  <Trash2 size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}

        {revoked.length > 0 && (
          <details>
            <summary className="muted text-sm">{t('site.api_keys.revoked_summary', { count: revoked.length })}</summary>
            <ul className="api-keys">
              {revoked.map((k) => (
                <li key={k.id} className="api-keys__row api-keys__row--revoked">
                  <div className="api-keys__main">
                    <div className="api-keys__name">{k.name}</div>
                    <div className="api-keys__meta muted text-sm">
                      <code>typeroll_live_{k.id}_…</code>
                      {' · '}{t('site.api_keys.revoked_at', { date: k.revoked_at ? new Date(k.revoked_at).toLocaleString(locale, { timeZone }) : '' })}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      {newToken && newKeyMeta && (
        <div className="modal-backdrop" onClick={() => setNewToken(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>{t('site.api_keys.modal_title')}</h3>
            <p className="text-sm" style={{ color: 'var(--color-danger)' }}>
              {t('site.api_keys.modal_warning')}
            </p>
            <div className="modal__key">
              <code>{newToken}</code>
              <button type="button" onClick={copyToken} className="modal__copy">
                {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? t('site.common.copied') : t('site.common.copy')}
              </button>
            </div>

            <h4 style={{ marginBottom: '0.25rem' }}>{t('site.api_keys.use_with_claude')}</h4>
            <p className="text-sm muted" style={{ margin: 0 }}>
              {rich(t('site.api_keys.add_to_config'), { file: <code>.claude.json</code>, section: <code>mcpServers</code> })}
            </p>
            <pre className="modal__snippet"><code>{mcpSnippet}</code></pre>

            <h4 style={{ marginBottom: '0.25rem' }}>{t('site.api_keys.or_rest')}</h4>
            <pre className="modal__snippet"><code>{`curl -H "Authorization: Bearer ${newToken}" \\\n  ${typeof window !== 'undefined' ? window.location.origin : 'https://app.typeroll.com'}/api/v1/sites/${siteId}/pages`}</code></pre>

            <div className="row" style={{ justifyContent: 'flex-end', marginTop: '1rem' }}>
              <button type="button" className="btn" onClick={() => setNewToken(null)}>{t('site.api_keys.saved_it')}</button>
            </div>
          </div>
        </div>
      )}

      <style>{styles}</style>
    </div>
  );
}

const styles = `
.api-keys { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.5rem; }
.api-keys__row {
  display: flex; align-items: center; gap: 0.75rem;
  padding: 0.6rem 0.75rem;
  border: 1px solid var(--color-border); border-radius: var(--radius-md);
  background: var(--color-bg);
}
.api-keys__row--revoked { opacity: 0.55; }
.api-keys__main { flex: 1; min-width: 0; }
.api-keys__name { font-weight: 500; }
.api-keys__meta { word-break: break-all; }
.api-keys__meta code { font-family: var(--font-mono); }
.api-keys__revoke {
  background: none; border: 1px solid transparent; cursor: pointer;
  padding: 0.35rem 0.5rem; border-radius: var(--radius-sm);
  color: var(--color-text-muted);
}
.api-keys__revoke:hover { color: var(--color-danger); border-color: var(--color-danger); }
.modal-backdrop {
  position: fixed; inset: 0; background: rgba(15, 23, 42, 0.5);
  display: flex; align-items: center; justify-content: center;
  z-index: 100; padding: 1rem;
}
.modal {
  background: var(--color-surface); border-radius: var(--radius-md);
  padding: 1.5rem; max-width: 640px; width: 100%; max-height: 90vh;
  overflow-y: auto; box-shadow: var(--shadow-lg);
}
.modal__key {
  display: flex; align-items: center; gap: 0.5rem;
  padding: 0.6rem 0.75rem; background: var(--color-bg);
  border: 1px solid var(--color-border); border-radius: var(--radius-sm);
  margin: 0.5rem 0 1rem;
}
.modal__key code {
  flex: 1; min-width: 0; word-break: break-all;
  font-family: var(--font-mono); font-size: 0.85rem;
}
.modal__copy {
  display: inline-flex; align-items: center; gap: 0.35rem;
  padding: 0.3rem 0.6rem; font-size: 0.8rem; cursor: pointer;
  background: var(--color-surface); border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
}
.modal__snippet {
  background: var(--color-bg); border: 1px solid var(--color-border);
  border-radius: var(--radius-sm); padding: 0.6rem 0.75rem;
  font-family: var(--font-mono); font-size: 0.8rem;
  overflow-x: auto; max-width: 100%; margin: 0.25rem 0 1rem;
}
.modal__snippet code { white-space: pre; }
`;
