# Typeroll Helper (WordPress plugin)

Companion plugin to the [Typeroll](https://typeroll.com) migrator. Exposes the customer's WordPress content via a single authenticated REST namespace — including custom post types, ACF fields, and featured media — so the migrator works regardless of how the source site's REST API is configured.

**Read-only.** The plugin never writes to your content.

## Why this exists

The standard WP REST API at `/wp-json/wp/v2/` only exposes:

- Post types where `show_in_rest: true` (often not the case for plugins' custom types)
- Native post meta where `register_post_meta(..., 'show_in_rest' => true)` was set (rare)
- ACF fields only if the customer enabled the per-group REST checkbox (ACF 5.11+) or installed "ACF to REST API"

Most production WP sites don't have all of that set up. This plugin sidesteps the issue by walking the database directly and serving the data through its own REST namespace.

## Endpoints

All authenticated via the `X-Typeroll-Key` header. The key is not accepted as a
query parameter. Content routes expose only published items of public post types
(`is_post_type_viewable`); non-public plugin storage such as WooCommerce orders,
coupons or form submissions is never exported. Password-protected items are
returned with `protected: true` and empty content, excerpt, meta, ACF and
builder data. ACF user, post and term objects are reduced to IDs, names and
public links.

| Endpoint | Purpose |
|---|---|
| `GET /wp-json/typeroll/v1/info` | Site name, WP version, ACF presence — useful for the migrator's connection check. No personal data. |
| `GET /wp-json/typeroll/v1/post-types` | Every registered post type with item counts. |
| `GET /wp-json/typeroll/v1/taxonomies` | Public taxonomy definitions, including non-REST taxonomies. |
| `GET /wp-json/typeroll/v1/terms/{taxonomy}?page=&per_page=` | Shared terms with names, archive URLs, descriptions, parents and custom fields. Paginated with `X-WP-TotalPages`. |
| `GET /wp-json/typeroll/v1/items/{type}?page=&per_page=` | Items of a post type. Includes rendered content, featured image, ACF values, post meta, taxonomies, builder data. Returns `X-WP-Total` and `X-WP-TotalPages` headers. |
| `GET /wp-json/typeroll/v1/items/{type}/{id}` | One item with the same shape. |
| `GET /wp-json/typeroll/v1/acf/groups/{post_id}` | ACF field-group schema applicable to a post — for inferring the matching Typeroll Content type schema. |
| `GET /wp-json/typeroll/v1/menus` | Navigation menus with their theme locations and items (title, URL, parent, linked object). |

| `GET /wp-json/typeroll/v1/urls` | Public post, term and other source URLs for migration discovery. |
| `GET /wp-json/typeroll/v1/redirects` | Redirect rules detected from supported redirect plugins. Pattern rules carry `regex: true`; Redirection rules also carry `action_type` and `match_type`. |
| `GET /wp-json/typeroll/v1/seo` | Site-level SEO settings detected from supported SEO plugins. |
| `GET /wp-json/typeroll/v1/postmeta/{id}/{key}` | Read one post-meta key of a published, unprotected item when a builder stores data outside normalized item fields. Underscore-prefixed keys are refused except `_thumbnail_id`, `_wp_page_template` and Elementor/Breakdance data. |

These routes use the same authenticated, read-only access as the item routes.

Deleting the plugin in WordPress removes the stored API key (`uninstall.php`).

## Import storage prerequisite

Before starting an import, connect and verify the Organization's own R2 in
**Publishing → Media storage**. The WordPress plugin does not need Cloudflare or
R2 credentials. With Core 0.1.97, Typeroll provisions the customer-side transfer
Worker that fetches original image URLs into R2 and verifies them. The same
prerequisite and transfer path apply to Cloud and self-hosted imports, regardless
of the selected site build provider. See the
[WordPress migration guide](https://typeroll.com/docs/guides/wordpress-migration/).

## Installation

1. Build the plugin zip (see below) or download a release.
2. In WordPress admin: **Plugins → Add New → Upload Plugin → choose zip → Install Now → Activate**.
3. Go to **Settings → Typeroll** and copy the API key.
4. In Typeroll, when starting a migration, paste the WP URL and the API key.

### Building the zip locally

The plugin is just PHP — no build step. To package it as a WP-installable zip:

```bash
cd wp-helper-plugin
zip -r ../typeroll-helper-0.4.2.zip . -x "*.git*" -x "*.DS_Store"
```

## Repo layout

```
wp-helper-plugin/
├── typeroll-helper.php   Main plugin file (header + bootstrap)
├── includes/
│   ├── class-auth.php       API key generation / verification
│   ├── class-content.php    Post-type enumeration + per-item description
│   ├── class-acf.php        ACF detection + value normalization
│   ├── class-media.php      Attachment → portable description
│   ├── class-rest-api.php   Route registration
│   └── class-settings.php   Admin page (Settings → Typeroll)
├── tests/                   Plain-PHP adapter tests (`php tests/<file>.php`)
├── uninstall.php            Removes the API key when the plugin is deleted
├── readme.txt               WordPress.org-style readme
├── README.md                This file
└── LICENSE                  GPL v2 (WP plugins must be GPL-compatible)
```

## Development

This plugin sits in the Typeroll monorepo (a sibling of `packages/`, NOT inside it — `packages/` is reserved for npm workspaces). The PHP/TS language mix is fine because npm doesn't try to install non-`packages/` directories.

The plugin and the Typeroll migration workflow are open-source core
functionality. Typeroll Cloud can operate and support the same migration as a
managed service, but no separate Cloud-only plugin is required.

## Compatibility

- WordPress 6.0+
- PHP 7.4+
- ACF (Free or Pro): optional, detected at runtime
- Elementor / Breakdance: builder data is exposed as raw JSON; the TS-side converter is future work

## Security

- API key is a 48-character random string generated via `wp_generate_password()`.
- Comparison uses `hash_equals()` (constant-time).
- The settings page rotation form is protected by a WordPress nonce.
- All endpoints require a valid key — there's no anonymous access.
- The plugin makes no outbound network calls. Data only leaves your site when the migrator pulls it.
- The migrator sends the key only over HTTPS. An `http://` site URL is upgraded to `https://` for helper calls; a site without working HTTPS, or one that redirects to plain HTTP, cannot be imported with the key.

## License

GPL-2.0-or-later. Same license as WordPress itself, as required by the WP.org plugin directory.

Helper 0.3.2 exports shared terms separately. Item taxonomy memberships remain IDs;
`primary_terms` records supported SEO-plugin primary choices. Consumers must not
flatten term names or icons into editable article fields.
