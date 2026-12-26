---
title: Notebook and Site Record Tools
description: Read and write the Site notebook (brief, voice, search strategy, content plan, rules, decisions, questions, sources and Page notes) and other Site records over MCP or REST.
---

These tools wrap `/api/v1/sites/{siteId}/records` and
`/api/v1/sites/{siteId}/notebook`. The same API key works over REST; see
[calling the same operations over REST](../overview/#calling-the-same-operations-over-rest).
From Core 0.3.131. For what the notebook is for and how to work with it, see
the [Site notebook guide](../../guides/site-notebook/).

Site records are a Site's working data: records that describe or support the
Site but are never published. The notebook is Core's namespace of records
(`notebook`). Apps on the Site can declare
[record types](../../extensions/manifest/#site-record-types-core-03130) in a
namespace of their own, their app id, such as the contact people a directory
app keeps; the same tools read and write those.

## The model

Each record type is declared with a JSON Schema, a shape and permissions:

- A **document** has one record, `default`, with one field, `markdown`. Its
  level-2 headings are fixed. The notebook's documents are `brief`, `voice`,
  `seo` and `content_plan`.
- An **entry** type holds many records. The notebook's entry kinds are `rule`,
  `decision`, `log`, `question`, `source` and `page_note`.

A stored record looks like this:

```json
{
  "namespace": "notebook",
  "type": "rule",
  "id": "k3x9a1",
  "data": {
    "text": "Never promise delivery dates",
    "area": "writing",
    "approved_by": "Anna Berg",
    "approved_at": "2026-12-15T09:12:00.000Z"
  },
  "page_id": null,
  "created_at": "2026-12-15T09:12:00.000Z",
  "created_by": "user_123",
  "updated_at": "2026-12-15T09:12:00.000Z",
  "updated_by": "user_123"
}
```

| Kind        | Required fields                  | Notes                                                                                     |
| ----------- | -------------------------------- | ----------------------------------------------------------------------------------------- |
| `rule`      | `text`, `area`, `approved_by`    | `area` is `writing`, `design` or `operations`. `approved_at` defaults to now. Superseded. |
| `decision`  | `decision`                       | Also `date` (defaults to today), `reason`, `scope`, `alternatives`. Superseded.           |
| `log`       | `summary`                        | Also `links`. The server sets `at` and `actor`. Append-only.                              |
| `question`  | `text`                           | Also `asked_of`, `status` (`open`, `answered`, `dropped`; default `open`), `answer`.      |
| `source`    | `title`, and `url` or `media_id` | Also `authority` (`primary`, `secondary`), `used_for`, `notes`.                           |
| `page_note` | a `page_id`                      | `purpose`, `sources`, `open_questions` and a dated `log` of `{ date, text }` lines.       |

Limits: 40,000 characters per document, 4,000 per entry and 2,000 entries per
kind. A namespace holds at most 50,000 records.

**Nothing is deleted.** There is no delete operation. A changed rule or
decision is added again with `supersedes` naming the old one, which then gets
`superseded_by` and drops out of the active list. Log entries cannot be
changed.

**Every write keeps a revision** with the time, the actor and the previous
value. The last 100 revisions of each record are kept.

**Permissions** follow the Site roles. Everyone with access to the Site reads,
viewers included. Editors and up add and change. Restoring a revision needs an
administrator of the Site. A record type may also mark fields as sensitive:
they are left out of lists and shown only to the roles the type allows.

**Never published.** No build, publication or preview reads Site records. They
are part of the Site's content export, move with the Site at transfer, and
documents and active rules are copied when a Site is created from another.

## Tools

### `read_notebook_document`

One document by `kind`, or one `section` of it by its heading. A document no
one has written yet returns its empty template with `exists: false`.

### `update_notebook_document`

Replaces one `section` with `content` (Markdown without the heading), or the
whole document with `markdown`. The fixed headings must all stay, in order;
use `###` for subheadings. Pass `expected_updated_at` from your read and a
change made in between is refused with `409`.

```
update_notebook_document kind="voice" section="Words to use and avoid"
  content="Say *bakery*, never *café*."
```

### `list_notebook_entries`

Entries of one `kind`, 50 per page (at most 200) with `next_cursor`: oldest
first, except `log`, which starts with the newest. `order` (`oldest` or
`newest`) chooses. `filter` matches the kind's filterable fields: `area` for
rules, `scope` for decisions, `status` and `asked_of` for questions,
`authority` for sources. `page_id` keeps the entries about one Page. Superseded
rules and decisions are left out unless `include_superseded: true`.

```
list_notebook_entries kind="question" filter={status:"open"}
list_notebook_entries kind="page_note" page_id="about"
list_notebook_entries kind="decision" order="newest" limit=5
```

A newest-first page can hold fewer entries than `limit` when a filter matches
few of them; keep following `next_cursor` until it is absent.

### `add_notebook_entry`

Adds an entry of `kind` with its `data`. Pass `page_id` for a Page note (and
optionally for a question or source), and `supersedes` to replace a rule or
decision. Invalid input returns `errors` with the path of each problem.

```
add_notebook_entry kind="rule"
  data={text:"Never promise delivery dates", area:"writing", approved_by:"Anna Berg"}
```

### `update_notebook_entry`

Changes some fields of an entry: answer a question, edit a Page note. A field
set to `null` is cleared. Log entries cannot be changed.

### `list_notebook_revisions`

The revisions of a document (leave out `entry_id`) or of an entry, newest
first. Pass `revision_id` to read one revision with its previous value.

### `restore_notebook_revision`

Administrators only. Returns a document or an entry to the value it had
before the given revision. The restore is itself a new revision, so it can be
undone the same way.

### `list_site_record_types`

Every record type on the Site you may read, with its schema, shape,
filterable and sensitive fields, permissions and limits, and how many records
it holds. An app's types name the app (`app`: `id`, `name`, `status`), and
`apps` lists each app once with its `guidance` for agents and
`documentation_url`: follow them before writing the app's records. The types of
a disabled or uninstalled app are `read_only` and not `writable`; an
uninstalled app's records are deleted at `read_only.delete_after`, 30 days
after uninstalling.

### `list_site_records`, `read_site_record`, `add_site_record`, `update_site_record`

The general form of the notebook tools: they take a `namespace` and `type`
and validate against the type's declared schema. `read_site_record` reports
the sensitive fields your role may not read in `hidden_fields`.
`list_site_records` lists oldest first, or newest first with
`order: "newest"`. Writing a read-only app type answers HTTP 409 with
`code: "record_type_read_only"`.

### `read_site_instructions`

Not new, but extended: after `select_site`, it returns the Site's agent
instructions and editorial constraints together with the active rules, the
`voice` document and an index of the notebook with sizes and last changes.
`page_building` is the platform's short rule for Page bodies: blocks in the
content type's template, `body_html` for plain HTML, no whole-page HTML for new
pages, and whether this site allows approved raw HTML blocks.

From MCP 0.45.232, `select_site` carries the same answer as
`site_instructions`, so an agent has the Site's guidance without a second
call. When it could not be read, the selection still succeeds and the answer
has `site_instructions_error` instead: call `read_site_instructions` then.
Call it also to read the guidance again later in a long conversation.

## Over REST

| Method  | Path                                                                    | Body or query                                                                   |
| ------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `GET`   | `/notebook`                                                             | The summary `read_site_instructions` uses                                       |
| `GET`   | `/notebook/documents/{kind}`                                            | `?section=`                                                                     |
| `PATCH` | `/notebook/documents/{kind}`                                            | `{ section, content }` or `{ markdown }`, and optional `expected_updated_at`    |
| `GET`   | `/records`                                                              | `?namespace=`                                                                   |
| `GET`   | `/records/{namespace}/{type}`                                           | `?filter.<field>=`, `page_id`, `include_superseded`, `order`, `cursor`, `limit` |
| `POST`  | `/records/{namespace}/{type}`                                           | `{ data, page_id?, id?, supersedes? }`                                          |
| `GET`   | `/records/{namespace}/{type}/{recordId}`                                |                                                                                 |
| `PATCH` | `/records/{namespace}/{type}/{recordId}`                                | `{ data?, page_id?, expected_updated_at? }`                                     |
| `GET`   | `/records/{namespace}/{type}/{recordId}/revisions`                      | `?limit=`                                                                       |
| `GET`   | `/records/{namespace}/{type}/{recordId}/revisions/{revisionId}`         |                                                                                 |
| `POST`  | `/records/{namespace}/{type}/{recordId}/revisions/{revisionId}/restore` |                                                                                 |

A notebook document is the record `default` of its kind, so its revisions are
under `/records/notebook/{kind}/default/revisions`.

```bash
curl -X POST https://app.typeroll.com/api/v1/sites/$SITE/records/notebook/question \
  -H "Authorization: Bearer $TYPEROLL_API_KEY" -H "Content-Type: application/json" \
  -d '{"data":{"text":"Which opening hours apply in July?","asked_of":"Owner"}}'
```
