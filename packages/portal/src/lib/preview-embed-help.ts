import { uiLanguage } from '@typeroll/shared';

/** The words of the preview's embed note, in the page's language. */
export interface PreviewEmbedHelpText {
  /** Names the note on an embed that shows something. */
  external: string;
  /** Names the note on an embed with no visible area. */
  hidden: string;
  description: string;
  open: string;
  reload: string;
  confirm_reload: string;
  cancel: string;
}

// Preview-only text: it never reaches a published page. Languages without a
// translation here read English, as the platform's own interface words do.
const PREVIEW_EMBED_HELP_TEXT: Partial<Record<ReturnType<typeof uiLanguage>, PreviewEmbedHelpText>> & { en: PreviewEmbedHelpText } = {
  en: {
    external: 'External content in preview',
    hidden: 'No visible embed',
    description: 'This provider may only display its form on the published website. A blank area in preview does not mean the form is missing from the page. Typeroll cannot confirm whether the provider allowed this preview. Open the provider separately or check the published page.',
    open: 'Open provider separately',
    reload: 'Reload embed',
    confirm_reload: 'Reload this embed? Any unsent form answers may be lost.',
    cancel: 'Cancel',
  },
  sv: {
    external: 'Externt innehåll i förhandsvisningen',
    hidden: 'Ingen synlig inbäddning',
    description: 'Leverantören kanske bara visar sitt formulär på den publicerade webbplatsen. En tom yta i förhandsvisningen betyder inte att formuläret saknas på sidan. Typeroll kan inte bekräfta om leverantören tillät den här förhandsvisningen. Öppna leverantören separat eller kontrollera den publicerade sidan.',
    open: 'Öppna leverantören separat',
    reload: 'Ladda om inbäddningen',
    confirm_reload: 'Ladda om inbäddningen? Formulärsvar som inte har skickats kan gå förlorade.',
    cancel: 'Avbryt',
  },
};

/** The note's words for a page language (a BCP 47 tag); English when untranslated. */
export function previewEmbedHelpText(language?: string | null): PreviewEmbedHelpText {
  return PREVIEW_EMBED_HELP_TEXT[uiLanguage(language)] ?? PREVIEW_EMBED_HELP_TEXT.en;
}

/**
 * Preview-only help. An iframe load event is not proof that its contents loaded.
 * The note is a small icon over the embed's corner, outside the page flow, so
 * the embed keeps the height it has on the published page; it opens on demand.
 */
export function previewEmbedHelpScript(language?: string | null): string {
  const text = JSON.stringify(previewEmbedHelpText(language)).replace(/</g, '\\u003c');
  return `(${installPreviewEmbedHelp.toString()})(${text});`;
}

function installPreviewEmbedHelp(text: PreviewEmbedHelpText) {
  const seen = new WeakSet<HTMLIFrameElement>();
  const notes: Array<() => boolean> = [];
  let queued = false;
  function placeAll() {
    queued = false;
    for (let i = notes.length - 1; i >= 0; i--) if (!notes[i]()) notes.splice(i, 1);
  }
  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(placeAll);
  }
  function inspect(frame: HTMLIFrameElement) {
    if (seen.has(frame) || frame.hidden || frame.closest('[hidden]') || frame.hasAttribute('srcdoc')) return;
    let target: URL;
    try { target = new URL(frame.getAttribute('src') || '', location.href); } catch { return; }
    if (!['http:', 'https:'].includes(target.protocol) || target.origin === location.origin || !frame.getAttribute('src')) return;
    // Consent placeholders with no src stay untouched. Never fetch or retry automatically.
    const style = getComputedStyle(frame);
    if (style.display === 'none' || style.visibility === 'hidden' || frame.getBoundingClientRect().width < 20) return;
    seen.add(frame);
    const host = document.createElement('div');
    host.setAttribute('data-preview-embed-help', '1');
    // Positioned over the embed, never in the page flow: the page keeps its published layout.
    for (const [name, value] of [['position', 'absolute'], ['top', '0'], ['left', '0'], ['z-index', '2147483000'], ['display', 'block'],
      ['width', '28px'], ['height', '28px'], ['margin', '0'], ['padding', '0'], ['border', '0'], ['transform', 'none']] as Array<[string, string]>) {
      host.style.setProperty(name, value, 'important');
    }
    const shadow = host.attachShadow({ mode: 'open' });
    const css = document.createElement('style');
    css.textContent = ':host{all:initial}details{position:relative;font:13px/1.45 system-ui,sans-serif;color:#292936}'
      + 'summary{list-style:none;display:flex;align-items:center;justify-content:center;box-sizing:border-box;width:24px;height:24px;margin:2px;border:1px solid #fff;border-radius:50%;background:#292936;color:#fff;font:700 13px/1 Georgia,serif;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.35)}'
      + 'summary::-webkit-details-marker{display:none}summary:focus-visible{outline:2px solid #67307b;outline-offset:2px}'
      + '.label{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}'
      + '.panel{position:absolute;top:30px;right:0;box-sizing:border-box;width:20rem;max-width:calc(100vw - 16px);padding:.5rem .75rem;border:1px solid #c8c8d0;border-radius:6px;background:#f7f7fa;box-shadow:0 6px 20px rgba(0,0,0,.2)}'
      + ':host([data-align-start]) .panel{right:auto;left:0}strong{display:block}p{margin:.4rem 0}a,button{color:#67307b}'
      + 'button{margin-left:1rem;font:inherit;background:white;border:1px solid #777;border-radius:4px;padding:.2rem .5rem}[hidden]{display:none}[role=group] button{margin:0 .5rem 0 0}@media(pointer:coarse){button{min-height:44px}}';
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    const icon = document.createElement('span');
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = 'i';
    const label = document.createElement('span');
    label.className = 'label';
    summary.append(icon, label);
    const panel = document.createElement('div');
    panel.className = 'panel';
    const heading = document.createElement('strong');
    const description = document.createElement('p');
    description.textContent = text.description;
    const link = document.createElement('a');
    link.href = target.href; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = text.open;
    const retry = document.createElement('button');
    retry.type = 'button'; retry.textContent = text.reload;
    // The question is asked in the note itself: the preview's sandbox answers a browser dialog with no,
    // and this function runs as a page script that cannot import the portal's confirmation.
    const question = document.createElement('div');
    question.hidden = true;
    question.setAttribute('role', 'group');
    const ask = document.createElement('p');
    ask.id = 'reload-question';
    ask.textContent = text.confirm_reload;
    question.setAttribute('aria-labelledby', ask.id);
    const accept = document.createElement('button');
    accept.type = 'button'; accept.textContent = text.reload;
    const cancel = document.createElement('button');
    cancel.type = 'button'; cancel.textContent = text.cancel;
    question.append(ask, cancel, accept);
    const answer = () => { question.hidden = true; retry.hidden = false; retry.focus(); };
    retry.addEventListener('click', () => { retry.hidden = true; question.hidden = false; cancel.focus(); });
    cancel.addEventListener('click', answer);
    accept.addEventListener('click', () => { answer(); frame.src = frame.src; });
    question.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); answer(); } });
    panel.append(heading, description, link, retry, question);
    details.append(summary, panel);
    shadow.append(css, details);
    document.body.append(host);
    let wasCollapsed: boolean | null = null;
    function place(): boolean {
      if (!frame.isConnected) { host.remove(); return false; }
      const rect = frame.getBoundingClientRect();
      const shown = rect.width > 0 || rect.height > 0;
      host.style.setProperty('visibility', shown ? 'visible' : 'hidden', 'important');
      // Coordinates in the host's containing block: the nearest positioned
      // ancestor, or the document when there is none (offsetParent then says body).
      const parent = host.offsetParent as HTMLElement | null;
      let top = rect.top + scrollY, left = rect.left + scrollX;
      if (parent && !(parent === document.body && getComputedStyle(parent).position === 'static')) {
        const box = parent.getBoundingClientRect();
        top = rect.top - box.top - parent.clientTop + parent.scrollTop;
        left = rect.left - box.left - parent.clientLeft + parent.scrollLeft;
      }
      host.style.setProperty('top', `${Math.round(top + 4)}px`, 'important');
      host.style.setProperty('left', `${Math.round(left + Math.max(0, rect.width - 32))}px`, 'important');
      host.toggleAttribute('data-align-start', rect.right < 340);
      const collapsed = rect.height < 20;
      if (collapsed !== wasCollapsed) {
        wasCollapsed = collapsed;
        const name = `${collapsed ? text.hidden : text.external} · ${target.hostname}`;
        label.textContent = name;
        heading.textContent = name;
        summary.title = name;
      }
      return true;
    }
    notes.push(place);
    place();
    new ResizeObserver(schedule).observe(frame);
  }
  const scan = () => { document.querySelectorAll<HTMLIFrameElement>('iframe').forEach(inspect); schedule(); };
  requestAnimationFrame(scan);
  addEventListener('resize', schedule);
  addEventListener('scroll', schedule, { capture: true, passive: true });
  new MutationObserver(scan).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
}
