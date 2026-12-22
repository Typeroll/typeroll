# New website kickoff

Use this prompt only when the brief is already clear. Otherwise start or resume
workflows/interview.md; the owner does not need to fill in every document alone.

```text
Create [website] for [audience and purpose] in Typeroll Organization [ID/name].
Read AGENTS.md, confirm the Site and Version, and use workflows/interview.md for
missing decisions. Record confirmed goals, voice, owner rules, decisions and SEO
strategy in the Site notebook (read_site_instructions, then the notebook tools).
Agree the page plan in the notebook's content_plan document before design work,
and ask for the launch basics (tr-seo). Read tr-new-site and relevant tool
schemas on demand.
Build representative desktop/mobile layouts with editable blocks and shared templates.
Share previews, record accepted decisions and keep unresolved items explicit.
Do not publish, change DNS or send messages without explicit approval.
```

The CMS owns current content and settings. The Site notebook on the server owns
the brief, voice, rules, decisions, sources and Page notes. This workspace keeps
building material and QA evidence. Load recipes when needed, not the whole manual.

## Design token check

Follow workflows/design.md for palette/font roles and named scales. Run
`lint_design_tokens` before launch and after major design changes. Review exact
colour replacements with scripts/typeroll/color_tokens.py; record deliberate
exceptions as notebook decisions. Preserve text independently from design changes.

## The site's own media host

When you save the site's own domain with `set_publishing_domains`, set the media
host in the same call: `media_host: media.<registrable domain>`, so
`www.example.com` gets `media.example.com`. Then there is one switch, and image
addresses never change afterwards.

- It needs `dns_mode: automatic` and the domain's zone in the Organization's
  connected Cloudflare account. Otherwise, or when `media.<domain>` already has a
  DNS record of its own, leave `media_host` null (the Organization's shared
  media host then serves the images) or choose another name. Record which, and
  why, as a notebook decision.
- On a site that is already live, saving changes nothing by itself: normal
  publications keep the current image addresses until
  `prepare_publishing_domain_change` and its approval. Preparing is a production
  publication and needs the owner's OK. Old addresses on the shared host keep
  working.
- It does not make pages faster. A browser opens one extra connection to any
  separate media host, shared or own. Only media on the website host with
  `media_path_prefix: /media` avoids that, and then every image file counts
  towards the 20,000 files one publication can hold (the limit of Cloudflare
  Pages on its Free plan, which Typeroll applies to every site).

## Publish

After every publication, also to a test address, check the published address in
this order:

1. `read_site_readiness`: its `delivery` says whether compression, the HTML's
   size and the embeds passed when the publication measured them. `failed` means
   the site is not ready to deliver.
2. `node scripts/typeroll/check_delivery.cjs https://PUBLISHED-ADDRESS`
   (scripts/README.md): the same and what only a browser can measure, the loading
   time (LCP) on a slow phone connection, the picture files of the logo and hero,
   and the pages in WebKit. The site is ready to deliver only when this passes.

A failure never stops a publication to a test address. Fix it, publish again and
repeat the check before you call the site done.

## Launch

Before the first production publication and again after it, follow the Launch
section of qa/checklist.md: run `read_site_readiness`, fix or record each open
item, and save the result in qa/. The report warns and never blocks; publishing
still needs the owner's approval.
