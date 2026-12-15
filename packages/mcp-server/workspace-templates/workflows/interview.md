# Guided website interview

## When to start or resume

Use this routine when the owner asks for guidance or a material decision is missing
from the brief. The answers live in the Site notebook on the server, so any
editor or agent can resume: call read_site_instructions, then read the notebook
documents, decisions and open questions (`list_notebook_entries`, kind
`question`) first. Do not restart an interview or ask questions already
answered. If the brief is complete, summarize it and continue with the relevant
routine. This is an agent conversation, not a portal wizard or a new API workflow.

## How to conduct it

- Use the owner's language. Ask one short question at a time; offer concrete
  choices and allow a free answer or "not sure". Explain technical choices plainly.
- Reuse explicit instructions already given. Distinguish confirmed answers,
  proposals and unknowns. Never treat silence as approval.
- If an answer is unknown, suggest an option with its consequences. Research and
  reversible prototypes may continue; do not perform dependent CMS writes until
  the necessary decision is confirmed.
- Save each confirmed answer where it belongs in the notebook: the brief, voice,
  seo or content_plan document (`update_notebook_document`, one section), a
  rule with who confirmed it, or a decision with its reason. Keep unresolved
  items and the next question as open `question` entries, and answer them
  (`update_notebook_entry`) when settled, so another session can resume. Do not
  store credentials, personal contact lists or raw private transcripts.
- Reopen only affected questions when the owner changes direction. Record the
  change as a decision that supersedes the old one; do not silently replace
  confirmed rules (a changed rule supersedes the old rule).

## Interview stages

1. **Goal and scope** — New website or migration? Purpose, audience, language,
   desired visitor actions, source URL and what is in/out of scope.
   Save to the brief document (Purpose and audience; Languages and scope).
2. **Target and access** — Existing or new Typeroll Site? Discover accessible
   Organizations/Sites through MCP and confirm the exact target and Version before
   writes. Explain any missing storage or access when it becomes relevant; never
   ask for a secret in chat. Save non-secret IDs to typeroll.json only when known.
3. **Text decision (migration)** — Preserve existing wording or renew it?
   Preserve covers headings, body copy, CTA labels, captions and other authored
   text. Record SEO titles/descriptions, alt text, legal text, translation and any
   page-specific exceptions explicitly. Renewal needs an agreed editorial brief;
   it is not permission to invent facts. Save text_intent as a decision with
   scope migration.
4. **Design and image decision (migration)** — Independently preserve or renew
   layout, typography, colors and imagery? Offer all four text/design combinations.
   For renewal, ask which existing assets must remain and which may be replaced
   or generated. Clarify cropping, logos, credits and image rights. Optimization
   alone must not change the motif. Save design_intent as a decision with scope
   migration, asset exceptions in migration/brief.md and approved design rules
   as rules with area design. A fresh design never
   grants permission to rewrite preserved text.
5. **Content and behavior** — Which pages does the business need? Offer the
   usual set as choices: home, about, services or products, pricing, contact,
   privacy policy and other legal pages, comparisons with alternatives, and
   articles. Then page types, shared templates, navigation, forms, downloads,
   integrations and who will edit them. Write the page plan (title, path,
   purpose, search intent, status) in the content_plan document before any design
   work starts. Identify missing capabilities before scaling up. New websites
   skip migration preservation choices and establish their brand/content brief here.
6. **SEO and continuity** — Markets, search intent, useful topics and existing
   valuable URLs. Record evidence separately from hypotheses in the seo document.
   Confirm metadata policy; text preservation cannot be bypassed as "SEO cleanup".
   Every old public URL must remain or redirect meaningfully regardless of the
   two migration choices. Retiring a URL requires a separate agreed exception.
   Ask for the launch basics, each optional: a default share image (choose an
   existing one, upload one or create one with tr-imagegen; never a generated
   title card), the organization's name, logo and official profile URLs, and
   who can verify the site in Google Search Console. Set the chosen values in
   the Site settings (tr-seo), and record each item the owner skips as a
   decision with the reason.
7. **Owner rules and review** — Non-negotiable copy/design constraints, editing
   roles and who approves prototypes, publication, DNS or messages. Save confirmed
   rules as notebook rules with who confirmed them. Keep technical access
   separate from user authorization.
8. **Recap and next action** — Show the scope, both migration decisions (if any),
   image exceptions, acceptance references, open questions and the next concrete
   step. Ask the owner to correct/confirm the brief before dependent writes.
   Reuse existing approval if it already covers that exact step. Brief approval
   alone does not authorize publication, domain cutover or mail.

## Completion

Mark the interview ready for the agreed next step only when its blocking questions
are answered; list deferred decisions explicitly. Continue with workflows/new-site.md
or workflows/migration.md and load only the relevant MCP recipe. Confirm one
prototype per distinct layout before bulk work. Review preserved dimensions
against the source and renewed dimensions against the approved brief separately.
