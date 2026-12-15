# Site notebook

Status: proposal (2026-12-15), for review before anything is built.

## Why

An editor should be able to connect Typeroll to an ordinary AI chat, choose a
Site and start working: knowing who the Site is for, how it should sound, which
rules the owner has confirmed, what has been decided and where the facts come
from. Today most of that lives in the local workspace that `typeroll init`
writes (`brief/`, `decisions.md`, `sources/`, `pages/<id>.md`). The hosted
server cannot read it, so an editor needs a repository, a checkout and an agent
that can read files.

The server already holds part of it:

| Already on the server | Where | Limits |
|---|---|---|
| Agent instructions (audience, tone, conventions) | `SiteSettings.agent_instructions` | One free text of 12,000 characters, admin only, no history |
| Editorial constraints | `SiteSettings.seo_review` (forbidden markers, claims, notes) | Checked on build, warnings only |
| Handover checklist | `SiteSettings.handover` | Checklist, not notes |
| Site-wide facts | Site fields | Typed values, not prose |
| Owner answers | Owner review | Answers on Page fields |

Nothing on the server holds a brief, confirmed rules with their approver,
decisions, a work log, sources or notes per Page.

## Principle

Everything an editor needs lives on the server. Work that belongs to the people
who build Sites may stay in local files:

| Server (the notebook and existing settings) | Local files (optional) |
|---|---|
| Brief: purpose, audience, scope, journeys, content authority | Migration material, scripts and inventories |
| Voice and tone, writing rules, editorial constraints | Basic site structure drafts |
| Confirmed rules with approver and date | Design work and design exploration |
| Decisions, work log, open questions | An agency's own routines |
| Sources and notes per Page | Industry templates and starter material |
| Handover | Originals before they are uploaded |

A local file is never the source of truth for something an editor needs. When a
local workflow produces such a thing (a confirmed rule, a decision, a source),
it writes it to the notebook.

## Decision proposals

### 1. One notebook per Site, not per version

The notebook belongs to the Site, at
`organizations/{org}/sites/{site}/notebook/{id}`. Branches do not fork it:
editors on `main` and builders on a branch read the same brief and the same
rules. An entry may name the version or Page it concerns.

`agent_instructions` and `seo_review` stay where they are, as versioned
settings, because the build reads `seo_review` and existing clients read both.

### 2. Two shapes: documents and entries

**Documents** are Markdown with fixed headings, one per kind:

| Kind | Headings (from today's workspace templates) |
|---|---|
| `brief` | Purpose and audience; Languages and scope; Primary user journeys; Content authority and sources; Editorial constraints |
| `voice` | Voice and tone; Words to use and avoid; Examples |
| `seo` | Business goals and markets; Search intent and topics; Page roles and URL plan; Indexing policy; Measurement |
| `content_plan` | Page plan; Page types; Taxonomy and navigation |

**Entries** are small records in lists:

| Kind | Fields |
|---|---|
| `rule` | `text`, `area` (`writing`, `design`, `operations`), `approved_by`, `approved_at`, `superseded_by` |
| `decision` | `date`, `decision`, `reason`, `scope`, `alternatives` |
| `log` | `at`, `actor` (set by the server), `summary`, `links` |
| `question` | `text`, `asked_of`, `status` (`open`, `answered`, `dropped`), `answer` |
| `source` | `title`, `url` or `media_id`, `authority` (`primary`, `secondary`), `used_for`, `notes` |
| `page_note` | `page_id`, `purpose`, `sources`, `open_questions`, dated `log` lines |

Rules and decisions are never deleted. They are superseded, so the history of
why a Site looks the way it does survives. Log entries are append-only.

Limits: 40,000 characters per document, 4,000 per entry, 2,000 entries per
kind. Reading is always paged and per kind, never the whole notebook at once.

### 3. History

Every write keeps a revision (time, actor, previous value), as Pages and
Partials do. A document can be restored. This is the history that
`agent_instructions` lacks today.

### 4. Permissions

| Action | Who |
|---|---|
| Read everything | Everyone with access to the Site, including editors |
| Add log entries, sources, questions and Page notes | Editors and up |
| Change documents and record decisions | Builders and up |
| Add or supersede rules | Builders and up, with `approved_by` naming the person who confirmed it |
| Apps and Extensions | Read with a new `site:notebook:read` scope; write only with `site:notebook:write` |

Viewers, such as an owner reviewing the Site, can read the brief, voice and
rules, but not the log, questions and Page notes. (Open question 3.)

### 5. Never published

The notebook is never part of build input, publication or public output, like
private provenance today. It is included in the Site's content export, so an
organization can always take its notebook with it. It is not part of a
`.typeroll` package unless the exporter asks for it.

### 6. Moves with the Site

The notebook collection is added to the transfer registry and moves with the
Site, with its revisions. When a Site is copied or created from another Site,
`brief`, `voice`, `seo`, `content_plan` and active rules can be copied
(on by default). Decisions, log, questions, sources and Page notes are not
copied.

## MCP tools

| Tool | Tier | Purpose |
|---|---|---|
| `read_site_instructions` (extended) | read | The one call an editor's chat makes after `select_site`: `agent_instructions`, editorial constraints, active rules, the `voice` document and an index of the notebook with sizes and last changes |
| `read_notebook_document` | read | One document, or one section of it |
| `list_notebook_entries` | read | Entries of one kind, filtered (for example open questions, or notes for one Page) and paged |
| `update_notebook_document` | write | Replace a section of a document |
| `add_notebook_entry` | write | Add a rule, decision, log entry, question, source or Page note |
| `update_notebook_entry` | write | Answer a question, supersede a rule, edit a note |
| `list_notebook_revisions` / `restore_notebook_revision` | read / admin | History |

The server instructions tell agents to call `read_site_instructions` after
`select_site` and to record confirmed rules, decisions and sources in the
notebook. The `tr-edit-site`, `tr-design-review` and `tr-seo` skills read the
notebook instead of `brief/` files. The built-in AI assistant reads the same
instructions.

The REST API gets the same operations under `/api/v1/sites/{id}/notebook`.

## Portal

- A Notebook area for the Site with the documents, rules, decisions, questions
  and log.
- In the editor, a Page's notes and open questions sit beside the Page.
- Handover shows open questions next to the checklist.

## Local workspace

`typeroll init` stops writing `brief/`, `decisions.md`, `sources/README.md` and
`pages/` notes. It keeps the builder's files: migration, structure, design and
QA workflows.

- `typeroll notebook import` uploads an existing workspace's `brief/`,
  `decisions.md`, `sources/` and `pages/` notes once, maps them to the kinds
  above and reports anything it could not place. It writes nothing it cannot
  map. Placing the leftovers is a person's or agent's decision.
- `typeroll notebook pull` writes a read-only snapshot for agents that work
  offline. There is no two-way sync: changes are made on the server.

## Order

1. Store, permissions, history, transfer, export (Core).
2. MCP and REST tools, `read_site_instructions` extended, skills and server
   instructions updated.
3. Portal Notebook area and Page notes in the editor.
4. `typeroll init` slimmed and `notebook import` / `pull`.

The notebook is never rendered, so no render version changes and published
Sites are unaffected.

## Open questions

1. May editors change the brief and voice documents, or only add entries and
   propose changes?
2. Should an organization be able to keep editorial defaults on the server
   (writing rules shared by all its Sites), or are local routines that seed each
   new Site's notebook enough for now?
3. Should viewers (for example the owner) see the whole notebook or only the
   brief, voice and rules?
4. Should the work log record agent writes automatically (every Page save), or
   only what someone chooses to write?
