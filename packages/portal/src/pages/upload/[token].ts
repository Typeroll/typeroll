// /upload/{id}.{secret}: one upload link (lib/media/upload-links.ts).
//
// GET shows a page where the person drops or picks the file; PUT takes the
// file itself, from that page or from an agent (curl -T). The secret is in
// the address, so the page sends no referrer and is never cached or indexed.

import type { APIRoute } from 'astro';
import { canonicalMediaType, OFFICE_DOCUMENT_TYPES, paths, uploadTooLargeReason, type Site } from '@typeroll/shared';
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

function page(title: string, body: string, status = 200): Response {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;padding:2rem 1rem;color:#111;background:#f6f6f4}main{max-width:32rem;margin:0 auto}h1{font-size:1.4rem;margin:0 0 .5rem}
label.drop{display:grid;place-items:center;min-height:11rem;padding:1.5rem;border:2px dashed #888;border-radius:12px;background:#fff;text-align:center;cursor:pointer}
label.drop[data-over]{border-color:#111;background:#eee}input[type=file]{position:absolute;opacity:0;width:1px;height:1px}label.drop:focus-within{outline:3px solid #2457d6;outline-offset:3px}
[hidden]{display:none!important}p.small{color:#555;font-size:.9rem}[role=status]{min-height:1.5em;font-weight:600}</style></head><body><main>${body}</main></body></html>`, { status, headers: PAGE_HEADERS });
}

export const GET: APIRoute = async ({ params }) => {
  const opened = await openUploadLink(params.token);
  if (!opened) return page('Upload link not found', '<h1>Upload link not found</h1><p>Check the address, or ask for a new link.</p>', 404);
  const view = uploadLinkView(opened.id, opened.link);
  if (view.status === 'uploaded') return page('File received', '<h1>File received</h1><p>This link has already taken its file. You can go back to your conversation.</p>');
  if (view.status === 'expired') return page('Upload link expired', '<h1>Upload link expired</h1><p>Ask for a new link.</p>', 410);
  const site = await getStore().getDoc<Site>(paths.site(opened.link.org_id, opened.link.site_id));
  const name = escapeHtml(String(site?.name ?? opened.link.site_id));
  return page(`Upload a file to ${name}`, `<h1>Upload a file to ${name}</h1>
<p>The file goes to the site's media library. Images, PDF files, Word, Excel or PowerPoint documents (DOCX, DOC, XLSX, PPTX), MP4 or WebM videos and MP3, M4A or OGG audio up to 25 MB. MOV videos from an iPhone or iPad do not work: export them as MP4 first. This link takes one file and works until ${escapeHtml(new Date(view.expires_at).toUTCString())}.</p>
<label class="drop" id="drop"><span>Drop the file here, or <u>choose a file</u></span><input type="file" id="file" accept="image/*,application/pdf,${OFFICE_ACCEPT},video/mp4,video/webm,audio/mpeg,audio/mp4,audio/x-m4a,audio/ogg,.mp3,.m4a,.ogg,.oga"></label>
<p role="status" id="status"></p>
<p class="small">When the file is in, go back to your conversation and tell the assistant.</p>
<script>
(function () {
  var input = document.getElementById('file'), drop = document.getElementById('drop'), status = document.getElementById('status');
  function hex(buffer) { return Array.prototype.map.call(new Uint8Array(buffer), function (b) { return b.toString(16).padStart(2, '0'); }).join(''); }
  // Some systems give an .m4a or .mp3 no type; the library takes them by their extension.
  function contentType(file) { return file.type || (${JSON.stringify(TYPE_BY_EXTENSION)})[(file.name.split('.').pop() || '').toLowerCase()] || 'application/octet-stream'; }
  async function send(file) {
    if (!file) return;
    if (file.size > ${MAX_UPLOAD_BYTES}) { status.textContent = 'The file is larger than 25 MB.'; return; }
    input.disabled = true;
    status.textContent = 'Uploading ' + file.name + '…';
    try {
      var bytes = await file.arrayBuffer();
      var sum = hex(await crypto.subtle.digest('SHA-256', bytes));
      var response = await fetch(location.pathname, { method: 'PUT', body: bytes, headers: { 'Content-Type': contentType(file), 'X-Filename': encodeURIComponent(file.name), 'X-Content-SHA256': sum } });
      var result = await response.json().catch(function () { return {}; });
      if (!response.ok) { status.textContent = result.error || 'The upload failed. Try again.'; input.disabled = false; return; }
      status.textContent = 'Uploaded: ' + (result.stored_filename || file.name) + '. Go back to your conversation and tell the assistant.';
      drop.hidden = true;
    } catch (error) { status.textContent = 'The upload failed. Check the connection and try again.'; input.disabled = false; }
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

export const PUT: APIRoute = async ({ params, request, url }) => {
  const opened = await openUploadLink(params.token);
  if (!opened) return privateJson({ error: 'Upload link not found.', code: 'upload_link_not_found' }, 404);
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
  } catch (error) { return connectionFailure(error); }
};
