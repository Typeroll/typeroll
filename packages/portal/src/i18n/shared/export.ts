// English for the export words, shared across areas so a model or page script does not bundle a whole
// catalog. The catalogs hold the same keys in every language; a test keeps this table equal to the English catalog.
export const EXPORT_ENGLISH = {
  "site.shared.export.name_required": "Give the package a name.",
  "site.shared.export.name_long": "The name can be at most 120 characters.",
  "site.shared.export.id_invalid": "Use lowercase letters, digits, - and _ (starting with a letter or digit).",
  "site.shared.export.version_required": "Give it a version, such as 1.0.0.",
  "site.shared.export.version_long": "The version can be at most 32 characters.",
  "site.shared.export.url_invalid": "Enter a web address starting with https://.",
  "site.shared.export.language_invalid": "“{code}” is not a language code such as en or sv.",
  "site.shared.export.admin_only": "Only a site admin can export the whole site.",
  "site.shared.export.entries_required": "Choose at least one entry to export.",
  "site.shared.export.fonts_confirm": "Confirm that the licence allows passing these font files on, or leave them out.",
} as const;
