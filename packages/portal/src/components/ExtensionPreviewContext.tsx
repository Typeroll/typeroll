import { useId, useState } from 'react';
import { englishContent, useContentT, type ContentT } from './content-i18n';

/** The URL values typed for a preview, or what is wrong with them. */
export function parsePreviewContext(text: string, t: ContentT = englishContent): { values: Record<string, string> } | { error: string } {
  if (!text.trim()) return { values: {} };
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return { error: t('content.fields.preview_context.invalid_json') }; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: t('content.fields.preview_context.not_object') };
  if (Object.values(parsed).some((value) => typeof value !== 'string')) return { error: t('content.fields.preview_context.not_strings') };
  return { values: parsed as Record<string, string> };
}

/**
 * URL values an Extension block reads from the visitor's address, set by hand
 * for the editor's preview. They are never saved with the block.
 */
export default function ExtensionPreviewContext({ values, onApply }: { values: Record<string, string>; onApply: (values: Record<string, string>) => void }) {
  const t = useContentT();
  const id = useId();
  const [text, setText] = useState(() => Object.keys(values).length ? JSON.stringify(values, null, 2) : '');
  const [error, setError] = useState('');
  const [applied, setApplied] = useState(false);
  function apply() {
    const result = parsePreviewContext(text, t);
    setApplied('values' in result);
    if ('error' in result) { setError(result.error); document.getElementById(id)?.focus(); return; }
    setError('');
    onApply(result.values);
  }
  return (
    <details className="extension-preview-context">
      <summary>{t('content.fields.preview_context.summary')}</summary>
      <label htmlFor={id}>{t('content.fields.preview_context.label')}</label>
      <textarea id={id} rows={4} value={text} placeholder={'{"city": "oslo"}'} spellCheck={false} autoCapitalize="none" autoComplete="off"
        aria-invalid={error ? true : undefined} aria-describedby={`${id}-help${error ? ` ${id}-error` : ''}`}
        onChange={(event) => { setText(event.target.value); setError(''); setApplied(false); }} />
      {error && <p id={`${id}-error`} role="alert" className="extension-preview-context__error">{error}</p>}
      <p id={`${id}-help`}>{t('content.fields.preview_context.help')}</p>
      <button type="button" onClick={apply}>{t('content.fields.preview_context.apply')}</button>
      <span role="status">{applied ? t('content.fields.preview_context.applied') : ''}</span>
    </details>
  );
}
