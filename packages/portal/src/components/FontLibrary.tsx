// The site's Fonts library: upload your own font files (with a licence
// confirmation), see each family in its own font, which roles use it, and
// edit or delete files. Catalog fonts need no upload; they are chosen in the
// site settings.

import { useEffect, useId, useState } from 'react';
import { announceSaved } from './saved-notice';
import { MAX_FONT_UPLOAD_BYTES, fontSampleText, type SiteFontFile, type SiteFontRole } from '@typeroll/shared';
import {
  ACCEPTED_FONT_FILES, describeInspected, emptyUploadDraft, fontApiError, fontFormatLabel, fontPatch, formatBytes, formatFontWeight,
  groupFontFamilies, prefillFromInspect, rolesLabel, uploadFormData, uploadProblems, weightInput, type FontFamilyGroup, type InspectedFont, type UploadDraft,
} from './font-library-model';
import { previewFontStack } from './font-picker-model';
import { ensureUploadFaces, loadSiteFontLibrary, setSiteFontLibrary, type SiteFontLibrary } from './font-preview';
import type { MediaTranslator } from '../lib/media/media-words';
import { useMediaWords } from './use-media-words';
import type { Labels } from '../i18n/client';

interface Props {
  siteId: string;
  /** Who may upload, edit and delete: the same people who edit the site settings. */
  canEdit: boolean;
  language?: string;
  /** Server-loaded library; without it the page loads it itself. */
  initial?: SiteFontLibrary | null;
  /** The page's words in the person's language (labelsFor(language, 'media.')); English without them. */
  labels?: Labels | null;
}

type EditDraft = { family: string; weight: string; style: 'normal' | 'italic'; category: '' | 'sans' | 'serif'; licence_note: string };

export default function FontLibrary({ siteId, canEdit, language, initial, labels }: Props) {
  const t = useMediaWords(labels);
  const api = `/api/sites/${encodeURIComponent(siteId)}/fonts`;
  const domId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const sample = fontSampleText(language);
  const [library, setLibrary] = useState<SiteFontLibrary | null>(initial ?? null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<UploadDraft>(emptyUploadDraft);
  const [inspected, setInspected] = useState<InspectedFont | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [touched, setTouched] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [fileInputKey, setFileInputKey] = useState(0);
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState<{ id: string; draft: EditDraft } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (initial) return;
    let cancelled = false;
    fetch(api, { headers: { accept: 'application/json' } })
      .then(async response => {
        const body = await response.json().catch(() => ({})) as Partial<SiteFontLibrary> & { error?: string };
        if (cancelled) return;
        if (!response.ok || !Array.isArray(body.fonts)) setLoadError(body.error ?? t('media.fonts.loading_failed_status', { status: response.status }));
        else update({ fonts: body.fonts, used_by: body.used_by ?? {} });
      })
      .catch(error => { if (!cancelled) setLoadError(error instanceof Error ? error.message : t('media.fonts.loading_failed')); });
    return () => { cancelled = true; };
  }, [api, initial]);

  useEffect(() => { if (library) ensureUploadFaces(siteId, library.fonts); }, [siteId, library]);

  function update(next: SiteFontLibrary) {
    setLibrary(next);
    setSiteFontLibrary(siteId, next);
  }

  async function refresh() {
    const next = await loadSiteFontLibrary(siteId, { refresh: true });
    update(next);
  }

  async function chooseFile(file: File | null) {
    setUploadError('');
    setInspected(null);
    const next = { ...draft, file };
    setDraft(next);
    if (!file || uploadProblems(next).file) return;
    setInspecting(true);
    try {
      const data = new FormData();
      data.set('file', file);
      const response = await fetch(`${api}/inspect`, { method: 'POST', body: data, headers: { accept: 'application/json' } });
      const body = await response.json().catch(() => ({})) as { info?: InspectedFont; error?: string; code?: string };
      if (!response.ok || !body.info) { setUploadError(fontApiError(body, response.status, 'reading', t)); return; }
      setInspected(body.info);
      setDraft(current => current.file === file ? prefillFromInspect(current, body.info!) : current);
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : t('media.fonts.failed_plain.reading'));
    } finally {
      setInspecting(false);
    }
  }

  const problems = uploadProblems(draft, t);
  const show = (key: keyof typeof problems) => touched && problems[key];

  async function upload(event: React.FormEvent) {
    event.preventDefault();
    setTouched(true);
    setNotice('');
    if (Object.keys(problems).length) return;
    setUploading(true);
    setUploadError('');
    try {
      const response = await fetch(api, { method: 'POST', body: uploadFormData(draft), headers: { accept: 'application/json' } });
      const body = await response.json().catch(() => ({})) as { font?: SiteFontFile; error?: string; code?: string };
      if (!response.ok || !body.font) { setUploadError(fontApiError(body, response.status, 'uploading', t)); return; }
      update({ fonts: [...(library?.fonts ?? []), body.font], used_by: library?.used_by ?? {} });
      setNotice(t('media.fonts.uploaded_notice', { family: body.font.family, weight: formatFontWeight(body.font, t) }));
      setDraft(emptyUploadDraft());
      setInspected(null);
      setTouched(false);
      setFileInputKey(key => key + 1);
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : t('media.fonts.failed_plain.uploading'));
    } finally {
      setUploading(false);
    }
  }

  async function saveEdit(file: SiteFontFile) {
    if (!editing) return;
    const patch = fontPatch(file, editing.draft);
    if (!patch) { setEditing(null); return; }
    setBusy(file.id);
    setRowError(null);
    try {
      const response = await fetch(`${api}/${encodeURIComponent(file.id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', accept: 'application/json' }, body: JSON.stringify(patch) });
      const body = await response.json().catch(() => ({})) as { font?: SiteFontFile; error?: string; code?: string };
      if (!response.ok || !body.font) { setRowError({ id: file.id, message: fontApiError(body, response.status, 'saving', t) }); return; }
      setEditing(null);
      announceSaved();
      if (patch.family) await refresh();
      else update({ fonts: (library?.fonts ?? []).map(existing => existing.id === file.id ? body.font! : existing), used_by: library?.used_by ?? {} });
    } catch (error) {
      setRowError({ id: file.id, message: error instanceof Error ? error.message : t('media.fonts.failed_plain.saving') });
    } finally {
      setBusy(null);
    }
  }

  async function remove(file: SiteFontFile) {
    setBusy(file.id);
    setRowError(null);
    setNotice('');
    try {
      const response = await fetch(`${api}/${encodeURIComponent(file.id)}`, { method: 'DELETE', headers: { accept: 'application/json' } });
      const body = await response.json().catch(() => ({})) as { deleted?: boolean; warning?: string; error?: string; code?: string };
      if (!response.ok || !body.deleted) { setRowError({ id: file.id, message: fontApiError(body, response.status, 'deleting', t) }); return; }
      setConfirmDelete(null);
      setNotice(body.warning ? t('media.fonts.deleted_warning', { warning: body.warning }) : t('media.fonts.deleted_notice', { family: file.family, weight: formatFontWeight(file, t) }));
      update({ fonts: (library?.fonts ?? []).filter(existing => existing.id !== file.id), used_by: library?.used_by ?? {} });
    } catch (error) {
      setRowError({ id: file.id, message: error instanceof Error ? error.message : t('media.fonts.failed_plain.deleting') });
    } finally {
      setBusy(null);
    }
  }

  const groups = library ? groupFontFamilies(library.fonts, library.used_by) : [];
  const [introBefore = '', introAfter = ''] = t('media.fonts.intro').split('{link}');

  return (
    <div className="font-library stack">
      <style dangerouslySetInnerHTML={{ __html: FONT_LIBRARY_CSS }} />
      <div className="app-header"><h1>{t('media.fonts.heading')}</h1></div>
      <p className="muted fl-intro">
        {introBefore}<a href={`/app/sites/${encodeURIComponent(siteId)}/settings?section=design`}>{t('media.fonts.settings_path')}</a>{introAfter}
      </p>

      {notice && <p className="fl-notice" role="status">{notice}</p>}

      {canEdit ? (
        <form className="card stack fl-upload" onSubmit={upload} noValidate aria-labelledby={`${domId}-upload`}>
          <h2 id={`${domId}-upload`}>{t('media.fonts.upload.heading')}</h2>
          <div className="field">
            <label htmlFor={`${domId}-file`}>{t('media.fonts.upload.file')}</label>
            {/* The native input, invisible over a styled button: its label, keyboard focus, file dialog and drop target stay the browser's own. */}
            <div className="fl-file">
              <span className="fl-file__control">
                <input key={fileInputKey} id={`${domId}-file`} className="fl-file__input" type="file" accept={ACCEPTED_FONT_FILES} aria-describedby={`${domId}-file-help${show('file') ? ` ${domId}-file-error` : ''}`}
                  aria-invalid={!!show('file') || undefined} onChange={event => void chooseFile(event.target.files?.[0] ?? null)} />
                <span className="btn btn--secondary btn--sm fl-file__button" aria-hidden="true">{draft.file ? t('media.fonts.upload.choose_another') : t('media.fonts.upload.choose_file')}</span>
              </span>
              <span className="fl-file__name" aria-hidden="true">{draft.file ? `${draft.file.name} · ${formatBytes(draft.file.size)}` : t('media.fonts.upload.no_file')}</span>
            </div>
            <p id={`${domId}-file-help`} className="muted text-sm">{t('media.fonts.upload.file_help', { limit: formatBytes(MAX_FONT_UPLOAD_BYTES) })}</p>
            {show('file') && <p id={`${domId}-file-error`} className="fl-error">{problems.file}</p>}
            {inspecting && <p className="muted text-sm" role="status">{t('media.fonts.upload.reading')}</p>}
            {inspected && <p className="muted text-sm" role="status">{t('media.fonts.upload.read_from_file', { description: describeInspected(inspected, t) })}</p>}
          </div>
          <div className="fl-grid">
            <div className="field">
              <label htmlFor={`${domId}-family`}>{t('media.fonts.family')}</label>
              <input id={`${domId}-family`} value={draft.family} maxLength={80} placeholder={t('media.fonts.upload.family_placeholder')} aria-invalid={!!show('family') || undefined}
                onChange={event => setDraft({ ...draft, family: event.target.value })} />
              {show('family') && <p className="fl-error">{problems.family}</p>}
            </div>
            <div className="field">
              <label htmlFor={`${domId}-weight`}>{t('media.fonts.weight')}</label>
              <input id={`${domId}-weight`} value={draft.weight} inputMode="numeric" aria-describedby={`${domId}-weight-help`} aria-invalid={!!show('weight') || undefined}
                onChange={event => setDraft({ ...draft, weight: event.target.value })} />
              <p id={`${domId}-weight-help`} className="muted text-sm">{t('media.fonts.upload.weight_help')}</p>
              {show('weight') && <p className="fl-error">{problems.weight}</p>}
            </div>
            <div className="field">
              <label htmlFor={`${domId}-style`}>{t('media.fonts.style')}</label>
              <select id={`${domId}-style`} value={draft.style} onChange={event => setDraft({ ...draft, style: event.target.value as UploadDraft['style'] })}>
                <option value="normal">{t('media.fonts.upright')}</option><option value="italic">{t('media.fonts.italic')}</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor={`${domId}-category`}>{t('media.fonts.fallback')}</label>
              <select id={`${domId}-category`} value={draft.category} onChange={event => setDraft({ ...draft, category: event.target.value as UploadDraft['category'] })}>
                <option value="">{t('media.fonts.automatic')}</option><option value="sans">{t('media.fonts.category.sans')}</option><option value="serif">{t('media.fonts.category.serif')}</option>
              </select>
            </div>
          </div>
          <div className="field">
            <label className="fl-check">
              <input type="checkbox" checked={draft.licence_confirmed} aria-invalid={!!show('licence') || undefined} aria-describedby={show('licence') ? `${domId}-licence-error` : undefined}
                onChange={event => setDraft({ ...draft, licence_confirmed: event.target.checked })} />
              <span>{t('media.fonts.upload.licence_confirm')}</span>
            </label>
            {show('licence') && <p id={`${domId}-licence-error`} className="fl-error">{problems.licence}</p>}
          </div>
          <div className="field">
            <label htmlFor={`${domId}-note`}>{t('media.fonts.licence_note')} <span className="muted">{t('media.fonts.optional')}</span></label>
            <input id={`${domId}-note`} value={draft.licence_note} maxLength={500} placeholder={t('media.fonts.upload.licence_placeholder')}
              onChange={event => setDraft({ ...draft, licence_note: event.target.value })} />
          </div>
          {uploadError && <p className="fl-error" role="alert">{uploadError}</p>}
          <div><button type="submit" className="btn" disabled={uploading || inspecting}>{uploading ? t('media.upload.uploading') : t('media.fonts.upload.submit')}</button></div>
        </form>
      ) : (
        <p className="muted">{t('media.fonts.admin_only')}</p>
      )}

      {loadError ? <p className="fl-error" role="alert">{t('media.fonts.load_error', { error: loadError })}</p>
        : !library ? <p className="muted">{t('media.fonts.loading')}</p>
        : groups.length === 0 ? (
          <div className="card stack fl-empty">
            <h2>{t('media.fonts.empty.title')}</h2>
            <p>{t('media.fonts.empty.catalog')}</p>
            <p>{t('media.fonts.empty.upload')}</p>
          </div>
        ) : groups.map(group => (
          <FamilyCard key={group.family} group={group} siteId={siteId} sample={sample} canEdit={canEdit} editing={editing} setEditing={setEditing}
            confirmDelete={confirmDelete} setConfirmDelete={setConfirmDelete} rowError={rowError} busy={busy} onSave={saveEdit} onDelete={remove} t={t} />
        ))}
    </div>
  );
}

function FamilyCard({ group, siteId, sample, canEdit, editing, setEditing, confirmDelete, setConfirmDelete, rowError, busy, onSave, onDelete, t }: {
  group: FontFamilyGroup; siteId: string; sample: { heading: string; body: string }; canEdit: boolean;
  editing: { id: string; draft: EditDraft } | null; setEditing: (value: { id: string; draft: EditDraft } | null) => void;
  confirmDelete: string | null; setConfirmDelete: (id: string | null) => void;
  rowError: { id: string; message: string } | null; busy: string | null;
  onSave: (file: SiteFontFile) => void; onDelete: (file: SiteFontFile) => void; t: MediaTranslator;
}) {
  const stack = previewFontStack(group.family, group.category);
  const [usedBefore = '', usedAfter = ''] = t('media.fonts.used_for').split('{roles}');
  const headingId = `family-${group.family.replace(/[^a-zA-Z0-9]+/g, '-')}`;
  return (
    <section className="card stack fl-family" aria-labelledby={headingId}>
      <div className="fl-family__head">
        <h2 id={headingId}>{group.family}</h2>
        <span className="muted text-sm">
          {t('media.fonts.files_count', { count: group.files.length })}
          {group.category ? ` · ${group.category === 'serif' ? t('media.fonts.category.serif') : t('media.fonts.category.sans')}` : ''}
        </span>
      </div>
      <div className="fl-preview" style={{ fontFamily: stack }}>
        <p className="fl-preview__heading">{sample.heading}</p>
        <p className="fl-preview__body">{sample.body}</p>
      </div>
      <p className="text-sm" style={{ margin: 0 }}>
        {group.roles.length
          ? <>{usedBefore}<strong>{rolesLabel(group.roles, t)}</strong>{usedAfter}</>
          : <>{t('media.fonts.not_used')} <a href={`/app/sites/${encodeURIComponent(siteId)}/settings?section=design`}>{t('media.fonts.choose_in_typography')}</a>.</>}
      </p>
      <div className="fl-table-wrap">
        <table className="fl-table">
          <thead><tr><th scope="col">{t('media.fonts.col.weight')}</th><th scope="col">{t('media.fonts.col.size')}</th><th scope="col">{t('media.fonts.col.format')}</th><th scope="col">{t('media.fonts.col.licence')}</th>{canEdit && <th scope="col"><span className="fl-sr">{t('media.fonts.col.actions')}</span></th>}</tr></thead>
          <tbody>
            {group.files.map(file => {
              const [min] = Array.isArray(file.weight) ? file.weight : [file.weight];
              const isEditing = editing?.id === file.id;
              return (
                <tr key={file.id}>
                  <td>
                    <span className="fl-weight" style={{ fontFamily: stack, fontWeight: Array.isArray(file.weight) ? 400 : min, fontStyle: file.style }}>{formatFontWeight(file, t)}</span>
                    {isEditing && editing && <EditForm t={t} file={file} draft={editing.draft} busy={busy === file.id}
                      onChange={draft => setEditing({ id: file.id, draft })} onCancel={() => setEditing(null)} onSave={() => onSave(file)} />}
                    {confirmDelete === file.id && (
                      <div className="fl-confirm" role="alertdialog" aria-label={t('media.fonts.delete_label', { family: group.family, weight: formatFontWeight(file, t) })}>
                        <p>
                          {t('media.fonts.delete_question', { family: group.family, weight: formatFontWeight(file, t) })}{' '}
                          {group.roles.length ? `${t('media.fonts.delete_roles', { count: group.roles.length, roles: rolesLabel(group.roles, t) })} ` : ''}
                          {t('media.fonts.delete_consequence')}
                        </p>
                        <div className="fl-row">
                          <button type="button" className="btn btn--danger btn--sm" disabled={busy === file.id} onClick={() => onDelete(file)}>{busy === file.id ? t('media.delete.deleting') : t('media.delete')}</button>
                          <button type="button" className="btn btn--secondary btn--sm" onClick={() => setConfirmDelete(null)}>{t('media.cancel')}</button>
                        </div>
                      </div>
                    )}
                    {rowError?.id === file.id && <p className="fl-error" role="alert">{rowError.message}</p>}
                  </td>
                  <td>{formatBytes(file.file.bytes)}{file.original ? <span className="muted text-sm"> {t('media.fonts.original_size', { size: formatBytes(file.original.bytes) })}</span> : null}</td>
                  <td>{fontFormatLabel(file, t)}</td>
                  <td className="text-sm">{file.licence.note ? file.licence.note : <span className="muted">{t('media.fonts.confirmed')}</span>}</td>
                  {canEdit && (
                    <td className="fl-actions">
                      <button type="button" className="btn btn--ghost btn--sm" aria-label={t('media.fonts.edit_label', { family: group.family, weight: formatFontWeight(file, t) })} disabled={isEditing}
                        onClick={() => { setConfirmDelete(null); setEditing({ id: file.id, draft: { family: file.family, weight: weightInput(file.weight), style: file.style, category: file.category ?? '', licence_note: file.licence.note ?? '' } }); }}>{t('media.edit')}</button>
                      <button type="button" className="btn btn--ghost btn--sm" aria-label={t('media.fonts.delete_label', { family: group.family, weight: formatFontWeight(file, t) })}
                        onClick={() => { setEditing(null); setConfirmDelete(file.id); }}>{t('media.delete')}</button>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function EditForm({ file, draft, busy, onChange, onCancel, onSave, t }: {
  file: SiteFontFile; draft: EditDraft; busy: boolean; onChange: (draft: EditDraft) => void; onCancel: () => void; onSave: () => void; t: MediaTranslator;
}) {
  const id = `edit-${file.id.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <div className="fl-edit" role="group" aria-label={t('media.fonts.edit_label', { family: file.family, weight: formatFontWeight(file, t) })}>
      <div className="fl-grid">
        <div className="field"><label htmlFor={`${id}-family`}>{t('media.fonts.family')}</label><input id={`${id}-family`} value={draft.family} maxLength={80} onChange={event => onChange({ ...draft, family: event.target.value })} /></div>
        <div className="field"><label htmlFor={`${id}-weight`}>{t('media.fonts.weight')}</label><input id={`${id}-weight`} value={draft.weight} onChange={event => onChange({ ...draft, weight: event.target.value })} /></div>
        <div className="field"><label htmlFor={`${id}-style`}>{t('media.fonts.style')}</label>
          <select id={`${id}-style`} value={draft.style} onChange={event => onChange({ ...draft, style: event.target.value as EditDraft['style'] })}><option value="normal">{t('media.fonts.upright')}</option><option value="italic">{t('media.fonts.italic')}</option></select>
        </div>
        <div className="field"><label htmlFor={`${id}-category`}>{t('media.fonts.fallback')}</label>
          <select id={`${id}-category`} value={draft.category} onChange={event => onChange({ ...draft, category: event.target.value as EditDraft['category'] })}><option value="">{t('media.fonts.automatic')}</option><option value="sans">{t('media.fonts.category.sans')}</option><option value="serif">{t('media.fonts.category.serif')}</option></select>
        </div>
      </div>
      <div className="field"><label htmlFor={`${id}-note`}>{t('media.fonts.licence_note')}</label><input id={`${id}-note`} value={draft.licence_note} maxLength={500} onChange={event => onChange({ ...draft, licence_note: event.target.value })} /></div>
      <p className="muted text-sm" style={{ margin: 0 }}>{t('media.fonts.rename_note')}</p>
      <div className="fl-row">
        <button type="button" className="btn btn--sm" disabled={busy} onClick={onSave}>{busy ? t('media.saving') : t('media.save')}</button>
        <button type="button" className="btn btn--secondary btn--sm" onClick={onCancel}>{t('media.cancel')}</button>
      </div>
    </div>
  );
}

export const FONT_LIBRARY_CSS = `
.font-library { max-width: 960px; min-width: 0; }
.font-library h2 { font-size: 1.125rem; margin: 0; }
.fl-intro { max-width: 760px; margin: 0; }
.fl-file { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem .75rem; min-width: 0; }
.fl-file__control { position: relative; display: inline-flex; border-radius: var(--radius-md); }
.fl-file__control .fl-file__input { position: absolute; inset: 0; width: 100%; height: 100%; padding: 0; margin: 0; border: 0; opacity: 0; cursor: pointer; font-size: 0; }
.fl-file__button { pointer-events: none; min-height: 2.5rem; }
.fl-file__control:hover .fl-file__button { background: var(--color-bg); }
.fl-file__control:has(.fl-file__input:focus-visible) { outline: 2px solid var(--color-focus); outline-offset: 2px; }
.fl-file__control:has(.fl-file__input[aria-invalid="true"]) .fl-file__button { border-color: var(--color-danger); }
.fl-file__name { min-width: 0; font-size: .875rem; color: var(--color-text-muted); overflow-wrap: anywhere; }
.fl-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: .75rem; }
.fl-check { display: flex !important; align-items: flex-start; gap: .5rem; cursor: pointer; font-weight: 500; }
.fl-check input { width: auto; margin-top: 3px; }
.fl-error { color: var(--color-danger); font-size: .875rem; margin: 0; }
.fl-notice { margin: 0; padding: .6rem .85rem; border-radius: var(--radius-md); border: 1px solid var(--color-success); background: color-mix(in srgb, var(--color-success) 8%, var(--color-surface)); }
.fl-family__head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: .25rem 1rem; }
.fl-preview { padding: .75rem 1rem; border-radius: var(--radius-md); background: var(--color-bg); border: 1px solid var(--color-border); overflow-wrap: anywhere; }
.fl-preview p { margin: 0; }
.fl-preview__heading { font-size: 1.75rem; line-height: 1.2; font-weight: 700; }
.fl-preview__body { font-size: 1rem; line-height: 1.5; margin-top: .35rem !important; }
.fl-table-wrap { overflow-x: auto; }
.fl-table { width: 100%; border-collapse: collapse; font-size: .9rem; }
.fl-table th { text-align: left; font-size: .8rem; color: var(--color-text-muted); font-weight: 600; padding: .4rem .5rem; border-bottom: 1px solid var(--color-border); }
.fl-table td { padding: .5rem; border-bottom: 1px solid var(--color-border); vertical-align: top; }
.fl-weight { font-size: 1.05rem; }
.fl-actions { white-space: nowrap; text-align: right; }
.fl-edit, .fl-confirm { display: grid; gap: .6rem; margin-top: .6rem; padding: .75rem; border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-bg); min-width: 16rem; }
.fl-confirm p { margin: 0; }
.fl-row { display: flex; flex-wrap: wrap; gap: .5rem; }
.fl-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
`;
