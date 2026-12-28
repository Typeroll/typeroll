// English for the token words, shared across areas so a model or page script does not bundle a whole
// catalog. The catalogs hold the same keys in every language; a test keeps this table equal to the English catalog.
export const TOKEN_ENGLISH = {
  "org.shared.token.level.zone": "Zone",
  "org.shared.token.level.account": "Account",
  "org.shared.token.purpose.pages": "Create each Site’s Pages project, publish to it and attach its addresses",
  "org.shared.token.purpose.account_read": "Check that the token reaches the account",
  "org.shared.token.purpose.r2": "Media buckets and the media address attached to them",
  "org.shared.token.purpose.scripts": "The media upload service and the setup of a build engine",
  "org.shared.token.purpose.zone": "List your domains and find the domain an address belongs to",
  "org.shared.token.purpose.dns": "Create and switch the DNS records of site addresses, the media address and redirect hosts",
  "org.shared.token.purpose.cache": "Remove replaced and deleted pages from Cloudflare’s cache after a publication",
  "org.shared.token.purpose.redirect": "Redirect www and previous addresses to the website address",
  "org.shared.token.purpose.config_rules": "Send HTML compressed on a Site’s own domain",
  "org.shared.token.purpose.transform_rules": "A media address of its own for one Site",
  "org.shared.token.purpose.workers_ci": "Shared builds on Cloudflare (Workers Builds); not needed with GitHub Actions",
  "org.shared.token.purpose.bulk_redirects": "Redirects beyond what a Pages project holds, together with Account Filter Lists",
  "org.shared.token.purpose.filter_lists": "The list those redirects are kept in",
  "org.shared.token.purpose.account_edit": "Create a Site’s Web Analytics site when Analytics is enabled for it",
  "org.shared.token.purpose.analytics": "Read Web Analytics reports for Insights",
} as const;
