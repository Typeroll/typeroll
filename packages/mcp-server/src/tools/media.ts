// Media tools (list + signed upload URL + metadata patch).

import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ApiError } from '../client.js';
import { ok, withErrorBoundary, type ToolDef, type ToolDeps } from './helpers.js';

interface UploadUrlResponse {
  upload_url: string;
  cdn_url: string;
  key: string;
  media_id: string;
  /** Stored filename; the type's extension is appended when it was missing. */
  filename?: string;
  expires_in: number;
}

interface UrlUploadInput {
  source_url: string;
  filename?: string;
  content_type?: string;
  alt_text?: string;
}

async function uploadFromUrl(args: UrlUploadInput, deps: ToolDeps): Promise<Record<string, unknown>> {
  // The API checks organization storage before fetching or creating anything.
  // File bytes go from the source to the customer's transfer Worker and R2.
  const source = new URL(args.source_url);
  if (!['https:', 'http:'].includes(source.protocol) || source.username || source.password || source.port ||
      !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(source.hostname) || /(?:^|\.)(?:localhost|local|internal|test|invalid)$/i.test(source.hostname)) {
    throw new Error('Source URL must use a public HTTP(S) hostname without credentials.');
  }
  return deps.client.post(deps.siteId, 'media/import', args);
}

export const mediaTools: ToolDef[] = [
  {
    name: 'publish_media_file',
    description: 'Make a finalized PDF, or a Word, Excel or PowerPoint document (served as a download), publicly accessible on the organization media domain, independently of website builds and image preparation. Requires site admin permission and the publish capability, like a deploy (editors, write shares and Extension installation credentials are refused; admin permission holds publish unless an external access provider grants capabilities), and connected organization storage/media domain. Upload and finalize first; uploading alone stays private. This explicitly publishes the file: obtain the owner’s authorization before sharing private material. Returns public_url only after anonymous delivery and SHA-256 verification. Retry the same media id after a transient copy or verification failure. Repeated publication preserves the link, including after display-name edits. The link remains until the file is deleted; website releases do not remove it. Do not share the authenticated cdn_url for private uploads.',
    inputSchema: { media_id: z.string().min(1) },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, `media/${encodeURIComponent(args.media_id)}/publish`))),
  },
  {
    name: 'replace_media',
    description: 'Use another uploaded library file wherever a media item is referenced, without saving each Page. Site administrator only; site-wide across all versions. Defaults to dry_run:true. Preview and the next normal publication resolve the replacement; existing live files and Page-specific alt text stay unchanged. Does not publish, copy bytes, or delete either file. Pass replacement_media_id:null to undo. Replacement chains are checked for cycles and missing/unready files.',
    inputSchema: { media_id: z.string(), replacement_media_id: z.string().nullable(), dry_run: z.boolean().optional() },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, `media/${encodeURIComponent(args.media_id)}/replace`, { replacement_media_id: args.replacement_media_id, dry_run: args.dry_run ?? true }))),
  },
  {
    name: 'get_import_readiness',
    description: 'Check whether the organization’s own storage is connected and verified before importing content or media. Returns a Publishing settings link when setup is required.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client, siteId }) => ok(await client.get(siteId, 'media/import'))),
  },
  {
    name: 'get_media_upload_status',
    description: 'Pre-flight for uploads: whether media uploads can go through for this site right now (organization storage connected, or platform storage configured), with the reason and a settings_url when they cannot. Same check as the banner in the portal media library. Requires site read access.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client, siteId }) => ok(await client.get(siteId, 'media/upload-status'))),
  },
  {
    name: 'read_private_media_url',
    description: 'Get a 60-second read URL for a private media original or a verified prepared image variant. Optional variant uses a slot and format reported in media.prepared_image by read_media (for example w320.webp); unavailable variants return 404. Use this for authorized inspection, never in saved page content. Ordinary uploads and image fields choose optimized images automatically; use the stable media URL or ID in content.',
    inputSchema: { media_id: z.string(), variant: z.string().regex(/^(w\d{3,4}|original)\.(avif|webp)$/).optional().describe('Optional verified slot and format from media.prepared_image, such as w320.webp; omit for the original.') },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.get(siteId, `media/${encodeURIComponent(args.media_id)}/content`, args.variant ? { variant: args.variant } : undefined))),
  },
  {
    name: 'list_media',
    description: 'List media records (CDN URLs, original_url, alt text, mime, import status and readiness). original_url is as in read_media. Direct uploads appear once finalize_media has verified them. Unfinished or failed imports remain listed for repair; only choose entries with readiness.selectable true. Newest first, cursor-paginated. q keeps files whose filename, title, alt text or caption contain every word (case and accents ignored); type keeps one kind of file (image, video, pdf, document for Word/Excel/PowerPoint files, audio, other). Pass the same q and type with the cursor.',
    inputSchema: {
      limit: z.number().int().min(1).max(200).optional(),
      cursor: z.string().optional(),
      q: z.string().max(200).optional(),
      type: z.enum(['image', 'video', 'pdf', 'document', 'audio', 'other']).optional(),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const res = await client.get(siteId, 'media', { limit: args.limit, cursor: args.cursor, q: args.q, type: args.type });
      return ok(res);
    }),
  },
  {
    name: 'get_media_preparation',
    description: 'Read background image preparation progress, including the build_job_id of a running preparation job on the organization build engine. unreadable_media lists library images whose stored file does not decode; preparation skips them, so upload a working copy. A round stopped by a passing condition (engine update, runner not started, step time limit, interrupted transfer) never ends the job: it starts again after 5 minutes, doubling up to an hour, shown as retry { attempt, next_at } with error_code. When the job fails, error names the cause, with error_code and failed_build_task. Originals and prepared draft variants remain private. Requires site access.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client, siteId }) => ok(await client.get(siteId, 'media/preparation'))),
  },
  {
    name: 'prepare_media',
    description: 'Queue or retry background image preparation on the organization’s selected build provider. Requires site admin permission; does not publish the site.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client, siteId }) => ok(await client.post(siteId, 'media/preparation'))),
  },
  {
    name: 'read_media',
    description: 'Read one media item\'s metadata by id. readiness reports state (ready, pending or failed), selectable and message; only use selectable files for new content references. media.original_url is the public address of the original file as the latest publication serves it, for CSS or a link outside the site; null means there is none, and original_url_note says why. In saved content use cdn_url. For an SVG, logo_animation says whether the Site logo block can play it on hover (hover_animation): frames and size, or the reason it cannot. For a file imported from a URL, import reports { state: pending | complete | failed, error_code, message, retry { automatic, next_attempt_at, failed_attempts } }; poll it after upload_media_from_url answers import.state "pending".',
    inputSchema: { media_id: z.string() },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const res = await client.get(siteId, `media/${encodeURIComponent(args.media_id)}`);
      return ok(res);
    }),
  },
  {
    name: 'create_upload_url',
    description:
      'Mint a temporary signed PUT URL for direct-to-R2 upload; use the returned expiry. The returned cdn_url is an authenticated editor reference, not a public sharing link. REQUIRED follow-up: call `finalize_media` after the PUT succeeds to verify and freeze the private original. Publish a PDF or Office document explicitly with `publish_media_file`; images become public with a website publication. The response carries `finalize_url` as a reminder. This signed-PUT path is the INTEGRITY-SAFE way to upload bytes from disk or a generated asset — a direct `curl --data-binary @file` sends the bytes straight to R2 without transcribing them through the model, so it can\'t be corrupted the way a large `upload_media_inline` base64 blob can (ESPECIALLY use this, not inline, for SVG/logos). For a public source URL, `upload_media_from_url` is the one-call equivalent; reserve `upload_media_inline` for tiny payloads only. When the PUT to the storage host is refused by your environment\'s network (often 403 from *.r2.cloudflarestorage.com), use `create_upload_link` instead: its address is on the Typeroll portal.',
    inputSchema: {
      filename: z.string().min(1).describe('Should end in an extension of content_type (e.g. logo.png with image/png). When the extension is missing or belongs to another type, the type\'s extension is appended (logo → logo.png, photo.html → photo.html.png); the response returns the stored filename. Unsupported types answer 415.'),
      content_type: z.string().min(1).describe('e.g. "image/png", "image/jpeg", "application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document" (.docx). SVGs are sanitized at finalize; an SVG that cannot be sanitized is refused.'),
      size: z.number().int().positive().describe('Exact file size in bytes. The signed URL binds Content-Type and this Content-Length: the PUT must send the same Content-Type header and exactly this many bytes.'),
      alt_text: z.string().optional(),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const res = await client.post(siteId, 'media/upload-url', args);
      return ok(res);
    }),
  },
  {
    name: 'upload_media_from_url',
    description:
      'Fetch an image, PDF, Word/Excel/PowerPoint document (DOCX, DOC, XLSX, PPTX; macro-enabled files such as .docm are refused), MP4/WebM film or MP3/M4A/OGG audio file from any public URL and push it to the site\'s media library in one call. The organization\'s media transfer Worker downloads the source from verified public HTTP(S) destinations straight into the organization\'s storage; private addresses and unsafe redirects are refused. Integrity-safe: the bytes are streamed, never transcribed as base64 through the model, so (unlike a large `upload_media_inline` payload) they can\'t be silently corrupted in transit. Returns { media_id, cdn_url, filename, finalize, import }. When the media record was created but the copy failed for a passing reason (a busy or rate-limited source, an interrupted transfer, a transfer Worker 5xx), the call answers HTTP 202 with import.state "pending", import.error_code, import.retry { automatic: true, next_attempt_at } and cdn_url/finalize null: the site\'s media migration retries the copy after 1, 5, 15, 30 and 60 minutes. Do not import it again; poll read_media until import.state is "complete" before referencing the file in published content. A refused source (4xx) is an error and leaves no new record; an existing pending record is retained with import.state failed and automatic retries stopped. Each upload queues image preparation (finalize.preparation): one job per site on the organization\'s shared build engine, started once uploads have been quiet for 30 s (at most 5 min after the first), so a series of uploads shares one job. get_media_preparation returns its build_job_id; let it finish, like any other active build, before publishing another site of the organization.',
    inputSchema: {
      source_url: z.string().url().describe('Public URL to download the image from.'),
      filename: z.string().optional().describe('Override the filename used on R2. Defaults to the last path segment of source_url. When its extension does not match the content type, the type\'s extension is appended; the response returns the stored filename.'),
      content_type: z.string().optional().describe('Override the inferred content type (e.g. when source_url has no extension).'),
      alt_text: z.string().optional(),
    },
    handler: withErrorBoundary(async (args, deps) => ok(await uploadFromUrl({
      source_url: String(args.source_url),
      filename: args.filename,
      content_type: args.content_type,
      alt_text: args.alt_text,
    }, deps))),
  },
  {
    name: 'upload_media_batch_from_urls',
    description:
      'Upload 1–50 public images, PDFs, Word/Excel/PowerPoint documents (DOCX, DOC, XLSX, PPTX), MP4/WebM films or MP3/M4A/OGG audio files (max 25 MiB each; a larger file must be made smaller first, as media_fit.py in a migration workspace does) in one MCP call. Uses the same integrity-safe download → signed PUT → finalize pipeline as upload_media_from_url, with four concurrent workers. Returns one result per source URL; individual failures do not abort the batch. A result with pending: true has a media record whose copy is retried automatically (see upload_media_from_url); `pending` counts them; `succeeded` counts only completed imports. Uploads queue image preparation as upload_media_from_url describes; consecutive batches share one preparation job while each starts within 30 s of the previous one.',
    inputSchema: {
      items: z.array(z.object({
        source_url: z.string().url(),
        filename: z.string().optional(),
        content_type: z.string().optional(),
        alt_text: z.string().optional(),
      })).min(1).max(50),
    },
    handler: withErrorBoundary(async (args, deps) => {
      const results: Array<Record<string, unknown>> = new Array(args.items.length);
      let cursor = 0;
      const workers = Array.from({ length: Math.min(4, args.items.length) }, async () => {
        while (cursor < args.items.length) {
          const index = cursor++;
          const item = args.items[index]!;
          try {
            const result = await uploadFromUrl(item, deps);
            results[index] = { source_url: item.source_url, ok: true, pending: (result.import as { state?: string } | undefined)?.state === 'pending', ...result };
          } catch (error) {
            results[index] = { source_url: item.source_url, ok: false, error: error instanceof Error ? error.message : String(error) };
          }
        }
      });
      await Promise.all(workers);
      return ok({
        results,
        succeeded: results.filter((result) => result.ok === true && result.pending !== true).length,
        failed: results.filter((result) => result.ok === false).length,
        pending: results.filter((result) => result.pending === true).length,
      });
    }),
  },
  {
    name: 'create_upload_link',
    description:
      'Make a single-use upload link on the Typeroll portal for one file into this site\'s media library. Make it when the file is about to come, not in advance: (1) the person has a file to add (for example a picture they attached in the chat, which has no public address and whose bytes you cannot send): give them upload_url to open; they drop or pick the file there; or (2) you have the file on disk but the storage host of create_upload_url is blocked in your environment: PUT the file to upload_url yourself, for example `curl -T photo.jpg -H "Content-Type: image/jpeg" -H "X-Content-SHA256: <sha256 hex>" <upload_url>`. Typeroll checks the sha256, stores the file and finalizes it; the PUT answers with media_id. Then read get_upload_link with link_id until status is "uploaded", and put its cdn_url in the image field, block or HTML that shows the file. The link takes one file (images, PDF, DOCX/DOC/XLSX/PPTX, MP4/WebM, MP3/M4A/OGG up to 25 MB) and expires after `minutes` (default 60). upload_url is a secret: give it only to the person who adds the file.',
    inputSchema: {
      filename: z.string().optional().describe('Name to store the file under; the name of the sent file when omitted. The type\'s extension is appended when missing.'),
      alt_text: z.string().optional().describe('Alt text for the image.'),
      minutes: z.number().int().min(1).max(1440).optional().describe('How long the link works (default 60, at most 1440).'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, 'media/upload-links', args))),
  },
  {
    name: 'get_upload_link',
    description: 'Whether the file has come through an upload link (create_upload_link): status "waiting", "uploaded" or "expired". Once uploaded it carries media_id, cdn_url, stored_filename, content_type, size_bytes and sha256. Write cdn_url where content shows the file (an image field, an image block, HTML); media_id is for the media tools, such as update_media.',
    inputSchema: { link_id: z.string().min(1) },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.get(siteId, `media/upload-links/${encodeURIComponent(args.link_id)}`))),
  },
  {
    name: 'upload_media_inline',
    description:
      'Upload an image (or PDF) from base64-encoded bytes. ⚠️ The LAST choice, for tiny files (a few KB) only. The base64 string crosses the model/tool boundary as text, where a few characters can change without anyone noticing, even in a very small PNG. For ALL pictures you generated or edited, for SVG/logos and for anything larger, use create_upload_url + a direct curl --data-binary PUT of the file bytes (bytes never transcribed → verified byte-identical), or upload_media_from_url (bytes fetched from a URL). A file the person attached in the chat has no public address and its bytes are not available to you as text: use create_upload_link and let them drop the file on its page. After uploading any generated asset, VERIFY it (render it, or byte-diff against the source) before referencing it. ALWAYS send expected_sha256 (or at least expected_bytes) of the original file: a file that arrived changed is then refused before anything is stored. A damaged or cut-off PNG, JPEG, GIF or WebP is refused in any case (media_damaged). Returns { media_id, cdn_url, filename }.',
    inputSchema: {
      filename: z.string().min(1).describe('When its extension does not match content_type, the type\'s extension is appended; the response returns the stored filename.'),
      content_type: z.string().min(1).describe('e.g. "image/png", "image/jpeg", "application/pdf"'),
      expected_sha256: z.string().regex(/^[a-fA-F0-9]{64}$/).optional().describe('sha256 (hex) of the original file, computed where the file is (shasum -a 256 file). The decoded bytes must match, or nothing is uploaded.'),
      expected_bytes: z.number().int().positive().optional().describe('Size of the original file in bytes. The decoded data must have this size, or nothing is uploaded.'),
      data_base64: z.string().min(1).describe('The file bytes, base64-encoded (without a data: URL prefix).'),
      alt_text: z.string().optional(),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      // Tolerate data: URL prefix in case the agent passed one through.
      const raw = args.data_base64.startsWith('data:')
        ? args.data_base64.slice(args.data_base64.indexOf(',') + 1)
        : args.data_base64;
      // Buffer.from() skips characters that are not base64, which hides the very damage this must find.
      const text = raw.replace(/\s+/g, '');
      if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(text) || text.replace(/=+$/, '').length % 4 === 1) {
        throw new Error('data_base64 is not valid base64: it was changed or cut off on the way. Nothing was uploaded. Send the file itself with create_upload_url and a direct PUT instead.');
      }
      const buf = Uint8Array.from(Buffer.from(text, 'base64'));
      const sha256 = createHash('sha256').update(buf).digest('hex');
      if ((args.expected_bytes !== undefined && args.expected_bytes !== buf.byteLength) || (args.expected_sha256 && args.expected_sha256.toLowerCase() !== sha256)) {
        throw new Error(`The data that arrived is not the original file (${buf.byteLength} bytes, sha256 ${sha256}). Nothing was uploaded. Send the file itself with create_upload_url and a direct PUT instead.`);
      }

      const mint = await client.post<UploadUrlResponse>(siteId, 'media/upload-url', {
        filename: args.filename,
        content_type: args.content_type,
        size: buf.byteLength,
        alt_text: args.alt_text,
      });
      const putRes = await fetch(mint.upload_url, {
        method: 'PUT',
        headers: { 'Content-Type': args.content_type },
        body: buf,
      });
      if (!putRes.ok) {
        throw new Error(`R2 upload failed: ${putRes.status} ${putRes.statusText}`);
      }
      // Verify and freeze the original; images queue private preparation. See
      // upload_media_from_url for the same pattern + rationale.
      let finalizeResult: unknown = null;
      let finalizeError: string | null = null;
      try {
        finalizeResult = await client.post(
          siteId,
          `media/${encodeURIComponent(mint.media_id)}/finalize`,
          { expected_sha256: sha256 },
        );
      } catch (e) {
        // The file itself was refused: sending it again gives the same answer, so nothing is left behind.
        if (e instanceof ApiError && [415, 422].includes(e.status)) {
          await client.del(siteId, `media/${encodeURIComponent(mint.media_id)}`).catch(() => {});
          throw e;
        }
        finalizeError = e instanceof Error ? e.message : String(e);
      }
      return ok({
        media_id: mint.media_id,
        cdn_url: mint.cdn_url,
        filename: mint.filename ?? args.filename,
        content_type: args.content_type,
        size_bytes: buf.byteLength,
        finalize: finalizeResult,
        finalize_error: finalizeError,
      });
    }),
  },
  {
    name: 'update_media',
    description: 'Patch a media item\'s alt text, focal point, filename, public path or use_original. The focal point is the spot every crop of the picture keeps in view, on its own page, in every list and on every screen size: set it once on the picture instead of adjusting each list or block. A rename must be correct: a new filename or public path must end in an extension matching the file\'s type, and nothing is appended (400 media_extension_mismatch otherwise). A public path change is applied at the next publication.',
    inputSchema: {
      media_id: z.string(),
      alt_text: z.string().optional(),
      focal_point: z.object({ x: z.number().min(0).max(100), y: z.number().min(0).max(100) }).nullable().optional().describe('The most important spot of the picture, in percent from the left (x) and the top (y), such as { x: 50, y: 25 } for a face in the upper part. Lists, cards, templates and blocks crop around it; a focal point set on a placed block goes before it there. null clears it. Visitors see it after the next publication.'),
      use_original: z.boolean().optional().describe('true: pages always show the original file of this picture, without a <picture> or smaller variants, also as a background. For film strips and other pictures whose exact pixels matter; the page downloads the whole file. For one <img> in HTML only, write the attribute data-use-original instead. Visitors see it after the next publication.'),
      filename: z.string().optional(),
      public_path: z.string().nullable().optional().describe('Optional path such as /products/photo.jpg. New uploads default to the root filename without date folders. Publication numbers names used by different bytes. Safe old aliases are retained for included media; reserved names do not republish deleted or unused files. Use null to choose the current filename again.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const { media_id, ...body } = args;
      const res = await client.patch(siteId, `media/${encodeURIComponent(media_id)}`, body);
      return ok(res);
    }),
  },
  {
    name: 'generate_image_variants',
    description:
      'Compatibility endpoint that reports pending build-time responsive image work. It does not transcode images synchronously or upload variants from the portal. The organization build engine generates smaller WebP/AVIF widths and the full original width without upscaling during preparation or publication. Finalize each new direct upload with finalize_media; use get_media_preparation to observe queued preparation. Non-processable files, including PDFs, return skipped: true. A variants_pending response is not proof that a file is ready or public.',
    inputSchema: { media_id: z.string() },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const res = await client.post(
        siteId,
        `media/${encodeURIComponent(args.media_id)}/generate-variants`,
      );
      return ok(res);
    }),
  },
  {
    name: 'finalize_media',
    description: 'Finish an upload: verify its integrity, sanitize SVG when needed, and freeze the private original. In connected organization storage, images queue background preparation; PDFs and Office documents need no variants. This does not publish the file. Use publish_media_file for a public PDF or document sharing link, or publish the website for referenced media. Repeating finalize is safe. Pass expected_sha256 to verify the original bytes. A picture whose bytes are not image data (a text file named .jpg) is refused with 422 media_not_an_image, a HEIC photo uploaded as another picture type with 422 media_heic_renamed, and a PNG, JPEG, GIF or WebP whose file is damaged or cut off with 422 media_damaged (upload the original again as a file, not as base64 text). picture_check in the answer says how much of the picture was looked at: the whole file, or for a large one its first and last bytes. HEIC itself is accepted, but most browsers cannot show it and no web versions are prepared: ask for a JPEG instead. If the organization\'s media transfer Worker was deleted in Cloudflare, finalize recreates it once and continues; when it cannot, it answers media_transfer_worker_missing with details.action: run retry_organization_media_migration with prepare_transfer: true, then finalize the same media_id again (no new upload). An upload is left out of list_media until finalize has verified it; one never finalized is removed a day after its upload URL expired.',
    inputSchema: {
      media_id: z.string(),
      expected_sha256: z.string().regex(/^[0-9a-fA-F]{64}$/).optional()
        .describe('sha256 (hex) of the SOURCE file. Mismatch with the stored bytes → 422 (re-upload via create_upload_url + direct PUT).'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const res = await client.post(
        siteId,
        `media/${encodeURIComponent(args.media_id)}/finalize`,
        args.expected_sha256 ? { expected_sha256: args.expected_sha256 } : {},
      );
      return ok(res);
    }),
  },
  {
    name: 'finalize_all_media',
    description:
      'Admin-only compatibility backfill. For customer publishing, returns variants_pending and instructs you to finalize each direct upload using its finalize_url; it does not finalize every private upload. Legacy runtime-storage sites apply missing cache metadata by walking the library synchronously. Neither path transcodes responsive image variants in the portal. Use finalize_media for new uploads and get_media_preparation for background build progress.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client, siteId }) => {
      const res = await client.post(siteId, 'media/finalize-all');
      return ok(res);
    }),
  },
  {
    name: 'suggest_alt_text_context',
    description:
      'Get everything you need to generate good alt-text for a media item: the image URL, a tuned SEO/accessibility prompt, the site\'s content language, and the list of pages where the image is used (with the nearest heading per use site). YOU run the actual vision call with your own model — this endpoint does NOT generate text. After you decide on alt-text, save it with update_media.',
    inputSchema: { media_id: z.string() },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const res = await client.get(
        siteId,
        `media/${encodeURIComponent(args.media_id)}/alt-text-context`,
      );
      return ok(res);
    }),
  },
  {
    name: 'purge_site_media',
    description: 'Permanently delete every media object and record of an ARCHIVED site (archive_site first; an active site returns 409), including its published copies in the public bucket and their Cloudflare cache. Irreversible — the step before retiring a site for good, same as the portal action. Requires an admin key of the organization that owns the site; shared access is refused. One call handles at most 50 records (in id order; objects are deleted in batches and the cache is purged per media host by the site\'s prefix) so it stays within the server\'s request budget: `remaining` > 0 means call again until it is 0 (`after: next` moves past records that keep failing). Returns counts and `complete`; HTTP 207 means something is left: `failed` lists objects that could not be removed (their records are kept — call again to retry exactly those), `remaining` records not handled yet, `public_copies.unrecognized` keys under a file\'s published name that are not recognized copies (reported, never removed: review them), or a cache purge that was not possible. Confirm with the user before calling.',
    inputSchema: {
      after: z.string().optional().describe('`next` from a previous call: continue after that record id, skipping records that keep failing.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, 'media/purge', args.after ? { after: args.after } : undefined))),
  },
  {
    name: 'delete_media_batch',
    description: 'Delete 1–20 explicitly selected media items with bounded concurrency. This has the same irreversible effects and protection checks as delete_media. Inspect each result: HTTP 207 means at least one item is missing, failed or has retained copies. protection explains which other records keep files public. Retry leftover copies with remove_published_media_copies; do not delete referenced records without the owner’s instruction.',
    inputSchema: { media_ids: z.array(z.string()).min(1).max(20) },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.del(siteId, 'media', undefined, args))),
  },
  {
    name: 'delete_media',
    description: 'Delete a media item and everything it left behind: its stored original and prepared variants, every published copy in the organization\'s public R2 bucket (the file, its .v2 webp/avif variants, receipts and share copies, on every media host address it was served at), and the Cloudflare cache of each of those URLs. Copies another existing media record still uses (the same file imported twice) are kept and listed under `protected`. The record is deleted at once; `public_copies` reports `removed`, `failed`, `protected`, `unrecognized` (keys under the file\'s published name that are not copies Typeroll recognizes — never removed automatically; review them and remove them with remove_published_media_copies by media id plus URL), `purged` and `purge_unavailable` (the Cloudflare connection lacks the optional Cache Purge permission, or the media host is not in a zone it can manage — the message says how to grant it). `complete: true` (HTTP 200) only when every copy was removed and purged; otherwise HTTP 207 with `complete: false` and `incomplete_reasons` (objects_failed, lookup_failed, objects_unrecognized, objects_protected, private_failed, purge_unavailable, purge_failed). Anything retryable is kept as a pending tombstone and remove_published_media_copies with the same media id retries exactly that. Extension installation credentials cannot delete media (403); people and API keys with write access can. `warnings`/`references` list redirects and main-version content that still point at the file (nothing is changed). The live site keeps referencing the file until the next publication, so publish afterwards. Confirm with the user before calling: published copies cannot be restored.',
    inputSchema: { media_id: z.string() },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const res = await client.del(siteId, `media/${encodeURIComponent(args.media_id)}`);
      return ok(res);
    }),
  },
  {
    name: 'remove_published_media_copies',
    description: 'Remove published copies of media that is ALREADY DELETED from the library (deleted before delete_media removed copies, or a delete that returned 207): the objects in the organization\'s public R2 bucket and the Cloudflare cache of their URLs, through the organization\'s stored Cloudflare connection. Give `media_ids` (copies are found from the deletion tombstone and the media manifests of this site\'s publications, including variants, receipts, share copies, aliases and the private original and prepared variants) and/or exact `urls` (must be on one of this site\'s media hosts, under its media prefix, and be a media copy, or a key listed as `unrecognized` under one of the media_ids in the same call; anything else is refused with a code). Never removes a file an existing media record still uses (refused or `protected`; delete that record with delete_media instead) — copies used only by the live publication ARE removed, which breaks those images until the next publication. Keys under a file\'s published name that are not recognized copies are reported per base in `public_copies.unrecognized` and NEVER removed automatically: show them to the user, and remove reviewed ones by passing their URLs with the media id. Run with `dry_run: true` first and show the user `public_copies.would_remove`, `unrecognized` and `urls`; then call again without it. Publications are read 25 per call, newest first: when `publications.remaining` > 0, call again with the same media_ids and `publications_after: publications.next` until it is 0. `complete: true` (HTTP 200) only when every requested media id and URL was found, every copy was removed and its cache purged, and every publication was read; otherwise HTTP 207 with `complete: false` and `incomplete_reasons` (media_not_found, media_refused, url_refused, url_absent, lookup_failed, objects_failed, objects_protected, objects_unrecognized, private_failed, purge_unavailable, purge_failed, publications_unreadable, publications_remaining). Calling again with the same input retries what is left; a URL already removed reports `absent` (its cache is purged again on every media host). Reports per object and per URL, `cache.purged`/`purge_unavailable` (grant the optional Cache Purge permission in Publishing → Cloudflare account → Reconnect, then call again), `cache.prefixes` with `purge_prefixes`, and `references`/`warnings` for redirects and content that still point at the files. Requires an admin of the organization that owns the site (shares, Extension credentials and site keys minted outside that organization are refused).',
    inputSchema: {
      media_ids: z.array(z.string()).max(100).optional().describe('Ids of deleted media records.'),
      urls: z.array(z.string()).max(500).optional().describe('Exact public URLs of copies, e.g. https://media.example.com/media/<site prefix>/<hash>-<name>.jpg.v2.original.<hash>.webp.'),
      dry_run: z.boolean().optional().describe('true: list exactly what would be removed and purged; nothing changes.'),
      scan_publications: z.boolean().optional().describe('Default true: read this site\'s publication manifests to find copies by media id. false: use tombstones and urls only.'),
      publications_after: z.string().optional().describe('`publications.next` from the previous call: read the next batch of older publications.'),
      purge_prefixes: z.boolean().optional().describe('true: after the file purge, also purge each copy\'s base by URL prefix on every media host (covers query-string variants and URLs nobody recorded). When the zone refuses a prefix purge, the file purge stands and `cache.prefixes` says so.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, 'media/published-copies', args))),
  },
];
