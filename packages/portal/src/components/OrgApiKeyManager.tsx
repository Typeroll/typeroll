// Org-scoped API key manager — paired with /app/settings/api-keys.astro.
// Identical shape to ApiKeyManager but targets /api/orgs/api-keys instead
// of /api/sites/{siteId}/api-keys. Surfaces "use this for the hosted MCP
// connector" copy in the show-once reveal modal.

import { useEffect, useRef, useState } from 'react';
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
  initialKeys: ApiKeySummary[];
  /** A link asked for the form for a new key, with this name suggested (may be empty). */
  newName?: string | null;
}

export default function OrgApiKeyManager({ initialKeys, newName = null }: Props) {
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
      const res = await fetch('/api/orgs/api-keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed, ...(askPassword ? { password } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // A key outlives the session: after an older sign-in the server asks for the password.
        if (asksForPassword(data.code)) setAskPassword(true);
        setPassword('');
        throw new Error(data.error ?? `Create failed (${res.status})`);
      }
      setNewToken(data.token);
      setNewKeyMeta(data.key);
      setKeys((existing) => [data.key, ...existing]);
      setName('');
      setCreating(false);
      setAskPassword(false);
      setPassword('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Create failed');
    }
  }

  async function revoke(prefix: string, label: string) {
    if (!await confirmInPage(dangerConfirmation(`Revoke “${label}”?`, 'Any client using this key stops working immediately.', 'Revoke key'))) return;
    try {
      const res = await fetch(`/api/orgs/api-keys/${prefix}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`Revoke failed (${res.status})`);
      const revokedAt = new Date().toISOString();
      setKeys((existing) => existing.map((k) => (k.id === prefix ? { ...k, revoked_at: revokedAt } : k)));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Revoke failed');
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

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://app.typeroll.com';
  const claudeConnectorUrl = `${origin}/api/mcp`;
  const stdioSnippet = newToken
    ? JSON.stringify(
        {
          mcpServers: {
            typeroll: {
              command: 'npx',
              args: ['-y', '@typeroll/mcp-server'],
              env: {
                TYPEROLL_API_URL: origin,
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
            <h2 style={{ fontSize: '1.125rem', margin: 0 }}>Org-scoped API keys</h2>
            <p className="muted text-sm" style={{ margin: '0.25rem 0 0' }}>
              Span every site in your org and any site shared into your org. Use one for scripts, the REST API or the Typeroll MCP server on your own computer.
            </p>
          </div>
          {!creating && (
            <button type="button" className="btn" onClick={() => setCreating(true)}>
              <KeyRound size={14} /> New key
            </button>
          )}
        </div>

        {creating && (
          <form className="stack" onSubmit={createKey}>
            {askPassword && <PasswordConfirmation value={password} onChange={setPassword} />}
            <div className="row" style={{ gap: '0.5rem' }}>
            <input
              ref={inputRef}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Key name (e.g. Claude Desktop)"
              maxLength={80}
              style={{ flex: 1 }}
            />
            <button type="submit" className="btn">Create</button>
            <button type="button" onClick={() => { setCreating(false); setName(''); setError(null); setAskPassword(false); setPassword(''); }}>
              Cancel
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
            No organization keys yet. To connect Claude, ChatGPT or another AI tool you need none: use <a href="/app/settings/ai-connections">AI connections</a>.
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
                    {' · '}created {new Date(k.created_at).toLocaleDateString()} by {k.created_by}
                    {k.last_used_at && (
                      <> · last used {new Date(k.last_used_at).toLocaleString()}</>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  className="api-keys__revoke"
                  onClick={() => revoke(k.id, k.name)}
                  title="Revoke this key"
                >
                  <Trash2 size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}

        {revoked.length > 0 && (
          <details>
            <summary className="muted text-sm">Revoked ({revoked.length})</summary>
            <ul className="api-keys">
              {revoked.map((k) => (
                <li key={k.id} className="api-keys__row api-keys__row--revoked">
                  <div className="api-keys__main">
                    <div className="api-keys__name">{k.name}</div>
                    <div className="api-keys__meta muted text-sm">
                      <code>typeroll_live_{k.id}_…</code>
                      {' · '}revoked {k.revoked_at && new Date(k.revoked_at).toLocaleString()}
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
            <h3 style={{ marginTop: 0 }}>Your new key — copy it now</h3>
            <p className="text-sm" style={{ color: 'var(--color-danger)' }}>
              This is the only time the full key will be shown. Once you close this dialog, the secret is unrecoverable. If you lose it, create a new key.
            </p>
            <div className="modal__key">
              <code>{newToken}</code>
              <button type="button" onClick={copyToken} className="modal__copy">
                {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy'}
              </button>
            </div>

            <h4 style={{ marginBottom: '0.25rem' }}>Add to Claude Desktop / claude.ai</h4>
            <p className="text-sm muted" style={{ margin: 0 }}>
              In Claude, open Settings → Connectors → Add custom connector and paste this URL:
            </p>
            <pre className="modal__snippet"><code>{claudeConnectorUrl}</code></pre>
            <p className="text-sm muted" style={{ margin: 0 }}>
              You'll be redirected to a consent screen — paste the key above into the form.
            </p>

            <h4 style={{ marginBottom: '0.25rem' }}>Or use stdio with Claude Code</h4>
            <p className="text-sm muted" style={{ margin: 0 }}>
              Add this to your <code>.claude.json</code>:
            </p>
            <pre className="modal__snippet"><code>{stdioSnippet}</code></pre>

            <div className="row" style={{ justifyContent: 'flex-end', marginTop: '1rem' }}>
              <button type="button" className="btn" onClick={() => setNewToken(null)}>I've saved it</button>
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
