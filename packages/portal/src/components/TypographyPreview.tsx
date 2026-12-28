import { useEffect, useMemo, useRef, useState } from 'react';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };
import { clientTranslator, type Labels } from '../i18n/client';
import { siteThemeCss, siteStylesCss, contentWellCss, resolveRenderVersion, resolveBreakpointWidths, typographyError, designScalesError, type SiteSettings } from '@typeroll/shared';
import { parseServicesValue, previewFontCsp } from './font-picker-model';
import { useSandboxFontHead, useSiteFontFiles } from './font-preview';

/**
 * No scripts, same-origin privileges or customer HTML. The only network
 * resources are the site's fonts (`fontHead`, see `useSandboxFontHead`):
 * Google families through Typeroll, the font services' stylesheets and files,
 * and uploaded files as data URLs.
 */
type SampleKey = 'h1' | 'lead' | 'h2' | 'compare' | 'h3' | 'readable' | 'h4' | 'h5' | 'h6' | 'boxed_heading' | 'boxed_text';
const escapeText = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
type SiteT = ReturnType<typeof clientTranslator>;
const englishSite: SiteT = clientTranslator(english);

export function typographyPreviewDocument(settings: SiteSettings, fontHead = '', t: SiteT = englishSite): string {
  // The sample text follows the interface language.
  const say = (key: SampleKey) => escapeText(t(`site.settings.typography_preview.sample.${key}`));
  const theme = contentWellCss(resolveRenderVersion(settings.render_version)) + siteThemeCss(settings) + siteStylesCss(settings.styles, { colors: settings.colors, breakpoints: resolveBreakpointWidths(settings.responsive_breakpoints), renderVersion: settings.render_version });
  // A site style may contain advanced CSS. Keep it inside the sandbox's style node.
  const css = theme.replace(/</g, '\\3c ');
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${previewFontCsp(fontHead)}">${fontHead}<style>${css}
html{font-size:var(--font-size-base)}body{margin:0;font-family:var(--font-body),sans-serif;color:var(--color-text);background:var(--color-background)}main{padding:var(--space-lg)}p{font-size:var(--body-size,1rem);line-height:var(--body-leading,1.65);max-width:var(--measure-prose)}section{padding:var(--space-xl) var(--space-md);background:var(--color-surface)}h1,h2,h3,h4,h5,h6{font-family:var(--font-heading),serif;margin:0}h1{font-size:var(--h1-size,var(--type-h1));line-height:var(--h1-leading)}h2{font-size:var(--h2-size,var(--type-h2));line-height:var(--h2-leading)}h3{font-size:var(--h3-size,var(--type-h3));line-height:var(--h3-leading)}h4{font-size:var(--h4-size,var(--type-h4));line-height:var(--h4-leading)}h5{font-size:var(--h5-size,var(--type-h5));line-height:var(--h5-leading)}h6{font-size:var(--h6-size,var(--type-h6));line-height:var(--h6-leading)}</style></head><body><main class="page-content"><h1>${say('h1')}</h1><p>${say('lead')}</p><h2>${say('h2')}</h2><p>${say('compare')}</p><h3>${say('h3')}</h3><p>${say('readable')}</p><h4>${say('h4')}</h4><h5>${say('h5')}</h5><h6>${say('h6')}</h6><section><div class="block-section-inner"><div data-block="heading"><h2>${say('boxed_heading')}</h2></div><p>${say('boxed_text')}</p></div></section></main></body></html>`;
}
function PreviewFrame({ width, document, title }: { width: number; document: string; title: string }) {
  const frame = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const resize = new ResizeObserver(([entry]) => setScale(Math.min(1, entry.contentRect.width / width)));
    resize.observe(element);
    return () => resize.disconnect();
  }, [width]);
  return <div ref={frame} style={{width:'100%',maxWidth:width,height:1000*scale,overflow:'hidden'}}>
    {/* A new frame for each document: changing srcdoc in place adds a step to the browser history, and Back would only undo the preview. */}
    <iframe key={document} title={title} sandbox="" srcDoc={document} style={{width,height:1000,border:'1px solid #ddd',boxSizing:'border-box',display:'block',transform:`scale(${scale})`,transformOrigin:'top left'}} />
  </div>;
}
const OPTIONAL_ROLES = ['mono', 'display', 'accent'] as const;

export default function TypographyPreview({ settings, siteId, labels }: { settings: SiteSettings; siteId?: string; /** The preview's words in the person's interface language; English when left out. */ labels?: Labels }) {
  const t = useMemo(() => clientTranslator(english, labels), [labels]);
  const root = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(settings);
  const [error, setError] = useState('');
  const files = useSiteFontFiles(siteId);
  const fontHead = useSandboxFontHead(siteId, current.fonts, files);
  useEffect(() => {
    const form = root.current?.closest('form');
    if (!form) return;
    const update = () => {
      const data = new FormData(form), next = structuredClone(settings);
      next.typography = {};
      next.design_scales = {};
      try {
        for (const [name,value] of data) {
          if (typeof value !== 'string') continue;
          if (name === 'typography.line_length_none') continue;
          if (name.startsWith('typography.')) (next.typography as Record<string,number>)[name.split('.')[1]] = Number(value);
          if (name === 'fonts.size_base') next.fonts.size_base = Number(value);
          if (name === 'fonts.heading' || name === 'fonts.body') next.fonts[name.split('.')[1] as 'heading'|'body'] = value;
          const optional = OPTIONAL_ROLES.find(role => name === `fonts.${role}`);
          if (optional) { if (value.trim()) next.fonts[optional] = value; else delete next.fonts[optional]; }
          if (name === 'fonts.services') { const services = parseServicesValue(value); if (services) next.fonts.services = services; else delete next.fonts.services; }
          if (name.startsWith('design_scales.') && value.trim()) {
            const [,scale,step] = name.split('.');
            ((next.design_scales as any)[scale] ??= {})[step] = value.trim().startsWith('{') ? JSON.parse(value) : value;
          }
        }
        if (data.get('typography.line_length_none')) next.typography.line_length = 'none';
        const validation = typographyError(next.typography) ?? designScalesError(next.design_scales);
        if (validation) { setError(validation); return; }
        if (!Number.isFinite(next.fonts.size_base) || next.fonts.size_base < 12 || next.fonts.size_base > 24) { setError(t('site.settings.typography_preview.size_error')); return; }
        setError(''); setCurrent(next);
      } catch { setError(t('site.settings.typography_preview.json_error')); }
    };
    form.addEventListener('input', update);
    return () => form.removeEventListener('input', update);
  }, [settings, t]);
  return <div ref={root}>
    <h3>{t('site.settings.typography_preview.title')}</h3>
    <p>{t('site.settings.typography_preview.intro')}</p>
    {resolveRenderVersion(settings.render_version) < 10 && <p>{t('site.settings.typography_preview.before_10')}</p>}
    {error && <p role="alert">{error}</p>}
    {[375,768,1280].map(width => <details key={width} open={width === 375}>
      <summary>{width === 375 ? t('site.settings.typography_preview.phone') : width === 768 ? t('site.settings.typography_preview.tablet') : t('site.settings.typography_preview.desktop')} — {width}px</summary>
      <PreviewFrame width={width} title={t('site.settings.typography_preview.frame_title', { width })} document={typographyPreviewDocument(current, fontHead, t)} />
    </details>)}
  </div>;
}
