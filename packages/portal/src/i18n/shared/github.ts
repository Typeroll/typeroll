// English for the github words, shared across areas so a model or page script does not bundle a whole
// catalog. The catalogs hold the same keys in every language; a test keeps this table equal to the English catalog.
export const GITHUB_ENGLISH = {
  "org.shared.github.placeholder.label": "Create a placeholder repository",
  "org.shared.github.placeholder.summary": "Create an empty private repository named {name}. Typeroll adds its own repositories automatically.",
  "org.shared.github.placeholder.instruction": "On GitHub, choose Only select repositories and select only {name}.",
  "org.shared.github.placeholder.create_owner": "GitHub fills in the name {name}, Private and {owner} as owner. If it shows another owner, choose {owner}, then select Create repository.",
  "org.shared.github.placeholder.create": "GitHub fills in the name {name} and Private. Choose the account that will store your sites as owner, then select Create repository.",
  "org.shared.github.existing.label": "Choose existing repositories",
  "org.shared.github.existing.summary": "Select the repositories Typeroll may use. Its own new repositories are still added automatically.",
  "org.shared.github.existing.instruction": "On GitHub, choose Only select repositories and select the repositories Typeroll may use, including any your sites already publish from.",
  "org.shared.github.all.label": "All repositories",
  "org.shared.github.all.summary": "Simplest. Typeroll can reach every repository in the account.",
  "org.shared.github.all.instruction": "On GitHub, choose All repositories.",
} as const;
