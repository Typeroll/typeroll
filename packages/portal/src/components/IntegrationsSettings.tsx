// Every third-party tool of a site in one place (admin only). The list comes
// from descriptions, so a new tool appears here without a change.

import { useEffect, useMemo, useState } from 'react';
import { FORM_CONVERSION_KEYS } from '@typeroll/shared';
import ConversionStatus from './ConversionStatus';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';

type Use = 'pages' | 'forms' | 'blocks';
interface ToolField { key: string; label: string; secret: boolean; placeholder?: string; help?: string; used_for: Use[]; value?: string; set: boolean }
interface Tool {
  id: string; name: string; group: string; description?: string; docs?: string; source: 'bundled' | 'shared' | 'organization';
  does: Use[]; configured: boolean; on_site: boolean | null; in_forms: boolean | null; forms: Array<{ id: string; name: string }>; fields: ToolField[];
}
interface ConversionField { key: string; label: string; type: string; secret?: boolean; options?: string[]; help?: string; placeholder?: string; default?: unknown }

const GROUPS: Record<string, string> = { analytics: 'Analytics', advertising: 'Advertising', marketing: 'Marketing', sales: 'Sales', support: 'Support', content: 'Content', other: 'Other' };
const USES: Record<Use, string> = { pages: 'Pages', forms: 'Forms', blocks: 'Blocks' };
const PLACES: Record<Use, string> = { pages: 'on pages', forms: 'in forms', blocks: 'in blocks' };

async function call(url: string, method: string, body?: unknown) {
  const response = await fetch(url, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? `The request failed (${response.status})`);
  return data;
}

export default function IntegrationsSettings({ siteId }: { siteId: string }) {
  const base = `/api/sites/${siteId}/integrations`;
  const [tools, setTools] = useState<Tool[]>([]);
  const [enabled, setEnabled] = useState(false);
  const [canInstall, setCanInstall] = useState(false);
  const [state, setState] = useState<'loading' | 'ready' | string>('loading');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // Kept here: a card moves to another section when its tool is connected.
  const [messages, setMessages] = useState<Record<string, Message | null>>({});

  async function load() {
    try {
      const data = await call(base, 'GET');
      setTools(data.integrations); setEnabled(data.enabled); setCanInstall(data.can_install); setState('ready');
    } catch (error) { setState((error as Error).message); }
  }
  useEffect(() => { void load(); }, [siteId]);

  const shown = useMemo(() => {
    const text = query.trim().toLowerCase();
    return tools.filter((tool) => !text || `${tool.name} ${GROUPS[tool.group] ?? tool.group} ${tool.description ?? ''}`.toLowerCase().includes(text));
  }, [tools, query]);

  if (state === 'loading') return <p className="muted">Loading integrations…</p>;
  if (state !== 'ready') return <p role="alert">{state}</p>;

  const connected = shown.filter((tool) => tool.configured);
  const groups = Object.keys(GROUPS).map((group) => ({ group, tools: shown.filter((tool) => !tool.configured && tool.group === group) })).filter((entry) => entry.tools.length);
  const card = (tool: Tool) => <ToolCard key={tool.id} tool={tool} siteId={siteId} off={!enabled} open={open === tool.id} canRemove={canInstall && tool.source === 'organization'}
    message={messages[tool.id]} setMessage={(message) => setMessages((old) => ({ ...old, [tool.id]: message }))}
    onToggle={() => setOpen(open === tool.id ? null : tool.id)} onChanged={load} />;

  return (
    <div className="stack" style={{ gap: '1.25rem' }}>
      {!enabled && tools.some((tool) => tool.configured) && (
        <div className="card row" role="status" style={{ alignItems: 'center', justifyContent: 'space-between', gap: '1rem' }}>
          <span>Integrations is turned off for this site. Nothing is added to pages and forms send nothing.</span>
          <button type="button" className="btn btn--primary" onClick={() => void call(`/api/sites/${siteId}/apps/integrations`, 'PUT', { enabled: true }).then(load, (error: Error) => setState(error.message))}>Turn on</button>
        </div>
      )}
      <label className="field"><span>Search</span>
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Mailchimp, analytics, chat…" />
      </label>
      {connected.length > 0 && <section className="stack" style={{ gap: '0.6rem' }}><h2 style={{ fontSize: '1.05rem', margin: 0 }}>Connected</h2>{connected.map(card)}</section>}
      {groups.map((entry) => (
        <section key={entry.group} className="stack" style={{ gap: '0.6rem' }}><h2 style={{ fontSize: '1.05rem', margin: 0 }}>{GROUPS[entry.group]}</h2>{entry.tools.map(card)}</section>
      ))}
      {!shown.length && <p className="muted">No tool matches “{query}”.</p>}
      <Conversions siteId={siteId} enabled={enabled} />
      {canInstall && (adding
        ? <AddTool onClose={() => setAdding(false)} onAdded={async (id) => { setAdding(false); setQuery(''); await load(); setOpen(id); }} />
        : <div><button type="button" className="btn" onClick={() => setAdding(true)}>Add another tool</button></div>)}
    </div>
  );
}

interface Message { text: string; error?: boolean }

function ToolCard({ tool, siteId, off, open, canRemove, onToggle, onChanged, message, setMessage }: { tool: Tool; siteId: string; off: boolean; open: boolean; canRemove: boolean; onToggle: () => void; onChanged: () => Promise<void>; message?: Message | null; setMessage: (message: Message | null) => void }) {
  const url = `/api/sites/${siteId}/integrations/${tool.id}`;
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => { setValues({}); }, [tool]);

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true); setMessage(null);
    try { await action(); await onChanged(); setMessage({ text: done }); }
    catch (error) { setMessage({ text: (error as Error).message, error: true }); }
    finally { setBusy(false); }
  }
  const publishes = tool.does.includes('pages') || tool.does.includes('blocks');
  // Only what the changed values are for: a key for forms needs no publication.
  const changed = new Set(tool.fields.filter((field) => field.key in values).flatMap((field) => field.used_for));
  const saved = ['Saved.', ...(changed.has('pages') || changed.has('blocks') ? ['Publish the site to show the change on pages.'] : []),
    ...(changed.has('forms') ? ['Add it to a form under Forms → Actions.'] : [])].join(' ');

  return (
    <div className="card stack" data-integration={tool.id} style={{ gap: '0.75rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem' }}>
        <div>
          <h3 style={{ fontSize: '1rem', margin: 0 }}>
            {tool.name}{' '}
            {tool.on_site && <span className="badge badge--on" style={{ fontSize: '.7rem' }}>On pages</span>}{' '}
            {tool.in_forms && <span className="badge badge--on" style={{ fontSize: '.7rem' }}>Ready for forms</span>}{' '}
            {tool.configured && !off && !tool.on_site && !tool.in_forms && <span className="badge badge--off" style={{ fontSize: '.7rem' }}>Not complete</span>}
          </h3>
          <p className="muted text-sm" style={{ margin: '0.25rem 0 0' }}>
            {tool.description ? `${tool.description} ` : ''}Used {tool.does.map((use) => PLACES[use]).join(' and ')}.
            {tool.source === 'organization' ? ' Added by your organization.' : ''}
          </p>
        </div>
        <button type="button" className={tool.configured ? 'btn btn--ghost' : 'btn'} aria-expanded={open} onClick={onToggle}>{open ? 'Close' : tool.configured ? 'Edit' : 'Connect'}</button>
      </div>
      {open && (
        <form className="stack" style={{ gap: '0.6rem', borderTop: '1px solid var(--border, #e5e7eb)', paddingTop: '0.75rem' }}
          onSubmit={(e) => { e.preventDefault(); void run(() => call(url, 'PUT', { values }), saved); }}>
          {tool.fields.map((field) => (
            <label key={field.key} className="field"><span>{field.label}{tool.does.length > 1 ? ` (${field.used_for.map((use) => USES[use].toLowerCase()).join(', ')})` : ''}</span>
              <input type={field.secret ? 'password' : 'text'} autoComplete="off" disabled={busy}
                placeholder={field.secret && field.set ? 'Saved. Enter a new one to replace it.' : field.placeholder}
                value={values[field.key] ?? field.value ?? ''} onChange={(e) => setValues((old) => ({ ...old, [field.key]: e.target.value }))} />
              {field.help && <span className="text-sm muted">{field.help}</span>}
            </label>
          ))}
          {tool.docs && <p className="text-sm" style={{ margin: 0 }}><a href={tool.docs} target="_blank" rel="noreferrer">Where do I find this?</a></p>}
          {tool.forms.length > 0 && <p className="text-sm muted" style={{ margin: 0 }}>Used by {tool.forms.map((form, i) => <span key={form.id}>{i ? ', ' : ''}<a href={`/app/sites/${siteId}/forms/${form.id}`}>{form.name}</a></span>)}.</p>}
          <div className="row" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
            <button type="submit" className="btn btn--primary" disabled={busy || !Object.keys(values).length}>{busy ? 'Saving…' : 'Save'}</button>
            {tool.configured && <button type="button" className="btn btn--ghost" disabled={busy} onClick={async () => {
              if (!tool.forms.length || await confirmInPage(dangerConfirmation(`Disconnect ${tool.name}?`, `${tool.forms.length} form${tool.forms.length > 1 ? 's' : ''} will stop sending to ${tool.name}.`, 'Disconnect'))) void run(() => call(url, 'DELETE'), publishes ? 'Disconnected. Publish the site to remove it from pages.' : 'Disconnected.');
            }}>Disconnect</button>}
            {canRemove && <button type="button" className="btn btn--ghost" disabled={busy} onClick={async () => {
              if (await confirmInPage(dangerConfirmation(`Remove ${tool.name} from every site in your organization?`, 'It is no longer offered to any of them.', `Remove ${tool.name}`))) void run(() => call(`/api/orgs/integrations/${tool.id}`, 'DELETE'), 'Removed.');
            }}>Remove tool</button>}
          </div>
        </form>
      )}
      {message && <p role={message.error ? 'alert' : 'status'} className="text-sm" style={{ margin: 0, color: message.error ? 'var(--danger, #dc2626)' : 'var(--success, #16a34a)' }}>{message.text}</p>}
    </div>
  );
}

function AddTool({ onClose, onAdded }: { onClose: () => void; onAdded: (id: string) => Promise<void> }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function add() {
    setBusy(true); setError('');
    let description: unknown;
    try { description = JSON.parse(text); } catch { setError('That is not valid JSON.'); setBusy(false); return; }
    try { const data = await call('/api/orgs/integrations', 'POST', { description }); await onAdded(data.connector.id); }
    catch (e) { setError((e as Error).message); setBusy(false); }
  }
  return (
    <div className="card stack" style={{ gap: '0.75rem' }}>
      <h2 style={{ fontSize: '1.05rem', margin: 0 }}>Add another tool</h2>
      <p className="muted text-sm" style={{ margin: 0 }}>
        Paste the tool’s description file. It becomes available to every site in your organization. Only use files you trust: the file decides what is added to your pages and where form data is sent.{' '}
        <a href="https://typeroll.com/docs/apps/integration-descriptions/" target="_blank" rel="noreferrer">How to write one</a>
      </p>
      <label className="field"><span>Description file</span><textarea rows={12} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} style={{ fontFamily: 'var(--font-mono, monospace)' }} /></label>
      {error && <p role="alert" className="text-sm" style={{ margin: 0, color: 'var(--danger, #dc2626)' }}>{error}</p>}
      <div className="row" style={{ gap: '0.5rem' }}>
        <button type="button" className="btn btn--primary" disabled={busy || !text.trim()} onClick={() => void add()}>{busy ? 'Adding…' : 'Add tool'}</button>
        <button type="button" className="btn btn--ghost" onClick={onClose}>Cancel</button>
      </div>
    </div>
  );
}

/** Form conversions: not a tool of its own, it reports through Meta, GA4 and Tag Manager. */
function Conversions({ siteId, enabled }: { siteId: string; enabled: boolean }) {
  const url = `/api/sites/${siteId}/apps/integrations`;
  const [fields, setFields] = useState<ConversionField[]>([]);
  const [saved, setSaved] = useState<Record<string, unknown>>({});
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  useEffect(() => {
    const keys = new Set<string>(Object.values(FORM_CONVERSION_KEYS));
    call(url, 'GET').then((data) => { setFields(data.fields.filter((f: ConversionField) => keys.has(f.key))); setSaved(data.state.config); }, () => undefined);
  }, [siteId]);
  if (!enabled || !fields.length) return null;
  async function save() {
    setMessage(null);
    try { const data = await call(url, 'PUT', { enabled: true, config: values }); setSaved(data.state.config); setValues({}); setMessage({ text: 'Saved. Publish the site to use the change.' }); }
    catch (error) { setMessage({ text: (error as Error).message, error: true }); }
  }
  return (
    <details className="card">
      <summary style={{ fontWeight: 600 }}>Form conversions</summary>
      <div className="stack" style={{ gap: '0.6rem', marginTop: '0.75rem' }}>
        {fields.map((field) => {
          const stored = saved[field.key];
          const current = values[field.key] ?? (field.secret ? '' : stored);
          const set = (value: unknown) => setValues((old) => ({ ...old, [field.key]: value }));
          return (
            <label key={field.key} className="field"><span>{field.label}</span>
              {field.type === 'boolean' ? <input type="checkbox" checked={current === true} onChange={(e) => set(e.target.checked)} />
                : field.type === 'select' ? <select value={String(current || field.default || '')} onChange={(e) => set(e.target.value)}>{(field.options ?? []).map((option) => <option key={option} value={option}>{option}</option>)}</select>
                : <input type={field.secret ? 'password' : 'text'} autoComplete="off" value={String(current ?? '')} onChange={(e) => set(e.target.value)}
                    placeholder={field.secret && (stored as { set?: boolean } | undefined)?.set ? 'Saved. Enter a new one to replace it.' : field.placeholder} />}
              {field.help && <span className="text-sm muted">{field.help}</span>}
            </label>
          );
        })}
        <div><button type="button" className="btn" disabled={!Object.keys(values).length} onClick={() => void save()}>Save</button></div>
        {message && <p role={message.error ? 'alert' : 'status'} className="text-sm" style={{ margin: 0 }}>{message.text}</p>}
        <ConversionStatus siteId={siteId} />
      </div>
    </details>
  );
}
