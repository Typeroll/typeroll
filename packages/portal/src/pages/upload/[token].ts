// /upload/{id}.{secret}: one upload link (lib/media/upload-links.ts).
//
// GET shows a page where the person drops or picks the file; PUT takes the
// file itself, from that page or from an agent (curl -T). The secret is in
// the address, so the page sends no referrer and is never cached or indexed.
//
// A person outside the portal reads the page, about one Site: it is written in
// the Site's language when the portal has it, else in the browser's, else in
// English (`system.upload.*`). The page's own upload asks for answers in the
// page's language; an agent's names none and is answered in English.

import type { APIRoute } from 'astro';
import { canonicalMediaType, interfaceLanguageFromHeader, OFFICE_DOCUMENT_TYPES, paths, uploadTooLargeReason, type InterfaceLanguage, type Site } from '@typeroll/shared';
import { translator } from '../../i18n';
import { localizeApiBody } from '../../lib/api-language';
import { storedSiteLanguage } from '../../lib/forms/default-texts';
import { siteInterfaceLanguage } from '../../lib/mail-language';
import { getStore } from '../../lib/datastore';
import { MAX_UPLOAD_BYTES } from '../../lib/media/direct-upload';
import { openUploadLink, receiveUploadLinkFile, refuseClosedUploadLink, uploadLinkView } from '../../lib/media/upload-links';
import { readBoundedRequest } from '../../lib/packages/package-requests';
import { ConnectionError } from '../../lib/publishing/connections';
import { connectionFailure, privateJson } from '../../lib/publishing/http';

const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex',
  'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

function page(language: InterfaceLanguage, title: string, body: string, status = 200): Response {
  return new Response(`<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;padding:2rem 1rem;color:#111;background:#f6f6f4}main{max-width:32rem;margin:0 auto}h1{font-size:1.4rem;margin:0 0 .5rem}
label.drop{display:grid;place-items:center;min-height:11rem;padding:1.5rem;border:2px dashed #888;border-radius:12px;background:#fff;text-align:center;cursor:pointer}
label.drop[data-over]{border-color:#111;background:#eee}input[type=file]{position:absolute;opacity:0;width:1px;height:1px}label.drop:focus-within{outline:3px solid #2457d6;outline-offset:3px}
[hidden]{display:none!important}p.small{color:#555;font-size:.9rem}[role=status]{min-height:1.5em;font-weight:600}</style></head><body><main>${body}</main></body></html>`, { status, headers: PAGE_HEADERS });
}

/** A moment as the page says it: English keeps the form it always had. */
function moment(language: InterfaceLanguage, at: string | number): string {
  if (language === 'en') return new Date(at).toUTCString();
  return `${new Intl.DateTimeFormat(language, { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(at))} UTC`;
}

/** A JSON value inside the page's inline script. */
const inScript = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

export const GET: APIRoute = async ({ params, request }) => {
  const browser = interfaceLanguageFromHeader(request.headers.get('accept-language')) ?? 'en';
  const opened = await openUploadLink(params.token);
  // A link that opens nothing names no Site: the browser's language.
  const language = opened ? siteInterfaceLanguage(await storedSiteLanguage(opened.link.org_id, opened.link.site_id)) ?? browser : browser;
  const t = translator(language);
  const notice = (name: 'not_found' | 'received' | 'expired', status = 200) => page(language, t(`system.upload.${name}.title`), `<h1>${t(`system.upload.${name}.title`)}</h1><p>${t(`system.upload.${name}.body`)}</p>`, status);
  if (!opened) return notice('not_found', 404);
  const view = uploadLinkView(opened.id, opened.link);
  if (view.status === 'uploaded') return notice('received');
  if (view.status === 'expired') return notice('expired', 410);
  const site = await getStore().getDoc<Site>(paths.site(opened.link.org_id, opened.link.site_id));
  const name = escapeHtml(String(site?.name ?? opened.link.site_id));
  const words = { too_large: t('system.upload.too_large'), uploading: t('system.upload.uploading'), failed: t('system.upload.failed'), uploaded: t('system.upload.uploaded'), failed_connection: t('system.upload.failed_connection') };
  return page(language, t('system.upload.title', { name }), `<h1>${t('system.upload.title', { name })}</h1>
<p>${t('system.upload.intro', { date: escapeHtml(moment(language, view.expires_at)) })}</p>
<label class="drop" id="drop"><span>${t('system.upload.drop', { choose: `<u>${t('system.upload.choose')}</u>` })}</span><input type="file" id="file" accept="image/*,application/pdf,${OFFICE_ACCEPT},video/mp4,video/webm,audio/mpeg,audio/mp4,audio/x-m4a,audio/ogg,.mp3,.m4a,.ogg,.oga"></label>
<p role="status" id="status"></p>
<p class="small">${t('system.upload.after')}</p>
<script>
(function () {
  var input = document.getElementById('file'), drop = document.getElementById('drop'), status = document.getElementById('status');
  var words = ${inScript(words)};
  function named(text, name) { return text.replace('{name}', function () { return name; }); }
  function hex(buffer) { return Array.prototype.map.call(new Uint8Array(buffer), function (b) { return b.toString(16).padStart(2, '0'); }).join(''); }
  // Some systems give an .m4a or .mp3 no type; the library takes them by their extension.
  function contentType(file) { return file.type || (${JSON.stringify(TYPE_BY_EXTENSION)})[(file.name.split('.').pop() || '').toLowerCase()] || 'application/octet-stream'; }
  async function send(file) {
    if (!file) return;
    if (file.size > ${MAX_UPLOAD_BYTES}) { status.textContent = words.too_large; return; }
    input.disabled = true;
    status.textContent = named(words.uploading, file.name);
    try {
      var bytes = await file.arrayBuffer();
      var sum = hex(await crypto.subtle.digest('SHA-256', bytes));
      var response = await fetch(location.pathname, { method: 'PUT', body: bytes, headers: { 'Content-Type': contentType(file), 'X-Filename': encodeURIComponent(file.name), 'X-Content-SHA256': sum, 'Accept-Language': document.documentElement.lang || 'en' } });
      var result = await response.json().catch(function () { return {}; });
      if (!response.ok) { status.textContent = result.error || words.failed; input.disabled = false; return; }
      status.textContent = named(words.uploaded, result.stored_filename || file.name);
      drop.hidden = true;
    } catch (error) { status.textContent = words.failed_connection; input.disabled = false; }
  }
  input.addEventListener('change', function () { send(input.files[0]); });
  drop.addEventListener('dragover', function (event) { event.preventDefault(); drop.setAttribute('data-over', ''); });
  drop.addEventListener('dragleave', function () { drop.removeAttribute('data-over'); });
  drop.addEventListener('drop', function (event) { event.preventDefault(); drop.removeAttribute('data-over'); if (!input.disabled) send(event.dataTransfer.files[0]); });
})();
</script>`);
};

function decodedName(value: string | null): string | undefined {
  if (!value) return undefined;
  try { return decodeURIComponent(value).replace(/[\\/]/g, '_').slice(0, 255) || undefined; } catch { return undefined; }
}

// Types the page sends when the browser gives a file none; an Office document's extension also beats a generic type.
const TYPE_BY_EXTENSION: Record<string, string> = { mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', oga: 'audio/ogg',
  ...Object.fromEntries(Object.entries(OFFICE_DOCUMENT_TYPES).map(([type, extension]) => [extension, type])) };
const OFFICE_ACCEPT = Object.values(OFFICE_DOCUMENT_TYPES).map(extension => `.${extension}`).join(',');

/** The type an upload is stored as: the one sent, or an Office document's own type when it was sent as a generic one (curl -T sends none). */
function uploadedType(sent: string | null, filename: string | undefined): string {
  const type = canonicalMediaType(sent);
  const extension = /\.([a-z0-9]{1,5})$/i.exec(filename ?? '')?.[1]?.toLowerCase() ?? '';
  const office = Object.entries(OFFICE_DOCUMENT_TYPES).find(([, value]) => value === extension)?.[0];
  return office && ['', 'application/octet-stream', 'application/zip', 'application/x-zip-compressed'].includes(type) ? office : type;
}

/** A refusal in the language the upload asked for (the page names its own); an upload that names none gets English as before. */
async function inLanguage(response: Response, language: InterfaceLanguage | null): Promise<Response> {
  if (!language || language === 'en' || response.ok) return response;
  try {
    const body = localizeApiBody(await response.clone().json(), language);
    return new Response(JSON.stringify(body), { status: response.status, headers: response.headers });
  } catch { return response; }
}

export const PUT: APIRoute = async ({ params, request, url }) => {
  const language = interfaceLanguageFromHeader(request.headers.get('accept-language'));
  const opened = await openUploadLink(params.token);
  if (!opened) return inLanguage(privateJson({ error: 'Upload link not found.', code: 'upload_link_not_found' }, 404), language);
  const declared = Number(request.headers.get('content-length'));
  const tooLarge = () => new ConnectionError(uploadTooLargeReason(Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES ? declared : MAX_UPLOAD_BYTES + 1)!, 413, 'media_too_large');
  const filename = decodedName(request.headers.get('x-filename')) ?? decodedName(url.searchParams.get('filename'));
  const contentType = uploadedType(request.headers.get('content-type'), filename);
  try {
    // A used or expired link takes no body at all.
    refuseClosedUploadLink(opened);
    // Content-Length is only a declaration (a chunked body has none): reading stops at the limit.
    const bytes = new Uint8Array(await readBoundedRequest(request, MAX_UPLOAD_BYTES, tooLarge, body => body.arrayBuffer()));
    const view = await receiveUploadLinkFile(opened, {
      bytes, contentType,
      filename,
      sha256: request.headers.get('x-content-sha256') ?? undefined,
    });
    return privateJson(view);
  } catch (error) { return inLanguage(connectionFailure(error), language); }
};
