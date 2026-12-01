# Typeroll open-source development

- Use Node.js 22 or later.
- Run focused local tests first. Main CI must pass the complete source gate,
  independent browser tests and pinned external dependency probes for the exact
  source. A byte-identical Git tree that a successful same-repository
  `pull_request` run of `.github/workflows/test.yml` fully qualified, with the
  same release tags, counts as the exact source only when the recorded test
  merge has exactly the pull request's base and head as parents and `test.yml`
  and its decision scripts are byte-identical on main, base and head: main then still probes the
  dependencies and seals docs for its own SHA. A missing, failed, incomplete,
  fork, documentation-only or mismatched proof, or any API error, runs the
  complete gate (`docs/releasing.md`). The documentation-only lane may reuse a qualified
  baseline and omit application checks only for the allowlisted documentation delta,
  including same-repository PRs whose exact tested merge is based on qualified main.
  For an explicitly approved candidate, use the guarded wait-and-merge routine in
  `docs/releasing.md`; changed heads and failed checks must stop it.
  Run `node scripts/oss-release-check.mjs --release-artifacts` locally
  for broad shared changes, release-infrastructure changes or unresolved risk;
  do not repeat the full gate after every small edit. The release workflow
  reuses qualified documentation artifacts instead of rebuilding them.
- Tests run offline and deterministically. Use fixtures or seeded caches for
  fonts, media and provider responses; a unit or integration test that reaches
  the network is a bug, because it makes the release gate flaky.
- Organization build engines run in customer accounts and update only when the
  customer updates them, so the executor and its scripts may be older than this
  Core. Anything a build needs travels with the frozen publication; a build-path
  fix must also work on an older engine revision before it counts as fixed.
- Forms, the Extension protocol, WordPress migration and helper plugin, the
  portal, the public API, MCP, and the static renderer are open-source core
  functionality.
- Forms and Analytics belong to Core. Directory and Attribution are separate
  Typeroll Apps, not Core modules. Their application logic, product guides and
  app-specific agent recipes belong to the private app implementation. Do not
  bundle those guides in the public docs site, MCP package, skills or Core image.
  Core owns the generic installation, permission and documentation-discovery
  contract. A private app guide is available only through authorized access to
  an enabled installation; an off-navigation or noindex public URL is not private.
  Existing Directory/Attribution code in this repository is extraction debt,
  not evidence that these products belong to Core. Keep general Pages, Content
  types, fields, references, templates, listing blocks and Forms primitives here.
- Do not add Typeroll Cloud deployment credentials, operator-only routes,
  managed-service operations, marketing code, billing, or premium Typeroll
  Apps.
- Keep customer sites static. Dynamic Forms and Extension requests go directly
  to the runtime owner documented by the public architecture.
- Qualify Cloudflare Pages against its documented cache-retention behavior.
  Keep exact candidate checks and current public-file byte checks mandatory.
  After that same static candidate is verified, a removed public URL with
  measured cache evidence and an uncached 404 is a durable, non-blocking
  `pages_cache_retention` warning, not a failed build or proof of immediate
  public removal. Preserve the actual 200/404 observations in UI/API/MCP.
  Do not start replacement builds, require provider support or waive the whole
  release gate for this known state. Missing candidate proof, changed current
  content, unknown responses and routing failures remain blockers.
- Do not add recurring background jobs that check or monitor customer websites.
  Verify a publication once, as part of the publication: before it replaces the
  live site where possible (for example, a new media host is attached and serves
  its files before the deployment), otherwise once right after it is done
  (the image check). Report the result on the publication's job. The existing
  follow-up checks after a domain switch (`domain_serving_check`) are the only
  exception; do not extend them or add new ones without the owner's explicit
  approval.
- Keep code, identifiers, comments, routes, API fields, tests, and logs in
  English.
- Never commit credentials, tokens, cookies, personal data, or authenticated
  exports.
- Public `main` is the release source. Keep each artifact's package version and
  runtime version literals in lockstep; Core and standalone MCP are versioned
  independently. Run `npm run release:bump` (it applies what `npm run
  release:plan` asks for) and never create release tags manually. Successful main CI runs the ordered Core, MCP, docs, and
  release-manifest workflow in `.github/workflows/publish-mcp.yml`.
- Merging here publishes Core but does not deploy Typeroll Cloud. Cloud is
  deployed from the private `Typeroll/typeroll-cloud` repository: pin the
  released manifest, push to its `staging` branch, then move the same qualified
  commit to its `main` for production, following its `docs/deployment.md`.

- User-facing copy uses Organization and Site. Never label or address an
  organization as an agency; it may manage only its own websites. Keep
  organization-wide connections distinct from each site's domain and content.

- Make publishing and domain workflows available through the authenticated
  public API and MCP as well as the UI. Support external agents applying DNS
  changes through their own provider access; return structured requirements
  and independently verify results with the same authorization checks.

- Support separate website and media hosts. Freeze future origins in a verified
  publication before traffic cutover. Storage migration must preserve media
  identities, concurrent edits and late uploads, verify copies before switching
  references, and route new uploads to the verified destination immediately.

- Hosting Groups own hosting account connections and site address bases. The
  Organization owns shared R2 media, its media hostname, DNS access and GitHub.
  Default reuses the existing connection without duplicating OAuth grants.
  See `docs/hosting-groups.md` for migration, static media and account boundaries.

- Use **Typeroll CMS** as the public product name in README headings, page titles,
  introductory documentation copy and package descriptions. Keep **Typeroll Cloud**
  and **Typeroll Apps** as separate product names. Preserve established technical
  package identifiers, commands, URLs and API names; display-name changes must not
  break existing integrations.

- All public user documentation, including Cloud-specific workflows, belongs
  in `packages/docs-site/` at `typeroll.com/docs/`. This does not authorize private
  Cloud source or operational secrets here. Document shared behavior once and
  identify Cloud/self-hosting differences in setup, permissions, availability
  and runtime ownership. Keep new topics in navigation and agent text exports;
  follow the documentation checklist in `CONTRIBUTING.md`.

- Core 0.2.0 has one Page model. Content types define schema, routes and a default
  Page template; records live under `pages`, custom data under `Page.fields`.
  Do not reintroduce separate item editors, storage paths or content APIs. Old
  shapes belong only in the offline schema migration. Update UI/API/MCP, public
  docs, agent recipes and native starter fixtures together when this model changes.
