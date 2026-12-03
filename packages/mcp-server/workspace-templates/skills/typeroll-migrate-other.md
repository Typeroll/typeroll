---
name: typeroll-migrate-other
description: Move a website that is not WordPress to Typeroll, such as Squarespace, Wix, Astro, a static site or an export file. Use together with typeroll-migrate.
---

# Other sources

Follow `typeroll-migrate`. `inventory.py` crawls any public site, but it cannot
know which pages belong together. Write the records yourself, one file per type:

`sources/private/migration/records/article.json`

```json
[{"id": 1, "slug": "hello", "link": "https://old-site.example/blog/hello/", "date": "2024-05-01T09:00:00",
  "title": {"rendered": "Hello"}, "content": {"rendered": "<p>Text</p>"},
  "acf": {"author_name": "Kim", "cover": "https://old-site.example/cover.jpg"}}]
```

Use the exact old address in `link`, the original file addresses for images, and
put every own field in `acf`. Then run `inventory.py` again and continue as usual.

- Export files are better than scraping. Ask the owner for one.
- Squarespace, Wix and scraped pages: `tr-import-url` (`read_skill`) says how to
  read them. Take the content, not the wrappers.
- Astro: `tr-migrate-astro` (`read_skill`). Turn Markdown into HTML with the
  project's own parser. MDX components need an agreed equivalent; never drop them.
- Keep the records in the ignored `sources/private/`. They may hold personal data.
