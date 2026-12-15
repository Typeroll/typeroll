# Migration brief (when applicable)

Local working material for the people who build the migration. What an editor
needs later (the brief, voice, rules, decisions, sources and Page notes) lives
in the Site notebook on the server, not here.

## Independent choices

Record text_intent and design_intent, each preserve or renew (design includes
images), as two notebook decisions with scope migration (`add_notebook_entry`,
kind `decision`). Read them back with `list_notebook_entries` before writes.
These are planning labels, not API parameters. Choose each separately. If guidance
is needed, use workflows/interview.md. A single "renew" must not silently authorize
both. Expand an older single-choice decision with the owner before dependent writes.

## Source URLs, date and agreed scope

## Text policy and exceptions

Preserve wording, headings, CTAs and captions when text_intent is preserve. Record
SEO metadata/alt text, legal copy, translation and page-specific exceptions explicitly.
For renewal, record the approved editorial brief and facts that must remain true.

## Design and image policy and exceptions

Record layout/brand references, required logos/assets, permitted replacements or
generation, cropping, rights and credits. Design renewal alone never permits text
rewriting. Preserve image motifs unless a replacement is agreed; format/size
optimization does not mean changing the image's content.

## Acceptance references

Text: original source for preserve; approved editorial brief for renew.
Design/images: original source for preserve; approved design/prototypes for renew.
Record these separately per layout or page when exceptions apply.

## Standard blocks, custom types and HTML exceptions

## Old URL to preserved path or relevant redirect

Both choices retain URL continuity, source facts and required business behavior.

## Pictures with text

The owner's answer for pictures with text (keep, text or both), for the whole site and per
picture, with who answered and when. Without an answer: keep. Listed with text_pictures.py.

## Content changes

Logged in `qa/migration/content-changes.json` with content_changes.py. Write here who reads
the log, in which language, and the owner's answers to its `check` and `temporary` rows.

## Prototype and verification evidence

Record text, design/images, links and behavior results separately. Keep private
extracts in sources/private/ and screenshots in qa/reports/.
