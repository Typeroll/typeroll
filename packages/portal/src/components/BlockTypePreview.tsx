// Preview tab of the block type builder. The definition (saved or not) is
// rendered by the server's preview endpoint, through the shared renderer and
// sanitizer, beside the Site's other block types. Sample data starts from
// the schema and is edited with the same field widgets as the page editor.

import { useEffect, useMemo, useRef, useState } from 'react';
import { STYLE_TARGETS, sampleBlockData, type BlockPart, type BlockTypeProblem, type FieldDefinition } from '@typeroll/shared';
import { Monitor, Smartphone, Tablet } from 'lucide-react';
import FieldInput, { EditedBlockTypeContext } from './FieldInput';
import { useContentT } from './content-i18n';

type Width = 'mobile' | 'tablet' | 'desktop';
const WIDTHS: Record<Width, { px: number; label: 'content.block_types.preview.mobile' | 'content.block_types.preview.tablet' | 'content.block_types.preview.desktop'; icon: typeof Monitor }> = {
  mobile: { px: 390, label: 'content.block_types.preview.mobile', icon: Smartphone },
  tablet: { px: 768, label: 'content.block_types.preview.tablet', icon: Tablet },
  desktop: { px: 1280, label: 'content.block_types.preview.desktop', icon: Monitor },
};

export interface PreviewResult { ok?: boolean; html: string; css: string; document?: string; problems: BlockTypeProblem[] }

/**
 * The iframe document for a preview result: the server's standalone
 * `document` (site theme and CSS) when there is one, otherwise the fragment
 * in a plain shell.
 */
export function previewDocument(result: { html: string; css: string; document?: string }): string {
  if (result.document) return result.document;
  if (/^\s*(<!doctype|<html)/i.test(result.html)) return result.html;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>:root{--color-primary:#4f46e5;--color-primary-fg:#fff;--color-text:#0f172a;--color-text-light:#475569;--color-bg:#fff}
html,body{margin:0;background:#fff;color:#0f172a;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;line-height:1.5}
body{padding:1.25rem}img{max-width:100%;height:auto}a{color:#3730a3}
${result.css.replace(/<\/style/gi, '<\\/style')}</style></head><body>${result.html}</body></html>`;
}

/** The well-formed parts of a draft definition, for the sample's part style pickers. */
export function draftParts(value: unknown): BlockPart[] {
  if (!Array.isArray(value)) return [];
  return value.filter((part): part is BlockPart => !!part && typeof part === 'object'
    && typeof part.name === 'string' && typeof part.label === 'string' && typeof part.selector === 'string'
    && (STYLE_TARGETS as readonly unknown[]).includes(part.target));
}

/** Keep sample values for fields that still exist with the same type; new fields get samples. */
function mergeSample(schema: FieldDefinition[], previous: Record<string, unknown>, previousSchema: FieldDefinition[]): Record<string, unknown> {
  const fresh = sampleBlockData(schema);
  const out: Record<string, unknown> = {};
  for (const field of schema) {
    const before = previousSchema.find(candidate => candidate.name === field.name);
    out[field.name] = before && before.type === field.type && field.name in previous ? previous[field.name] : fresh[field.name];
  }
  return out;
}

export default function BlockTypePreview({ siteId, typeId, definition, schema, renderVersion }: {
  siteId: string;
  /** The saved type's id, once it has one. */
  typeId?: string;
  /** The definition as the API takes it. */
  definition: Record<string, unknown>;
  schema: FieldDefinition[];
  renderVersion?: number;
}) {
  const t = useContentT();
  const [width, setWidth] = useState<Width>('desktop');
  const [data, setData] = useState<Record<string, unknown>>(() => sampleBlockData(schema));
  const lastSchema = useRef(schema);
  const partsKey = JSON.stringify(definition.parts ?? null);
  const editedType = useMemo(() => ({ id: typeId ?? '', parts: draftParts(definition.parts) }), [typeId, partsKey]);
  const [result, setResult] = useState<PreviewResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [frameHeight, setFrameHeight] = useState(320);
  const [available, setAvailable] = useState(800);
  const frameBox = useRef<HTMLDivElement>(null);
  const iframe = useRef<HTMLIFrameElement>(null);

  const schemaKey = JSON.stringify(schema);
  useEffect(() => {
    setData(current => mergeSample(schema, current, lastSchema.current));
    lastSchema.current = schema;
  }, [schemaKey]);

  const requestKey = JSON.stringify({ definition, data, renderVersion });
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/sites/${siteId}/blocks/types/preview`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, signal: controller.signal,
          body: JSON.stringify({ definition, data, ...(renderVersion ? { render_version: renderVersion } : {}) }),
        });
        const body = await res.json().catch(() => ({})) as Partial<PreviewResult> & { error?: string };
        if (!res.ok) throw new Error(body.error ?? t('content.block_types.preview.failed', { status: res.status }));
        setResult({ ok: body.ok, html: body.html ?? '', css: body.css ?? '', document: body.document, problems: body.problems ?? [] });
        setError(null);
      } catch (e) {
        if (!controller.signal.aborted) setError((e as Error).message);
      }
    }, 350);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [siteId, requestKey]);

  useEffect(() => {
    const el = frameBox.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setAvailable(Math.max(1, el.clientWidth - 24)));
    observer.observe(el);
    setAvailable(Math.max(1, el.clientWidth - 24));
    return () => observer.disconnect();
  }, []);

  const doc = useMemo(() => result ? previewDocument(result) : '', [result]);
  const px = WIDTHS[width].px;
  const scale = Math.min(1, available / px);
  const errors = (result?.problems ?? []).filter(problem => problem.severity === 'error');

  return (
    <div className="bb-preview">
      <div style={{ minWidth: 0 }}>
        <div className="bb-widths" role="group" aria-label={t('content.block_types.preview.width')}>
          {(Object.keys(WIDTHS) as Width[]).map(key => {
            const Icon = WIDTHS[key].icon;
            return <button key={key} type="button" aria-pressed={width === key} onClick={() => setWidth(key)}>
              <Icon size={14} aria-hidden="true" /> {t(WIDTHS[key].label)} <span className="bb-help" style={{ fontSize: '.72rem' }}>{WIDTHS[key].px}px</span>
            </button>;
          })}
        </div>
        {error && <p role="alert" className="bb-status bb-status--error">{error}</p>}
        {errors.length > 0 && <p className="bb-status bb-status--error">{t('content.block_types.preview.has_errors', { count: errors.length })}</p>}
        <div ref={frameBox} className="bb-frame" style={{ height: frameHeight * scale + 24 }}>
          <div className="bb-frame__scaler" style={{ width: px, transform: scale < 1 ? `scale(${scale})` : undefined }}>
            {/* A new frame for each document, so edits add no steps to the browser history. */}
            <iframe
              key={doc}
              ref={iframe}
              title={t('content.block_types.preview.frame_title')}
              srcDoc={doc}
              // No scripts run in the preview; same origin only lets the editor measure its height.
              sandbox="allow-same-origin"
              style={{ width: px, height: frameHeight }}
              onLoad={() => {
                const height = iframe.current?.contentDocument?.documentElement.scrollHeight;
                if (height) setFrameHeight(Math.max(200, Math.min(height + 4, 4000)));
              }}
            />
          </div>
        </div>
      </div>
      <section className="bb-sample" aria-label={t('content.block_types.preview.sample')}>
        <h3>{t('content.block_types.preview.sample')}</h3>
        <p className="bb-help" style={{ margin: '0 0 .75rem' }}>{t('content.block_types.preview.sample_help')}</p>
        {schema.length === 0 && <p className="bb-help">{t('content.block_types.preview.no_fields')}</p>}
        <EditedBlockTypeContext.Provider value={editedType}>
          {schema.map(field => (
            <FieldInput key={field.name} siteId={siteId} field={field} value={data[field.name]}
              onChange={value => setData(current => ({ ...current, [field.name]: value }))} />
          ))}
        </EditedBlockTypeContext.Provider>
        <button type="button" className="bb-btn bb-btn--small" onClick={() => setData(sampleBlockData(schema))}>{t('content.block_types.preview.reset')}</button>
      </section>
    </div>
  );
}
