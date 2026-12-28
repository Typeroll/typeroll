// Sidebar + main area for /app/sites/{id}/templates. Lists templates,
// lets the user create a new one (modal-free — name + label inline),
// and links to the editor at /app/sites/{id}/templates/{templateId}.

import { useEffect, useState } from 'react';
import { announceSaved } from './saved-notice';
import type { PageTemplate } from '@typeroll/shared';
import { Plus, FileSymlink, Trash2 } from 'lucide-react';
import { confirmInPage } from '../lib/confirm-dialog';
import { useContentT, withContentLabels, type ContentKey } from './content-i18n';
import { dangerQuestion } from './template-rich-text';

const STARTERS = ['custom', 'article', 'blog', 'checklist', 'team', 'events', 'products', 'profile', 'landing'] as const;

function TemplateList({ siteId }: { siteId: string }) {
  const t = useContentT();
  const [templates, setTemplates] = useState<PageTemplate[]>([]);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [starter, setStarter] = useState('custom');
  const [error, setError] = useState<string | null>(null);

  async function refresh(): Promise<void> {
    const res = await fetch(`/api/sites/${siteId}/templates`);
    if (res.ok) {
      const body = await res.json() as { templates: PageTemplate[] };
      setTemplates(body.templates);
    }
  }

  useEffect(() => { void refresh(); }, [siteId]);

  async function create(): Promise<void> {
    setError(null);
    const name = newName.trim();
    if (!name) { setError(t('content.templates.list.name_required')); return; }
    const res = await fetch(`/api/sites/${siteId}/templates`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name,
        label: newLabel.trim() || name,
        applies_to: 'any',
        status: 'draft',
        starter,
      }),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({})) as { error?: string };
      setError(j.error ?? t('content.templates.list.create_failed', { status: res.status }));
      return;
    }
    const created = await res.json() as PageTemplate;
    window.location.href = `/app/sites/${siteId}/templates/${created.id}`;
  }

  async function remove(id: string): Promise<void> {
    if (!await confirmInPage(dangerQuestion(t, t('content.templates.list.delete_title', { name: id }), t('content.templates.list.delete_body'), t('content.templates.list.delete_confirm')))) return;
    const res = await fetch(`/api/sites/${siteId}/templates?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (res.ok) { await refresh(); announceSaved({ action: 'deleted' }); }
    else { const body = await res.json(); setError(body.error ?? t('content.templates.list.delete_failed')); }
  }

  return (
    <div style={shell}>
      <header className="app-header" style={head}>
        <h1 style={{ margin: 0 }}>{t('content.templates.list.title')}</h1>
        <button type="button" onClick={() => setCreating(true)} style={primaryBtn}>
          <Plus size={14} /> {t('content.templates.list.new')}
        </button>
      </header>

      <p style={muted}>
        {t('content.templates.list.intro')}
      </p>

      {creating && (
        <div style={createCard}>
          <h3 style={{ marginTop: 0 }}>{t('content.templates.list.new')}</h3>
          <label style={fieldLabel}>{t('content.templates.list.id_label')}
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              style={input}
              placeholder="blog-post"
              autoFocus
            />
          </label>
          <label style={fieldLabel}>{t('content.common.label')}
            <input
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
              style={input}
              placeholder={t('content.templates.list.label_placeholder')}
            />
          </label>
          <label style={fieldLabel}>{t('content.templates.list.starting_layout')}
            <select style={input} value={starter} onChange={event => setStarter(event.target.value)}>
              {STARTERS.map(kind => <option key={kind} value={kind}>{t(`content.templates.list.starter.${kind}` as ContentKey)}</option>)}
            </select>
          </label>
          {error && <p style={errorMsg}>{error}</p>}
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button type="button" onClick={create} style={primaryBtn}>{t('content.common.create')}</button>
            <button type="button" onClick={() => setCreating(false)} style={secondaryBtn}>{t('content.common.cancel')}</button>
          </div>
        </div>
      )}

      {templates.length === 0 && !creating && (
        <p style={muted}>{t('content.templates.list.empty')}</p>
      )}

      {!creating && error && <p role="alert" style={errorMsg}>{error}</p>}
      <ul style={list}>
        {templates.map((template) => (
          <li key={template.id} style={row}>
            <FileSymlink size={16} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <a href={`/app/sites/${siteId}/templates/${template.id}`} style={rowTitle}>
                {template.label}
              </a>
              <div style={rowMeta}>
                {template.name} · {template.status === 'published' ? t('content.templates.status.published') : template.status === 'draft' ? t('content.templates.status.draft') : template.status} · {t('content.templates.list.block_count', { count: template.blocks.length })}
              </div>
            </div>
            <button type="button" onClick={() => remove(template.id)} style={iconBtn} title={t('content.common.delete')}>
              <Trash2 size={14} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default withContentLabels(TemplateList);

const shell: React.CSSProperties = {
  maxWidth: 760, color: 'var(--color-text)',
};
const head: React.CSSProperties = { marginBottom: '1rem' };
const muted: React.CSSProperties = {
  color: 'var(--color-text-muted)', fontSize: '.9rem', margin: '0 0 1rem',
};
const createCard: React.CSSProperties = {
  background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 8,
  padding: '1rem', marginBottom: '1rem',
};
const fieldLabel: React.CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 4, marginBottom: '.75rem',
  fontSize: '.85rem', color: 'var(--color-text-muted)',
};
// 16px text and 44px targets: iOS Safari does not zoom into the form on focus.
const input: React.CSSProperties = {
  minHeight: 44, padding: '.5rem .65rem', background: 'var(--color-surface)', color: 'var(--color-text)',
  border: '1px solid var(--color-border)', borderRadius: 6, fontSize: '1rem',
};
const list: React.CSSProperties = { listStyle: 'none', padding: 0, margin: 0 };
const row: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 12,
  padding: '.6rem .75rem', borderBottom: '1px solid var(--color-border)',
};
const rowTitle: React.CSSProperties = {
  color: 'var(--color-text)', textDecoration: 'none', fontWeight: 500, overflowWrap: 'anywhere',
};
const rowMeta: React.CSSProperties = { fontSize: '.75rem', color: 'var(--color-text-muted)', marginTop: 2 };
const primaryBtn: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 4,
  padding: '.4rem .8rem', background: 'var(--color-primary)', color: '#fff',
  border: 'none', borderRadius: 6, cursor: 'pointer', fontSize: '.85rem',
};
const secondaryBtn: React.CSSProperties = {
  padding: '.4rem .8rem', background: 'transparent', color: 'var(--color-text)',
  border: '1px solid var(--color-border)', borderRadius: 6, cursor: 'pointer', fontSize: '.85rem',
};
const iconBtn: React.CSSProperties = {
  background: 'none', border: 'none', color: 'var(--color-text-muted)', cursor: 'pointer', padding: 4,
};
const errorMsg: React.CSSProperties = { color: 'var(--color-danger)', fontSize: '.85rem', margin: 0 };
