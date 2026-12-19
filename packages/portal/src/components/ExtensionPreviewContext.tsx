import { useId, useState } from 'react';

/** The URL values typed for a preview, or what is wrong with them. */
export function parsePreviewContext(text: string): { values: Record<string, string> } | { error: string } {
  if (!text.trim()) return { values: {} };
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return { error: 'This is not valid JSON. Write it like {"city": "oslo"}.' }; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: 'Write a JSON object, like {"city": "oslo"}.' };
  if (Object.values(parsed).some((value) => typeof value !== 'string')) return { error: 'Every value must be a string, in quotes.' };
  return { values: parsed as Record<string, string> };
}

/**
 * URL values an Extension block reads from the visitor's address, set by hand
 * for the editor's preview. They are never saved with the block.
 */
export default function ExtensionPreviewContext({ values, onApply }: { values: Record<string, string>; onApply: (values: Record<string, string>) => void }) {
  const id = useId();
  const [text, setText] = useState(() => Object.keys(values).length ? JSON.stringify(values, null, 2) : '');
  const [error, setError] = useState('');
  const [applied, setApplied] = useState(false);
  function apply() {
    const result = parsePreviewContext(text);
    setApplied('values' in result);
    if ('error' in result) { setError(result.error); document.getElementById(id)?.focus(); return; }
    setError('');
    onApply(result.values);
  }
  return (
    <details className="extension-preview-context">
      <summary>URL values for the preview</summary>
      <label htmlFor={id}>URL context (JSON object)</label>
      <textarea id={id} rows={4} value={text} placeholder={'{"city": "oslo"}'} spellCheck={false} autoCapitalize="none" autoComplete="off"
        aria-invalid={error ? true : undefined} aria-describedby={`${id}-help${error ? ` ${id}-error` : ''}`}
        onChange={(event) => { setText(event.target.value); setError(''); setApplied(false); }} />
      {error && <p id={`${id}-error`} role="alert" className="extension-preview-context__error">{error}</p>}
      <p id={`${id}-help`}>Used by this preview only. Never saved with the block.</p>
      <button type="button" onClick={apply}>Apply to the preview</button>
      <span role="status">{applied ? 'Applied.' : ''}</span>
    </details>
  );
}
