---
title: Media Tools
description: Upload images and other media through Typeroll’s media storage.
---

Media storage follows the selected Organization. Before customer storage is ready, uploads can use the configured Typeroll runtime storage. As soon as R2 is connected and verified, new uploads go directly to the Organization's storage. Public media hosts are applied during publishing. See [Publishing setup](../../guides/customer-publishing/).

## Publish a PDF or document without a website build

From Core 0.3.44 / MCP 0.45.147, `publish_media_file { media_id }` copies a
finalized PDF to the connected organization's public R2 bucket and verifies
its anonymous HTTPS response, MIME type and SHA-256 before returning
`public_url`. The REST equivalent is
`POST /api/v1/sites/{site_id}/media/{media_id}/publish`. From Core 0.3.129 it
also publishes Word, Excel and PowerPoint documents (`.docx`, `.doc`, `.xlsx`,
`.pptx`), with their own `Content-Type` and `Content-Disposition: attachment`,
so visitors download them; a PDF still opens in the browser.

This needs site admin permission, the same as a deploy, and a configured
organization media domain; it does not need a build engine or GitHub. Editors,
write shares and Extension installation credentials are refused with 403. Ask for permission to make the
file public. Do not share the authenticated `cdn_url` of a private upload.
`read_media` includes `file_publication` (`pending` or `public`, URL and
verification timestamp), independently of `published_url`, which describes the
latest website publication. Only a verified `public` result is ready to share.

Retry the same operation after `media_file_copy_failed` or
`media_file_verification_pending`. A pending copy may already be public; its
address is retained for deletion and recovery. `media_domain_required` and
`media_storage_unavailable` need Publishing setup; `media_file_not_ready`
needs upload finalization; `media_file_busy` means another publication or
removal must finish first. Other files (images, video, audio) return
`media_file_type_unsupported`.
A file that has been [replaced](#replace-a-file-everywhere) returns 409
`media_replaced`; publish the replacement instead.
The endpoint never starts a website build or changes DNS.

The link remains stable across retries, display-name edits and website
publications. From Core 0.3.49, a replacement upload uses a new permanent
filename, numbered when necessary; older releases used content-based names. Deleting the
library item removes its explicit public copy as well. See the
[editor's PDF workflow](../../guides/media-for-editors/#publish-a-pdf-and-share-its-link).

## Which address should an agent use?

| Value              | Meaning                                                                                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `media_id`         | Stable library identity. Keep it for reads, finalization, replacement and removal.                                                                          |
| `cdn_url`          | Reference to use in saved content after upload verification. In connected storage it is an authenticated editor URL, despite the name.                      |
| `public_path`      | Preferred or allocated path within the Site's media area. It is not a hostname or proof of public delivery.                                                 |
| `original_url`     | Public address of the original file as the latest publication serves it, or `null` with `original_url_note` saying why. Use it in CSS and outside the site. |
| `published_url`    | Address recorded by the latest main website publication that included the file. It may be absent before publication.                                        |
| `file_publication` | Separate PDF publication state; only `state: "public"` with the current byte identity is a verified sharing link.                                           |
| `public_url`       | Verified public address returned by `publish_media_file`.                                                                                                   |

`readiness.selectable: true` permits use in content; it does not mean that the
file is public. HTTP 202/pending and failed imports are not usable assets.

An image or file field stores the file's address. From Core 0.3.143 it also
accepts a `media_id` of the same Site and stores that file's `cdn_url` instead.
This holds for a content type's fields, block data, a page's `og_image`, Site
fields and the logo, icons and sharing image in Site settings. HTML needs the
address itself. A new value that is neither an address nor a file in the
library, such as a bare file name, is refused with 400 `invalid_field_value`
and the field's path; so is a PDF, video or other file in an image field. A
file that is not ready answers 409 `media_not_ready`. Values saved earlier do
not stop a page from being saved.

Finalization and private image preparation do not publish a file. The website
publisher rewrites verified editor references, imported aliases and variant
references to the frozen public addresses. Do not replace them with guessed
R2 keys, signed PUT URLs or manually concatenated filenames.

## Direct file uploads through the API

Browsers, scripts and AI agents can upload a local file directly to the
Organization's R2. The WordPress helper plugin is not required.

1. Send `POST /api/v1/sites/{siteId}/media/upload-url`, authenticated with
   `Authorization: Bearer <API key>` and write permission:

   ```json
   {
     "filename": "photo.jpg",
     "content_type": "image/jpeg",
     "size": 123456,
     "alt_text": "Describe the image"
   }
   ```

2. Send the file bytes with `PUT` to the returned `upload_url`, using the same
   `Content-Type`. Do not send your Typeroll API key to this URL. It is a temporary
   grant for this one object; the client does not need R2 credentials.
3. After a successful upload, send `POST` to the returned `finalize_url`, with
   your Typeroll API key. Wait for successful verification before using the asset.
   Keep the returned `media_id`; do not construct a media URL yourself. The
   returned `filename` is the stored name; see
   [file names and types](#file-names-and-types).

With verified Organization storage, the upload goes from the client to R2 and
Core 0.1.97 verifies it in the customer's Cloudflare account. Typeroll handles
permissions, metadata and status. Responsive variants are prepared separately.
The selected GitHub or Cloudflare build provider does not change this route.

## Upload links

Sometimes the file cannot reach storage directly:

- The person attached it in a chat. It has no public address, and an AI
  assistant cannot send its bytes.
- The agent's environment refuses the storage host, often with a 403 from
  `*.r2.cloudflarestorage.com`.

For both cases an upload link takes one file through the Typeroll portal
itself. Make the link when the file is about to come, not in advance.

1. Make the link: call `create_upload_link`, or send
   `POST /api/v1/sites/{siteId}/media/upload-links` with write permission and
   `{ "filename": "chair.jpg", "alt_text": "…", "minutes": 60 }` (all optional).
   The answer has `upload_url` (on the portal), `link_id` and `expires_at`.
2. Send the file in one of two ways:
   - **The person** opens `upload_url` and drops or picks the file there. The
     page computes the file's sha256 and sends it along.
   - **An agent with the file on disk** sends it with `PUT`:

     ```sh
     curl -T chair.jpg -H "Content-Type: image/jpeg" \
       -H "X-Content-SHA256: $(shasum -a 256 chair.jpg | cut -d' ' -f1)" "$UPLOAD_URL"
     ```

   Typeroll compares the sha256, stores the file in the site's media storage
   and finalizes it. A file whose sha256 differs is refused with 422
   `media_integrity_failed`, and the link stays open for another try.

3. Read the link: call `get_upload_link`, or send
   `GET /api/v1/sites/{siteId}/media/upload-links/{link_id}`, until `status`
   is `uploaded`. Then write its `cdn_url` in the field, block or HTML that
   shows the file.

A link takes one file: an image, a PDF, an MP4 or WebM video, or MP3, M4A or
OGG audio, up to 25 MB.
It works for 60 minutes by default and for at most 24 hours. A used link
answers 409 and an expired one 410. `upload_url` holds a secret, so give it
only to the person who adds the file.

For an import, check the storage prerequisite below **before requesting upload
URLs or creating content**. Ordinary newly authored uploads may use draft
runtime storage before Organization storage is connected. That allowance must
not be used to bypass the import prerequisite. For files already available at a
public URL, use the URL-import endpoint below; the agent does not need to download
and re-upload their bytes.

## SVG files

An SVG opened directly from the media host or the website is a document in which
browsers can run script. Typeroll therefore stores SVG only in sanitized form:
finalize, and every URL or WordPress import, rewrites the file as static vector
graphics before it is stored or published. Files with the type `image/svg+xml`
(or another XML type) or a filename ending in `.svg` are treated as SVG and are
stored as `image/svg+xml`.

- **Kept:** shapes, paths, text, groups, `<symbol>` and `<use>` with in-document
  `#id` references, gradients, patterns, clip paths, masks, markers, common
  filter primitives, `<title>` and `<desc>`, `<style>` and `style` CSS, animation
  of presentation attributes, and raster images embedded as
  `data:image/png|jpeg|gif|webp|avif;base64`.
- **Removed:** scripts, event handler attributes, `<foreignObject>`, links (the
  link's content stays), DOCTYPE and entity declarations, processing
  instructions, comments, editor metadata, any `href` that is not an in-document
  `#id`, CSS `url()` that does not point to an `#id`, `@import`, and animation of
  links or event handlers.
- **Rejected:** a file that is not a well-formed SVG document, such as HTML, XML
  whose root is not `<svg>` or compressed `.svgz`, returns HTTP 400 with
  `media_svg_invalid`. A truncated SVG returns 422 like other corrupted uploads.
  Nothing is published; export the file again and upload it.

The stored bytes differ from the uploaded bytes. For an SVG, finalize returns the
`sha256` and `size_bytes` of the stored file together with `svg_sanitized: true`,
`source_sha256` (the file you sent) and `removed` (the kinds of content that were
removed). `expected_sha256` is still the hash of the file you sent, also on retries.

Sites that use the server's platform storage instead of Organization storage
stage SVG uploads in a private bucket, because every object in the public bucket
is reachable as soon as it is written. The sanitized file appears at `cdn_url`
after finalize. On a self-hosted server the private bucket is `R2_PRIVATE_BUCKET`;
without it, SVG uploads return 503 with `svg_staging_unavailable`. SVGs stored in
that public bucket earlier are sanitized in place once, by their next finalize
or by the backfill that runs when a site is deployed; later deploys skip files
that already hold their recorded sanitized bytes, and a dry run changes nothing.
A file that cannot be sanitized is served only as a download when it contains
anything that could run or load content (scripts, event handlers, `javascript:`
URLs, `<foreignObject>`, entity declarations, style sheets, external `href`
values or a non-UTF-8 encoding). Otherwise it stays as it is, so an existing
logo keeps displaying. Either way each deploy lists the file in `job.warnings`
until you replace it with a plain SVG.

The rewrite changes the bytes at an existing public URL. CDNs and browsers may
keep serving the previous bytes until their cached copy expires, up to the
cache lifetime of the original response (platform uploads are cached for up
to a year). After the first deploy on Core 0.2.113, purge the media host's
CDN cache, or at least those SVG URLs, so the sanitized files are served
everywhere.
SVGs that were stored in Organization or draft storage before sanitizing existed
are sanitized when they move to Organization storage and, at the latest, when a
publication references them: publishing stores a sanitized copy as a new
original and publishes that. A dry-run publication checks these files without
storing anything. An SVG that cannot be sanitized is left out of the
publication: its bytes are not published, references to it in pages become
empty, and the rest of the site is published. The deploy job lists each
excluded file in `job.warnings` (`get_deploy_status`, Deploy history), naming
the media ID and filename; upload a plain SVG, select it instead and publish
again. Preparing a domain change rebuilds the last publication exactly, so it
stops with HTTP 409 and `media_svg_unsanitized` while that publication contains
an unsanitized SVG; publish the site once first. Typeroll never publishes an SVG
that was not sanitized.

In the Media library, the media picker and chat attachments, a file that finalize
refuses because of the file itself (`media_svg_invalid`,
`media_extension_mismatch`, HTTP 415 or 422) is removed again and the reason is
shown, instead of leaving a broken item in the library. A concurrent change
(`media_revision_conflict`) or a rate limit is retried; other errors, such as
an expired sign-in, keep the uploaded file and show the reason.

## Public names and folders

From **Core 0.3.49** (MCP **0.45.150**), new uploads use the root filename with
no automatic year/month folders. `public_path` accepts an optional folder such
as `/products/photo.jpg`; `null` clears the choice. The first publication
reserves the final name. Different bytes with the same name receive `-2`, `-3`,
and so on, including after deletion; identical files may share a name.

WordPress imports retain upload-relative folders such as `2024/05/photo.jpg`
and omit the `wp-content/uploads` and multisite prefixes from new addresses.
An explicitly chosen import filename can include folders or select the root.
A later display-name edit does not move an already published file. Previous
safe aliases are retained for media still included in the publication; normal
replacements do not create one redirect per file. Deleted or unused history is
not republished merely because a name remains reserved. See [media for editors](../../guides/media-for-editors/#file-names-and-folders)
and the [media redirect policy](../redirects/#image-and-file-addresses).
Cloud requires the matching platform release; self-hosted installations must
update Core. Responsive variants retain generated recipe and content names.

A chosen `public_path` is an absolute path such as `/products/photo.jpg`, not
a URL. Hostnames, queries, fragments, empty segments, dot traversal and reserved
control paths are refused; the extension must match the file type. Automatic
names normalize unsafe characters and Unicode before claiming an address.
Read the allocated path or returned public URL instead of predicting a suffix.
Allocation history is managed by the server, not writable metadata.
`media_revision_conflict` asks you to refresh/retry a concurrent change;
`media_path_collision` asks for another name or folder when allocation cannot
find an available one. Neither error permits overwriting another file's bytes.

## File names and types

When media is published on the website host, the static host chooses each file's
`Content-Type` from its extension. A filename or `public_path` must therefore end
in an extension that belongs to the file's type. Extensions are compared without
regard to case.

| Type                                        | Allowed extensions               |
| ------------------------------------------- | -------------------------------- |
| `image/jpeg`                                | `.jpg`, `.jpeg`, `.jpe`, `.jfif` |
| `image/png`                                 | `.png`                           |
| `image/apng`                                | `.apng`, `.png`                  |
| `image/gif`                                 | `.gif`                           |
| `image/webp`                                | `.webp`                          |
| `image/avif`                                | `.avif`                          |
| `image/svg+xml`                             | `.svg` (stored only sanitized)   |
| `image/x-icon`, `image/vnd.microsoft.icon`  | `.ico`                           |
| `image/bmp`                                 | `.bmp`                           |
| `image/tiff`                                | `.tif`, `.tiff`                  |
| `image/heic`, `image/heif`                  | `.heic`, `.heif`                 |
| `image/jxl`                                 | `.jxl`                           |
| `application/pdf`                           | `.pdf`                           |
| Word (`…wordprocessingml.document`)         | `.docx`                          |
| `application/msword`                        | `.doc`                           |
| Excel (`…spreadsheetml.sheet`)              | `.xlsx`                          |
| PowerPoint (`…presentationml.presentation`) | `.pptx`                          |
| `video/mp4`                                 | `.mp4`, `.m4v`                   |
| `video/webm`                                | `.webm`                          |
| `audio/mpeg`                                | `.mp3`                           |
| `audio/mp4`, `audio/x-m4a`                  | `.m4a`                           |
| `audio/ogg`                                 | `.ogg`, `.oga`                   |

Uploads accept images, PDFs, Word, Excel and PowerPoint documents, MP4 or WebM
video and MP3, M4A or OGG audio of these types, up to 25 MB per file. Publishing
serves audio as a passive file with its own type, like video. The full Office
types are `application/vnd.openxmlformats-officedocument.wordprocessingml.document`,
`…spreadsheetml.sheet` and `…presentationml.presentation`. From Core 0.3.129
documents are stored on the organization media host with
`Content-Disposition: attachment`, so they download; on the website host the
static host serves them by extension. Office files with macros (`.docm`,
`.dotm`, `.xlsm`, `.xlsb`, `.pptm` and their templates) are refused with
`media_type_unsupported`, whatever type they are sent as; save them without
macros first. A longer or larger video is compressed to fit
first (`ffmpeg` with H.264 for MP4 or VP9 for WebM; a 1080p clip of about 90
seconds fits at 2 Mbit/s). Records from earlier imports can also be QuickTime
video (`.mov`), WAV audio (`.wav`) or fonts (`.woff`, `.woff2`).

A refused type answers 415 `media_type_unsupported` with an `error` that names
what works, for example `MOV videos are not supported. Export the video as MP4
(H.264) or WebM and upload that.` for an iPhone or iPad video
(`video/quicktime`); Typeroll does not convert MOV. A file over 25 MB answers
413 `media_too_large` with its size in MB. The portal says the same before
sending the file.

### Large films

On a Site with the Advanced Design app, a Site administrator can send a film
of up to 4 GB (MP4, MOV or WebM) to the library. The app prepares it: the
library gets a re-encoded MP4 and WebM and a poster image as ordinary media
items. The prepared files are new encodings, not the file that was sent. The
original is not a library item: it is kept in the Organization's own storage
when the Organization has one, unless an administrator turned that off in the
app's settings under **Extensions**; without own storage it is not kept.

In the portal's Media library such a Site takes a film over 25 MB, or a MOV,
like any other file: it uploads with progress, shows **Processing film…** and
the finished files appear in the list. Through the API, with an administrator's
key or personal connection:

1. `POST /api/v1/sites/{siteId}/media/films` with
   `{ "filename": "tour.mov", "content_type": "video/quicktime", "size": 912345678 }`
   answers 201 `{ upload: { upload_id, part_size, parts, part_url, complete_url } }`.
2. Send the file in `parts` pieces of `part_size` bytes (the last one shorter):
   `PUT` each to `part_url` with `{n}` replaced by the part number from 1. Each
   answers `{ part_number, etag }`. Then `POST` `{ "parts": [{ part_number, etag }, …] }`
   to `complete_url`. Both addresses carry their own authority: send no
   `Authorization` header to them and do not store or share them.
3. `POST /api/v1/sites/{siteId}/media/films/{uploadId}/process` answers 202
   `{ job }`.
4. `GET /api/v1/sites/{siteId}/media/films/jobs/{jobId}` answers `{ job }` with
   `state` (`queued`, `running`, `importing`, `done` or `failed`), `step`,
   `progress` (0 to 1) and, when `done`, `media` (`[{ media_id, kind, format,
width?, height? }]`, where `kind` is `video` or `poster`) and a `block` that
   plays the film; a `failed` job has `error`. Ask every few seconds.
   `GET …/media/films/jobs` lists the Site's recent film jobs.

One film becomes several library files: a poster and its renditions. Once the
job has been read as `done`, each of those media records carries
`film: { id, role, format, width?, height? }` in `GET …/media` and
`GET …/media/{id}`: `id` is the job's id and `role` is `poster` or `rendition`.
Group on `film.id` to show one film as one item; the file names are not a
contract. Available from Core 0.3.183; files of films made earlier have no
`film` field.

`GET /api/v1/sites/{siteId}/media/films` answers
`{ available, code?, max_bytes, content_types }` without starting anything, and
each Site of `GET /api/v1/sites` says the same as `can.films`. Refusals carry a
`code`: 403 `film_admin_required` (not a Site administrator), 409
`film_app_required` (the Site has no Advanced Design app) or
`film_storage_required` (the Media library takes no uploads now, see the upload
status above; asked before anything is sent), 415
`unsupported_film_type`, 413 `film_too_large`, 400 `filename_required` or
`film_upload_invalid`, 404 `film_job_not_found`, and the app's own refusal
passed on as `film_upload_refused` or `film_processing_refused` (for example
429 when too many films are being prepared at once). On a Site without the app
the 25 MB limit and the MOV refusal above apply.

An app that needs to keep a larger file, or one of a type a site cannot
publish, stores it as an
[original](../../extensions/originals/) in the Organization's own storage
instead. Originals are not media items and are never published.

A block can offer the same video in several sizes and formats: `core/video`
takes `sources` and sections, containers and calls to action take
`background_video_sources`, each a list of `{ src, width, type }`. See
[Blocks](../blocks/library/#motion-background-media-and-story-blocks-render-version-14).

- Uploads and imports (`upload-url`, `create_upload_url`, `upload_media_*`,
  URL and WordPress imports) append the type's canonical extension when the
  filename has no extension or one that belongs to another type: `logo`
  uploaded as `image/png` is stored as `logo.png`, `photo.html` as
  `photo.html.png`, and `render.php` imported as `image/png` as
  `render.php.png`. The response's `filename` is the stored name. Types outside
  the table return HTTP 415, and nothing is created; an image type outside the
  table carries the code `media_type_unsupported`. QuickTime video
  (`video/quicktime`, `.mov`, what iPhones record) is refused too: export it as
  MP4 first.
- A URL import with a `filename` names a new item. When the source URL matches
  an item the site already has (copied, or an unfinished import of the same
  URL), that item is returned with its existing name; rename it with
  `update_media` if needed.
- Renames are not corrected. `PATCH /api/v1/sites/{siteId}/media/{mediaId}`
  (`update_media`) and the Media library return HTTP 400 with
  `media_extension_mismatch` when a changed `filename` or `public_path` does not
  end in an extension of the stored type. Unchanged values are accepted, so
  older records stay editable.
- Publishing never serves a file under an extension that does not match its type.
  An older record whose name or `public_path` does not match is published with
  the type's extension appended, for example `/photo.html.png`, and its page
  references are rewritten to that address. A record of any other type is
  published as a download with `.bin` appended. Earlier publications' files
  with mismatched names, or unsanitized SVGs, are not published again.

Published websites send `X-Content-Type-Options: nosniff` for every file. Files
ending in `.svg`, `.SVG`, `.svgz`, `.xhtml` or `.xht` also receive
`Content-Security-Policy: sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self' data:`,
so an SVG opened directly cannot run script on the website's address. SVGs used
in `<img>` or CSS display as before. PDFs are not sandboxed, so browsers keep
showing them inline.

## `get_import_readiness`

Available with Core 0.1.95 and MCP 0.44.68. Call before starting an import. Returns
`ready`, `message`, `code` and `settings_url`. Imports return HTTP 409 with
`import_storage_required` until the organization’s own storage is verified.

The public API exposes the same check at
`GET /api/v1/sites/{siteId}/media/import`. Submit an import with:

```json
{
  "source_url": "https://old.example.com/uploads/photo.jpg",
  "filename": "photo.jpg",
  "content_type": "image/jpeg",
  "alt_text": "Describe the image"
}
```

Send this JSON to `POST /api/v1/sites/{siteId}/media/import` with your site or
organization API key. Only write access may import; the authenticated site’s
owning organization determines the destination. For extensionless source URLs,
provide `filename` and `content_type`. Completed imports are reused on retry.

A successful import answers HTTP 200 with `media_id`, `cdn_url`, `filename`,
`content_type`, `size_bytes`, `finalize` and `import.state` `complete`. When
the media record exists but the copy fails for a passing reason, the import
answers **HTTP 202** instead of 503:

```json
{
  "media_id": "…",
  "cdn_url": null,
  "filename": "photo.jpg",
  "content_type": "image/jpeg",
  "size_bytes": null,
  "finalize": null,
  "finalize_error": null,
  "import": {
    "state": "pending",
    "error_code": "media_source_temporarily_unavailable",
    "message": "…",
    "retry": {
      "automatic": true,
      "next_attempt_at": "2026-11-09T12:01:00.000Z",
      "failed_attempts": 1
    },
    "details": {
      "upstream_status": 503,
      "worker_code": "media_source_temporarily_unavailable"
    }
  }
}
```

Passing reasons are a busy or rate-limited source
(`media_source_temporarily_unavailable`), an interrupted or timed-out transfer
(`media_transfer_interrupted`, `media_transfer_timeout`), a busy transfer Worker
(`media_transfer_busy`), destination storage answering 5xx
(`media_destination_unavailable`), Cloudflare stopping the transfer Worker at
its plan's CPU limit (`media_transfer_resources_exceeded`, error 1102 on
Workers Free; Typeroll then copies that organization's files one at a time and
Workers Paid raises the limit) and any other 5xx or 429 from the transfer
Worker (`media_transfer_unavailable`, with the HTTP status in
`details.upstream_status`). The site's media migration retries the copy after 1,
5, 15, 30 and 60 minutes; after the last attempt the file is set aside and
listed under `failed_media` (see
[Media migration](/docs/guides/customer-publishing/#media-migration-and-independent-builds)). Do not import the file
again: poll `GET /api/v1/sites/{siteId}/media/{media_id}` (`read_media`) until
`import.state` is `complete` before referencing it in published content. An
import of the same `source_url` while it is pending reuses the record and tries
the copy at once. From Core 0.3.48, pending imports return `cdn_url: null`;
the address is returned when the copy succeeds. Earlier releases also returned
the reserved address while the file was still unavailable.

A refused source or file (HTTP 4xx, for example `media_source_unavailable` or
`media_integrity_failed`) remains an error and leaves no new media record.
If the import already had a pending record, its identity is retained for
reference repair and its status becomes `failed`, with automatic retries
stopped. Correct the source before retrying.

For many files, send up to four import requests at a time; Typeroll copies up to
four files from one source host at once. A source path with characters such as
`ä` is tried as written and in both Unicode forms (NFC and NFD), so send the URL
as it appears on the old site. Publishing still verifies each file into the
public site, so the first publication after a large import spends time in
`preparing_media`.

## `upload_media_from_url`

Requires verified organization storage. With Core 0.1.97 and MCP 0.44.68 or later, submits the source URL to the customer’s transfer Worker. Neither the portal nor MCP downloads the file body. Returns the stored asset and its stable media URL; private originals require authenticated access.

```
Upload the hero image from https://unsplash.com/... as the OG image for the homepage.
```

The AI agent uses this when importing content from external sources (WordPress, Squarespace, etc.) to transfer images through Typeroll’s media storage.

### Import rate

`upload_media_batch_from_urls` runs four imports at a time, and the portal
allows at most four concurrent transfers per source host. Each file costs a
few seconds of fixed portal work plus the transfer itself: the Worker downloads
the original, writes it to storage and reads it back to verify its checksum. The
rate therefore depends mostly on file size and on how fast the source host
answers. Web-sized images from a fast CDN typically import at 40–50 files a
minute; large originals, slow hosts or hosts that throttle automated requests
are slower. Network errors, 429 and 5xx answers, including Cloudflare error
pages, are retried up to twice inside one call, so a call that succeeds may
still have waited. Such answers also lower the number of copies the portal runs
at once for a while. A call that still fails answers HTTP 202 with a pending
import, as described above; `upload_media_batch_from_urls` marks those results
`pending: true` and counts them in `pending`. Image preparation runs
afterwards as its own job and is not part of this rate.

## `create_upload_link`

Makes a single-use upload link on the portal for one file. See
[upload links](#upload-links). Over REST:
`POST /api/v1/sites/{siteId}/media/upload-links`.

## `get_upload_link`

Reads an upload link: `status` is `waiting`, `uploaded` or `expired`. Once the
file is in, the link carries `media_id`, `cdn_url`, `stored_filename`,
`content_type`, `size_bytes` and `sha256`. Over REST:
`GET /api/v1/sites/{siteId}/media/upload-links/{link_id}`.

## `get_media_upload_status`

The same pre-flight the portal media library uses for its banner: whether
uploads can go through for this site right now. Returns `enabled`, and when
uploads are unavailable a `reason` plus either `settings_url` (Organization
storage needs attention) or `missing` (self-hosted platform storage variables
absent on the server). Read access is enough. Over REST:
`GET /api/v1/sites/{siteId}/media/upload-status`.

Use [`get_import_readiness`](#get_import_readiness) before an import; it applies
the stricter import prerequisite.

## `list_media`

Returns this site’s media assets with stable media URLs, filenames and sizes. A stable URL can identify a private original; it is not necessarily a public delivery URL.

From Core 0.3.94 it can search: `q` keeps files whose filename, title, alt
text or caption contain every word, ignoring case and accents, and `type`
keeps one kind of file: `image`, `video`, `pdf`, `document` (Word, Excel and
PowerPoint files, from Core 0.3.129), `audio` or `other`. The same
parameters work on `GET /api/v1/sites/{site}/media`, where `type` also takes
several kinds separated by commas; send them again with each `cursor`.

From Core 0.3.48, each entry also includes `import` and `readiness`:
`{ state: "ready" | "pending" | "failed", selectable: boolean, message: string | null }`.
The library includes unfinished imports so they can be inspected or repaired;
their presence does not mean a file exists. Only choose entries whose
`readiness.selectable` is `true`.

From Core 0.3.161, each entry also has [`original_url`](#public-address-of-the-original).

From Core 0.3.122, a direct upload is listed only after finalize has verified
it, here, in the media picker and in the Media library. An upload that was never
finalized, or whose finalize failed, is not a library item; `read_media` and
`finalize_media` still reach it by `media_id`, so finalize can be retried until
one day after its upload URL expired. After that it is an orphan: the next
upload on the Site removes the record and its uploaded object.

## `read_media`

Reads one media item's metadata by `media_id`. Use it to check a single file,
for example its alt text or variants, without listing the whole library.

For a file imported from a URL, `import` reports its copy: `state` (`pending`,
`complete` or `failed`), `error_code`, `message` and `retry` with `automatic`,
`next_attempt_at` and `failed_attempts`. It is `null` for files uploaded
directly. A `failed` import was set aside after its automatic retries or
refused; import it again or retry media migration in Publishing.

From Core 0.3.48, this response also includes `readiness`, with the same
meaning as in `list_media`. The editor disables selection and previews for
unfinished or failed files. Creating a Page or adding a new private media
reference to a Page or partial draft refuses an unavailable file with
HTTP 409 `media_not_ready` and `details.media_id` / `details.state`. Existing
broken references remain editable so they can be repaired or removed. The
publication check still refuses missing referenced files unless the caller
explicitly accepts publishing without them.

From Core 0.3.161, `media.original_url` is the
[public address of the original](#public-address-of-the-original). For an SVG,
`logo_animation` says whether a [Site logo can play it on
hover](../blocks/library/#animation-on-hover): `{ usable: true, frames, width,
height, size_bytes, notes }`, or `{ usable: false, code, reason }`.

## `update_media`

Changes a file's `alt_text`, `filename`, `public_path`, `focal_point` or
`use_original`. Over REST: `PATCH /api/v1/sites/{siteId}/media/{mediaId}`. See
[use the original file](#use-the-original-file) for `use_original`.

## `upload_media_inline`

Uploads an image or PDF from base64 bytes: `filename`, `content_type`,
`data_base64` and an optional `alt_text`. It is the last choice, for files of a few
kilobytes. Base64 text that passes through a model can be altered without anyone
noticing, also in a very small PNG. Send `expected_sha256` (or `expected_bytes`) of
the original file: when the data that arrives is not that file, nothing is uploaded.
Text that is not valid base64 is refused too.
For anything larger, and always for SVG files, logos and generated images, use
[direct file uploads](#direct-file-uploads-through-the-api) or
[`upload_media_from_url`](#upload_media_from_url), then render the result
before you reference it. Returns `media_id`, `cdn_url` and `filename`.

## `finalize_media`

Call after a successful direct upload of any supported file, including a PDF.
With connected Organization storage, this verifies the uploaded bytes, sanitizes
SVG when needed and freezes the private original. Pass `expected_sha256` (the
SHA-256 of the bytes you sent) to reject a mismatched transfer. The response
includes the stored `sha256`, `size_bytes` and preparation status; sanitized SVG
can have a different stored checksum from the source.

Images queue coalesced private background preparation on the Organization's
build engine; missing variants can also be prepared at publication. PDFs need
no image variants. Finalize does not encode images synchronously, publish a
public URL or build the website. Repeating it is safe. A file that cannot be
verified is not ready to select.

A picture whose bytes are not image data, such as a text file named
`photo.jpg`, is refused with HTTP 422 and `media_not_an_image`; a HEIC photo
uploaded under another picture type (an iPhone photo renamed to `.jpg`) is
refused with 422 and `media_heic_renamed`. Upload the picture again as JPEG,
PNG, WebP, AVIF or GIF.

A PNG, JPEG, GIF or WebP whose file is damaged or cut off is refused with 422 and
`media_damaged`, through every upload path: the portal, the API, inline and URL
uploads, batches, upload links and WordPress imports. One such picture would stop
every publication of the site. The check follows the format's own structure: the
chunks of a PNG up to its end with their checksums, the end marker of a JPEG, the
blocks of a GIF and the length a WebP states. Data after the end, which cameras and
editors add, is fine. AVIF, HEIC, TIFF, BMP and ICO files are not checked for this.
`picture_check` in the answer says how much was looked at: `whole_file`,
`first_and_last_bytes` for a picture above 256 KB that the transfer Worker hashed
(then `not_checked` says what was left out), or `format`.

Finalize verifies the file through the organization's media transfer Worker in
its Cloudflare account. From Core 0.3.122, when that Worker was deleted in
Cloudflare (its address answers HTTP 404 without a Worker answer), finalize
recreates it once, the same way `prepare_transfer` with `recheck: true` does, and
continues; URL imports and media migration do the same. Other 404s, such as a
missing upload object, never recreate the Worker. When it cannot be recreated,
for example because Cloudflare refuses the permission, finalize answers
`media_transfer_worker_missing` (HTTP 409, or 503 while Cloudflare is still
setting it up) with `details.repair_code` (the setup refusal) and
`details.action`: run
`POST /api/v1/publishing/media-migration` with
`{"action":"prepare_transfer","recheck":true}` and an organization API key
(MCP `retry_organization_media_migration` with `prepare_transfer: true`, or
**Publishing → Media storage**), then finalize the same `media_id` again. The
uploaded file is kept; do not upload it again.

Legacy files without a storage receipt use the compatibility finalize path to
verify bytes and apply immutable cache metadata, then request migration to
Organization storage. That compatibility behavior is not a reason to skip
finalization of a new private direct upload.

## `finalize_all_media`

This admin-only compatibility endpoint backfills finalization of older
runtime-storage records. For customer publishing it returns
`variants_pending: true` and tells you to finalize each direct upload using its
`finalize_url`; it does not verify every new private upload for you. On the
legacy runtime-storage path it walks the library synchronously and applies
missing cache metadata, so large libraries may take time. Neither path
transcodes responsive variants in the portal. Use individual `finalize_media`
for new uploads and `get_media_preparation` to observe the build engine.

## `generate_image_variants`

Reports what happens to one image's WebP and AVIF variants (320, 640, 1024 and
1920 pixels wide and the original width, never upscaled). Variants are made at
build time: the Organization's build engine generates them during the next
publication, from the image in Organization storage, so the response says
`variants_pending: true` and nothing is transcoded by the call itself. An image
still in draft storage gets its variants after it moves to Organization
storage. Non-image files are skipped.

From render version 37 (Core 0.3.131), the image set as the site logo (the
`logo` setting, or the image a Site logo block in the header or footer sets)
also gets logo variants 80, 160 and 240 pixels wide in WebP and AVIF, only those
narrower than the image. They are published next to the logo as
`<name>.logo-l1.w<width>.<hash>.webp`/`.avif` with one receipt, and the site
logo's `srcset` lists them beside the ordinary variants, so a logo shown 40 to
60 pixels tall no longer downloads a 320 pixel or wider file. The ordinary
variants and their recipe are unchanged, so no other image is prepared again.
A page lists only logo variants its publication prepared and verified; without
them the logo keeps its earlier markup. Animated logos and SVG logos get none.

From Core 0.3.179, a raster image at least 1024 pixels wide also gets one mid
variant 768 pixels wide, in WebP and AVIF with the same quality as the ordinary
variants. Without it a slot between 640 and 1024 pixels downloads the 1024
pixel file. The mid variant is a role of its own, published next to the image
as `<name>.mid-m1.w768.<hash>.webp`/`.avif` with one receipt. The ordinary
variants, their recipe and their URLs are unchanged, so no existing file is
prepared again and no published address changes. The first publication after
the upgrade reads each such image once and writes its two mid files; later
publications reuse them. A narrower image gets none: its own width already
follows 640 in the list, so a 768 pixel copy would repeat that file or save too
little. Animated images, SVG files and images served as uploaded get none
either. A page lists `768w` between `640w` and `1024w` only for a mid variant
its publication prepared and verified, and leaves it out when it is no smaller
than the next file. Existing `<picture>` markup saved in content keeps the list
it has.

## `suggest_alt_text_context`

Returns what an agent needs to write alt text for one image: the image URL, a
prompt tuned for accessibility and search, the site language and the pages that
use the image, with the nearest heading for each use. It does not generate the
text. Your agent writes it and saves it with `update_media`.

## `delete_media_batch`

From Core 0.3.45/MCP 0.45.148, delete 1–20 explicitly selected `media_ids` per
request, with the same write permission, leases and irreversible effects as
[`delete_media`](#delete_media). REST uses
`DELETE /api/v1/sites/{siteId}/media` with a JSON body:

```json
{ "media_ids": ["first-media-id", "second-media-id"] }
```

Work is bounded and results are per item. HTTP 207 means at least one item is
missing, failed or has retained copies; successful entries have still been
deleted. Read `protection.referenced_by_media_ids` and
`protection.public_urls_retained` when another record keeps bytes public.
Removing that other record is a separate owner decision. Retry cleanup for
already-deleted IDs with `remove_published_media_copies`, not by recreating
or repeatedly deleting the missing library records. Do not use the batch
endpoint to delete files merely because they failed an import.

## `delete_media`

Deletes a media item by `media_id`, and everything it left behind:

- its stored original and its prepared image variants (an original that another
  media record still uses, because the same file was imported twice, is kept);
- every published copy in the organization's public R2 bucket: the file, its
  `.v2.` and `.v3.` `<width>.<hash>.webp`/`.avif` variants, their receipts,
  share copies, logo variants and mid variants,
  at every media host address a publication served it from, and the copies a
  build that served the file from the website host itself wrote into the
  bucket (`media/<media_id>/media/<name>`, from Core 0.3.109);
- Cloudflare's cache of each of those URLs, on every media host of the site.

Objects are deleted in batches, up to 1000 per storage request.

Typeroll lists the copies first and writes a deletion tombstone that already
names every URL to purge and every object to remove. Then the record is
deleted, the objects are removed, the cache is purged and the tombstone shrinks
to what is really left. A deletion interrupted half-way therefore leaves a
tombstone that a retry finishes, including the cache purge.

The response lists what happened in `private_objects`, `private_copies` and
`public_copies` (`removed`, `failed`, `protected`, `unrecognized`, `purged`,
`purge_unavailable`, `prefix_purge`):

- `protected` copies belong to another existing media record (the same file
  imported twice) and stay public until that record is deleted too.
- `unrecognized` lists, per base name, keys that start with the file's published
  name but are neither the file nor a copy the build writes (an older variant
  format, or another name that begins with this one). They are **never removed
  automatically**. Review them; remove the ones that are copies of this file
  with [`remove_published_media_copies`](#remove_published_media_copies),
  passing the media id and their URLs.

`complete: true` (HTTP 200) means every copy was removed and its cache purged.
Otherwise the response is HTTP 207 with `complete: false` and
`incomplete_reasons`: `objects_failed`, `lookup_failed`, `objects_unrecognized`,
`objects_protected`, `private_failed`, `purge_unavailable` or `purge_failed`.
Anything a retry can finish keeps the tombstone pending, and
`remove_published_media_copies` with the same media id retries exactly that.

People and API keys with write access to the site can delete media. Extension
installation credentials cannot, even with `media:write`: deleting removes the
original and every published copy and cannot be undone (HTTP 403,
`extension_media_delete_refused`).

`references` and `warnings` list redirects whose target is one of the file's
addresses (for example a `/wp-content/uploads/…` migration redirect) and pages,
partials, menus and settings of the main version that still reference it.
Nothing is changed for you: update or delete them. The live site keeps
referencing the file until the next publication, so its pages show a missing
image until you publish. Published copies cannot be restored; confirm with the
owner first.

Over REST: `DELETE /api/v1/sites/{siteId}/media/{mediaId}`.

### Cache purge permission

Removing an object from R2 does not remove it from Cloudflare's cache, and
published copies carry a one-year cache lifetime. Typeroll purges each removed
URL through the organization's Cloudflare connection, which needs the optional
**Cache Purge** permission (`cache.purge`) for the account that holds the media
host's zone. Without it, or when the media host is in a zone the connection
cannot manage, the response reports `purge_unavailable` for that host with
what to do: in Publishing, open the Cloudflare account, select Reconnect
Cloudflare and approve Cache Purge (an API token needs Zone → Cache Purge), then
call `remove_published_media_copies` again. For a zone at another provider,
purge the listed URLs there.

## `remove_published_media_copies`

Removes published copies of media that is **already deleted** from the
library: copies of records deleted before `delete_media` removed them, or what a
deletion that answered 207 left. It uses the organization's stored Cloudflare
connection; no Cloudflare token is handed over.

- `media_ids`: deleted media ids. Typeroll finds their copies from the deletion
  tombstone and from the media manifests frozen into this site's publications
  (base file, variants, receipts, share copies, alias addresses, and the
  private original and prepared variants).
- `urls`: exact public URLs. Each must be on one of this site's media hosts,
  under the site's media prefix, and be a media copy. Other hosts, other sites'
  prefixes, live files and paths that are not media copies are refused with a
  `code` (`foreign_host`, `foreign_prefix`, `reserved_path`,
  `not_a_media_copy`, `invalid_url`, `website_host`).
- `dry_run: true` lists exactly what would be removed and changes nothing.
- `scan_publications: false` skips reading publication manifests.
- `publications_after`: the `publications.next` value of the previous call.
  Publications are read newest first, 25 per call, so one call stays within the
  server's request budget. While `publications.remaining` is above 0, call again
  with the same `media_ids` and this cursor.
- `purge_prefixes: true` also purges the cache by URL prefix for each copy's
  base name on every media host, for example
  `media.example.com/media/ab12cd34ef/0123456789abcdef-photo.jpg`. That covers
  query-string variants and derived URLs nobody recorded. The exact URLs are
  always purged first; when the zone refuses a prefix purge, that file purge
  stands and `cache.prefixes` reports `method: "files"` with the reason.

A file that an existing media record still uses is never removed: its id is
refused with `media_exists` (use `delete_media`) and its URLs are reported as
`protected`. Copies that only publications reference are removed — including
copies the live site still shows, which then show as missing images until the
next publication. Keys under a media id's published name that are not
recognized copies are reported in `public_copies.unrecognized` and never removed
automatically. A URL of such a key is accepted when you pass it together with
that media id, so you can remove it after review.

Before anything is deleted, each media id's tombstone records every URL to
purge and every object to remove (also for ids found only in publications). An
explicit URL is purged on every media host of the site even when its object is
already gone, so a retry clears the cache everywhere.

The response reports each object (`objects`, `public_copies`,
`private_copies`), each URL (`removed`, `absent`, `protected`, `refused`,
`failed`), the cache purge per host (`cache.purged`, `cache.unavailable`,
`cache.prefixes`), the publications read (`scanned`, `unreadable`, `remaining`,
`next`), and `references`/`warnings` as for `delete_media`.

`complete: true` (HTTP 200) only when every requested media id and URL was
found, every copy was removed and its cache purged, and every publication was
read. Otherwise the response is HTTP 207 with `complete: false` and
`incomplete_reasons`:

| Reason                                              | Meaning                                                                                 |
| --------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `media_not_found`                                   | No tombstone and no publication read so far lists the id.                               |
| `media_refused`                                     | The media record still exists; use `delete_media`.                                      |
| `url_refused`                                       | A URL is not a media copy of this site (see its `code`).                                |
| `url_absent`                                        | No object at that URL now: removed earlier or never there. Its cache was purged anyway. |
| `lookup_failed`, `objects_failed`, `private_failed` | Storage could not be listed or an object could not be removed.                          |
| `objects_protected`                                 | Another existing media record uses the same file.                                       |
| `objects_unrecognized`                              | Keys that need manual review (see above).                                               |
| `purge_unavailable`, `purge_failed`                 | The cache of some URLs was not purged.                                                  |
| `publications_unreadable`, `publications_remaining` | Some publications were not read.                                                        |

A dry run reports the same, except for the cache. Calling again with the same
input retries what is left. Requires an admin of the organization that owns the
site: shares, Extension installation credentials and site keys minted outside
that organization are refused. Over REST:
`POST /api/v1/sites/{siteId}/media/published-copies`.

```json
{
  "media_ids": ["f9fb91f4-…"],
  "urls": [
    "https://media.example.com/media/ab12cd34ef/0123456789abcdef-photo.jpg"
  ],
  "dry_run": true
}
```

## Media URLs

Use the stable URL returned by the media API instead of constructing an address. A URL ending in `/api/sites/{site}/media/{id}/content` requires authenticated Site access because it identifies a private original: a portal session, or the same `Authorization: Bearer` API key (site or organization) as `/api/v1`, which receives a 302 to a short-lived signed address. Typeroll authorizes images temporarily for previews and resolves public delivery URLs during publishing. Public visitors should never need to log in. Use the returned stable URL in:

To read a private original from a script, call
`GET /api/v1/sites/{siteId}/media/{mediaId}/content` with the API key. It
answers `{ "read_url": "…", "expires_in": 60 }`; fetch `read_url` within a
minute. The MCP tool `read_private_media_url` returns the same address.

From Core 0.3.75 / MCP 0.45.163, a technical client may add
`?variant=w320.webp` (or the MCP `variant` argument) for a prepared variant
reported in the `media.prepared_image` field of `read_media`. The same Site authorization is
required. Only existing, verified slots and formats can be read; an unavailable
variant returns 404. This is optional diagnostic access, not an ordinary
upload step. The editor uses verified smaller images automatically and keeps
animated originals animated. Never save a temporary signed read URL in content.

- `<img src>` attributes in page HTML
- `og_image` and `logo` settings fields
- Page custom fields of type `image`

Do not leave imported content dependent on the original source host. Transfer its media before retiring that host. During publishing, Typeroll includes referenced public media in static output and resolves the Site's preferred media host and paths while preserving shared aliases. See [Website and media domains](../../publishing/domains/).

With Core 0.2.0, publishing stops with `media_reference_unresolved` if an internal
media address cannot be resolved to a public file. The error identifies the
media record to repair. Re-select the asset from this Site’s Media library, or
re-import it if it belongs to another Site. Retry publishing after the reference
is corrected. From Core 0.3.95 a file deleted from this Site's library does not
stop publishing: its references are left empty and the publication's warnings
name it, so it can be replaced under **Media → Deleted files**. Do not make the private originals bucket public.

Preview readiness and public availability are different checks. Verify the
finished site without a Typeroll session, including responsive images, CSS
backgrounds and file downloads, before retiring the import source.

### Published address of a file

From Core 0.3.49, public originals use the [readable immutable names](#public-names-and-folders)
allocated at first publication: root by default, optional/imported folders,
and permanent numeric suffixes for different bytes. Older releases used a
content-hash prefix; private storage keys and generated variants still carry
internal identifiers. Do not compute a public address from any of those keys.

After each successful publication of the `main` version, published media
records carry:

- `published_url`: the absolute URL at which that publication serves the file.
- `published_path`: the path of `published_url` on its host. That host is the
  website when media is served from the site (for example `/media/…`), otherwise
  the Site's media host.

Both are `null` when the latest `main` publication contains no reference to the
file, and absent until the file has been published once. Version (branch)
publications do not change them. Use `published_url` as the target when you
redirect old file addresses after a migration. It changes only when a later
publication serves the file at another address. Responsive variants are
generated from the published file and are not listed separately.

`source_aliases` records source/reference addresses: the original import URL,
earlier storage/CDN/publication addresses and variants. It grows as addresses
are recorded. Membership does not prove that a source URL still works, that
an import was verified, or that every listed address is public. Publishing
resolves recognized references to the included file's current verified address;
check readiness before adding new references. The order is not significant.

Earlier safe publication paths and aliases are retained only for media still
needed by the publication and present in the library. Deleted or unused history
is filtered out before media grants and build totals are frozen. A reserved
filename prevents cache collisions; it does not keep that historical file in
every later website output. Verify required old image and PDF URLs against
working aliases or redirects. An independently published PDF's sharing state
is in `file_publication`, even if a website publication clears `published_url`.
Being omitted from a build is not removal of an existing public R2 object or
CDN response; use the deletion/cleanup endpoints and inspect their result.

### Public address of the original

From Core 0.3.161, `read_media` and `list_media` (and the REST answers behind
them) return `original_url`: the public address of the original file, byte for
byte as stored, as the latest publication serves it. It is for places Typeroll
does not write itself, such as a stylesheet on another website, an email or an
app. The file's details in the media library show the same address with **Copy
address**.

It is `null` while there is none, and `original_url_note` then says why: the
file is not published yet, the latest publication does not use it, or its
upload or public copy is not finished. Use the file on the site and publish to
give it an address.

In the site's own content and CSS, use `cdn_url` instead. A publication finds
that address in custom CSS, publishes the file and writes its public address:

```css
.film {
  background-image: url("https://…/api/sites/<site>/media/<id>/content");
}
```

`original_url` also works there, and keeps pointing at the file when it moves,
as long as the file is in the library.

The address can change at a publication when the file gets another `filename`
or `public_path`, when another file replaces it, or when the site gets another
media host. A file that the site no longer uses loses it. The value is worked
out for each answer from what the publication recorded; `published_url` is that
record.

## Use the original file

Typeroll shows smaller AVIF and WebP versions of a picture where they fit. A
film strip, a sprite or pixel art must keep its exact pixels. From Core 0.3.161
there are two ways to always show the original file:

- **For the file:** `update_media { media_id, use_original: true }`, or **Always
  show the original file** in the file's details. It holds everywhere on the
  site: blocks, lists, HTML and backgrounds. `false` ends it.
- **For one `<img>` in HTML:** the attribute `data-use-original`, such as
  `<img src="…" alt="…" data-use-original>`. It is removed from the published
  page.

The page then has the `<img>` alone, without a `<picture>` and without
`srcset`, and visitors download the whole file. A `<picture>` that Typeroll
wrote into a saved page earlier is removed too. Both work at every render
version and reach visitors with the next publication. Share images keep their
own copy.

Two ways to stay in charge of the versions without giving them up:

- An `<img>` with its own `sizes` keeps it, and Typeroll adds the versions for
  that size.
- A `<picture>` you wrote yourself is left alone, with its own sources.

## Image recommendations

| Use                 | Recommended size                              |
| ------------------- | --------------------------------------------- |
| Hero images         | 1920×1080px or 1600×900px                     |
| Open Graph / social | 1200×630px                                    |
| Card thumbnails     | 800×600px                                     |
| Logo                | SVG preferred; PNG at 2× if SVG not available |
| Favicon             | 32×32px PNG or ICO                            |

These are source-resolution suggestions, not instructions to export separate
files for each screen. Upload a sufficiently detailed original; Typeroll
prepares responsive images automatically before publication, without resizing
at request time. Manual conversion, compression settings and HTML image
attributes are not required for ordinary image fields. It never enlarges
missing source pixels.

Automatic raster preparation in Core 0.3.75 covers JPEG, PNG/APNG, WebP,
AVIF, GIF and TIFF, including their supported MIME aliases. SVG stays vector.
Other accepted storage types, such as HEIC, BMP and JPEG XL, do not gain
automatic website-image conversion from the bundled build engine. Storage
acceptance alone is not a guarantee of browser display or an installed decoder.

HEIC (the iPhone camera's default) is the common case: only Safari shows it, so
visitors using Chrome, Firefox or an Android phone see a broken image, and the
build engine's image library cannot decode it to make web versions. In Safari
(iPhone, iPad and Mac), the portal's media library and upload form convert a
picture whose bytes are HEIC/HEIF to JPEG before it is sent: drawn the right
way up at full size (scaled down only above Safari's canvas limit of about
16.7 million pixels), at JPEG quality 0.9, under the same name with `.jpg`, and
without the photo's metadata such as its location. The person is told
"Converted from HEIC to JPEG". Where the browser cannot decode HEIC (Chrome,
Firefox), the file is uploaded as it is. The portal warns when a HEIC picture
is uploaded, opened in the media library or chosen in an image field, and a
publication that contains one lists it among its warnings. Uploads through the
API and MCP are never converted: export the picture as JPEG and upload that
instead.

## Background preparation

With Core 0.1.93, `get_media_preparation` reports private image preparation status,
completed files, total files and any issue requiring attention. `prepare_media`
queues or retries preparation and requires Site admin permission. This does not
publish a site. REST clients use `GET` and `POST` on
`/api/v1/sites/{site}/media/preparation`; `list_media` also includes preparation
status. The Organization's selected, updated shared build engine performs this
work. Original files and prepared draft variants remain private until publication.

Uploads and imports share one preparation job per Site. The job starts once no
new upload has arrived for 30 seconds, and at most five minutes after the first
upload it waits for, so a series of single-file imports or
`upload_media_batch_from_urls` calls becomes one build job instead of one per
file. Files uploaded while a job runs are prepared together in the next round.
`prepare_media` starts at once. While a preparation job runs, it occupies the
Organization's shared build engine like any other build.

A library image whose stored file does not decode, such as a truncated PNG, no
longer stops the job. Preparation records it as unreadable for those exact
bytes, skips it and prepares the rest of the library in a new round.
`get_media_preparation` lists such files in `unreadable_media`. Upload a working
copy to prepare it again.

A preparation build waits in the queue for as long as a publication holds the
engine, up to its six-hour deadline. Publications are not held back by it.

Some stops end a round without saying anything about the images: an engine
update, a runner that Cloudflare did not start, a lost lease, a step time limit
or an interrupted storage transfer. These never end the job. The next round
starts by itself after 5 minutes, and each later wait doubles, up to an hour.
`retry` reports the attempt and the next start, and `error_code` reports the
code that stopped the last round. Only another kind of failure ends the job.
Its `error` then names the cause and the code, and `failed_build_task` names
the build. Prepared variants are kept, so the next round or a publication
reuses them.

A job that stopped under Core 0.2.149 or earlier stays stopped until the next
upload or `prepare_media`, and those releases recorded no code. Its
`error_code` is read from the build that stopped it, for example
`build_queue_timeout` (the build waited too long for a runner) or
`build_cancelled`. When that build never ended or no longer exists, the code
is `media_preparation_cause_unrecorded`. Run `prepare_media` to start the job
again; a publication meanwhile prepares the images it needs itself.

## Responsive image resolution (Core 0.2.37+)

The build engine's private preparation and static publication create AVIF and WebP images
at the supported smaller widths and at the original image width. Exact preset
widths are included once; small originals also receive a full-width candidate.
Typeroll never enlarges the generated pixels. A layout wider than the original
can still enlarge it on screen, so upload enough resolution for its intended use.

From Core 0.3.75, responsive selection also accounts for verified transfer
size. If a strictly wider variant of the same image and format costs no more
bytes, the narrower candidate is omitted from the generated `srcset`. This
does not relabel widths, regenerate files or remove existing public URLs.
Candidates without verified byte metadata remain available. Existing picture
sources are adjusted only when every candidate is unambiguously matched to
the same image and format. The browser still chooses among the retained
candidates using the real widths and layout sizes.

This prevents a modern browser from selecting a smaller image just because its
chosen `<picture>` format lacks the original width. Changing `sizes` alone cannot
recover missing pixels. Previewing the original is not a substitute for checking
the published derivative at the intended viewport and pixel density.

Existing sites adopt this on their next publication. Each preparation recipe
uses separate immutable cache addresses: `v2` from Core 0.2.37 and the current
`v3` from Core 0.3.75 (camera orientation and animated originals). The first
publication after a recipe change prepares new variants once. Later unchanged builds keep reusing their verified receipts
and files. Older safe image paths are retained for included media.
The API/MCP `generate_image_variants` endpoint reports pending work; calling it
again does not regenerate metadata or force synchronous encoding. Verify the
new publication and its chosen derivatives; no customer CSS patch is needed.

### Image size from the width

From [render version 42](../settings/#render-versions), an `<img>` in HTML with
a `width` in pixels and no `sizes` gets its size from that width:
`<img src="…" alt="…" width="360">` is published with
`sizes="(max-width: 360px) 100vw, 360px"`, so the browser loads a file for
360 px, or for the screen when that is narrower. Before version 42 it used the
page's or site's `image_sizes_default`, else 800 px on larger screens and the
full width for the first image on the page.

- Only a width you wrote counts. Typeroll adds the file's own `width` and
  `height` to images without them, to keep their space, and those do not count.
  A saved HTML page cannot tell the two apart when they are equal, so there a
  width equal to the file's own is not used.
- When CSS shows the image larger than its `width`, write `sizes` yourself. An
  `<img>` with `sizes` keeps it.
- An image inside a grid or columns keeps the size of its cell.

### Older image variants during publication

From Core 0.2.38, an older generated AVIF/WebP URL may remain available while
the same original image is still included unchanged in the website. This does
not block publication when the image recipe changes. New pages use the new
variants. Removing or replacing the original still requires the corresponding
public removal checks to pass; this is not a general exception for deleted media.

## `purge_site_media`

Permanently deletes every media object and record of an **archived** site, from
the organization's storage — the media step of retiring a site for good. It is
irreversible, so it has two preconditions:

- The site must be archived first (`archive_site`, see
  [Archive a site](../../guides/archive-a-site/)). An active site returns HTTP 409.
- The caller must be an admin of the organization that owns the site: a site API
  key or an organization key of the owning organization. Shared access is
  refused.

One call handles at most 50 media records, in id order, so it stays within the
server's request budget (20 before Core 0.3.109). Objects are deleted in
batches of up to 1000 per storage request (S3 `DeleteObjects`; storage without
it gets one request per object), and the cache is purged once per media host
by the site's media prefix, falling back to the individual URLs where the zone
refuses a prefix purge. The response counts `records` (handled by this call),
`records_total`, `objects_deleted`, `records_removed`, `records_retained` and
`remaining`, and reports the site's published copies in the public bucket and
the cache purge of their URLs in `public_copies`, as for
[`delete_media`](#delete_media). `complete: true` (HTTP 200) means nothing is
left. Otherwise the call answers HTTP 207:

- `remaining` above 0: call again until it is 0. Removed records are gone, so
  the next call continues with the rest; pass `after` with the returned `next`
  to move past records that keep failing.
- `failed` lists objects that could not be removed; their records are kept so
  nothing becomes untraceable, and calling again retries exactly those.
- `public_copies.unrecognized` lists keys under a file's published name that are
  not recognized copies. They are reported, not removed: review them. Deleting
  the site afterwards empties the site's whole media prefix, these included
  (see [Delete a site](../../guides/delete-a-site/#what-is-deleted-and-what-is-not)).

Over REST: `POST /api/v1/sites/{siteId}/media/purge`, with an optional JSON body
`{ "after": "<next>" }`.

Permanent deletion of the site (`delete_site`) is blocked with
`media_present` until this purge has removed every media record. Deleting a
site in the portal runs this purge itself. See
[Delete a site](../../guides/delete-a-site/).

## Replace a file everywhere

`replace_media` records a library-wide replacement without rewriting Pages,
partials or templates. Upload the replacement file first, then inspect the dry run:

```text
replace_media media_id="old-image" replacement_media_id="new-image" dry_run=true
replace_media media_id="old-image" replacement_media_id="new-image" dry_run=false
```

REST: `POST /api/v1/sites/{siteId}/media/{mediaId}/replace` with
`{"replacement_media_id":"new-image","dry_run":true}`. Dry run is the default.
Site administrator access is required; installation credentials cannot perform
this operation. Both files must belong to the same Site and the target must have
finished uploading. Cycles and missing targets are rejected.

This affects that Site's media library across **all versions**. Previews and the
next normal publication resolve saved URLs and registered aliases to the new file.
Existing live output remains unchanged until publication. A domain-only rebuild
keeps its previously frozen media. Neither file is deleted or copied, and no Page
revision is created (`pages_written: 0`). Unrelated files are unaffected.

Page-specific alt text, captions, links and crop settings are not rewritten:
review them if the image's meaning or proportions change. To undo, send
`replacement_media_id: null` with `dry_run: false`, then publish normally when
ready. A file that another library item uses as its replacement cannot be deleted
until that relationship is cleared or changed.

For changing only selected Pages, use `batch_update_pages` with small field-only
patches instead. Both operations save CMS state; neither publishes automatically.
