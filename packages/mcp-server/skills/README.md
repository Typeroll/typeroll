# Typeroll CMS skills for AI agents

Boilerplate skills that pair with [`@typeroll/mcp-server`](../README.md).
Each one is a self-contained markdown file the agent reads when its
description matches the user's request. Recipes call MCP tools; the agent
adapts them to the specific job.

**The buffer model:** every content write is an unsaved per-doc draft until
explicitly saved (`commit_working_copy` or `save: true` on the write call).
When an editor asks for a change, save it and pass on `visibility.message`
from the answer: what visitors see now, or what waits for a publication. An unsaved write answers with the warning `working_copy_unsaved`.
Deploys ship saved content only — recipes that end in `trigger_deploy` must
save first.

## Installation

Prefer `list_skills` and `read_skill` over loading all recipes into context.
For optional local reference copies in an agent-neutral workspace:

```sh
npx @typeroll/mcp-server@0.45.23 init ./my-site --recipes
npx @typeroll/mcp-server@0.45.23 init ./my-site --recipes --update
```

The files live in `typeroll-skills/`. Updates preserve user edits. Copying Markdown
is not a guarantee of automatic skill loading in any client; follow its current
instructions. Read the relevant recipe when the task calls for it.

## The skills

### Build and design

| File | When it triggers | What it does |
|---|---|---|
| `tr-edit-site.md`      | "change this page", "add a link to the menu", "put our phone number on every page" | Confirm the site, find the page, everyday requests (links, images, menus, site-wide changes as global blocks, settings, analytics), preview and save. |
| `tr-starter-design.md` | blank site, or one that still follows the starter design | The default CSS variables, spacing, radii, container and header/footer conventions to match. |
| `tr-new-site.md`       | "create a new site", "bootstrap a site for…"        | Settings → header/footer partials → homepage → inner pages → deploy. Full setup recipe. |
| `tr-demo-site.md`      | "demo site", "demosida", "pitch site", "mockup for a prospect" | Research → current site → message → design level (preserve/refresh/reimagine) → one homepage on a demo site → test address → sales summary. MCP only. |
| `tr-brand.md`          | "create a brand", "choose colors", "design the look"| Palette recipes by mood, typography pairings, CSS variable setup, preview. |
| `tr-redesign-branch.md`| "redesign", "modernize", anything site-wide-design   | Branch-isolated work with preview links, merge when approved. |
| `tr-upgrade-rendering.md` | "upgrade rendering", render version behind latest | Screenshot-compares every page at the current and target render version, reports differences, upgrades with approval. |
| `tr-content-write.md`  | "write a page about…", "draft copy for…"            | Discovery first (settings + sample pages), then drafts in the site's voice, previews, iterates. |
| `tr-images.md`         | "make an image / hero / illustration", media uploads | Generates locally → signed upload URL → metadata patch → embed. |

### Features

| File | When it triggers | What it does |
|---|---|---|
| `tr-blog.md` | "add a blog", "set up news" | Articles are Pages of a content type, sharing a native template and Page listing. |
| `tr-forms.md`             | "contact form", "add a form", "booking form"           | Form definition → embed HTML with signed token → inline JS feedback → deploy. |
| `tr-custom-blocks.md` | "make a block for…", "icon list", a section shape the core blocks lack | Starter or composition from core blocks with fields and bindings → validate → preview → create → place. |
| `tr-page-template.md` | Reusable Page templates: audio players, chapter lists, guest cards, image galleries — anything needing loops/nested data | Compose native blocks around `template_content_slot`; bind Page metadata, structured fields and references. |
| `tr-seo.md`               | "SEO", "meta descriptions", "structured data", "FAQ schema" | Audit → fix titles/descriptions → URL conventions → OG images → JSON-LD (`add_faq_schema`, `add_recipe_schema`, `add_event_schema`) → robots.txt → deploy. |

### Import content

| File | When it triggers | What it does |
|---|---|---|
| `tr-migration-evidence.md` | Before any bulk migration | Source baseline, supported-field round-trip, prototypes and separate technical/visual evidence. |
| `tr-migrate-wp.md`     | "migrate from WordPress", a wp-json URL is mentioned     | Walks the WP REST, preserves source design through verified native prototypes, transfers media, sets redirects, leaves everything as drafts for review. |
| `tr-migrate-multisite.md` | "multisite", "our .se/.de/.co.uk sites", migrating several sites at once | One site per domain; per-site URL inventory, source-validated native recipes replicated, path preservation, hreflang clusters, and a parity check against the deployed site before DNS moves. |
| `tr-migrate-astro.md`  | "migrate an Astro site", "import from src/content"       | Lifts Astro Content Collections (`src/content/*`) into Typeroll content types — zod schema → field list, frontmatter → field values, Markdown body → Page blocks. Translates standalone `src/pages/*` into Typeroll pages, maps `src/layouts` chunks into partials. |
| `tr-import-url.md`     | "import from Squarespace/Wix/Webflow", any non-WP URL    | Fetch → clean → adapt to target design → media transfer → draft pages → redirects → deploy. |

## Prerequisites for every skill

1. A working hosted or local Typeroll MCP connection for API operations. Local
   stdio uses an injected API key; hosted clients may use OAuth or bearer headers.
2. The relevant guide sections and the selected Site/Version's capabilities.
   Use `read_guide sections_only=true` before requesting individual sections.

Recipe discovery and reads are local reference operations; they do not require a
Site. API operations enforce authentication, scope and setup independently.

## Authoring more

Skills are markdown files that the agent loads on demand. Each one
should include:

- A `description:` frontmatter explaining when to load it (agents use
  this to pick the right skill).
- A clear set of preconditions (what MCP tools must work, what state the
  agent needs to know).
- A numbered recipe with concrete tool calls.
- A "Pitfalls" section that captures lessons learned across customer
  jobs.

Keep them under ~150 lines so the agent reads them quickly. If a skill
balloons, split it.
