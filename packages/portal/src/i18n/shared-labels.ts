// The key prefixes of the words the shared models read (i18n/shared/*.ts), for the `labels` a page hands a
// component that uses one: labelsFor(language, '<the component's own>', ...SHARED_LABELS.packages).
export const SHARED_LABELS = {
  /** package-import-model.ts: the plan, the signature, the scripts and the report of a package. */
  packages: [
    'core.shared.packages.', 'core.template.signature.', 'core.template.publisher.', 'core.template.scripts.', 'core.template.file.',
    'core.template.count.', 'core.template.pages.', 'core.template.blocker.file', 'core.template.error.too_large',
  ],
  /** site-records-model.ts: the record lists and forms; the Notebook area adds its kinds. */
  records: ['content.shared.records.'],
  notebook: ['content.shared.records.', 'site.shared.notebook.'],
  roles: ['core.roles.'],
} as const satisfies Record<string, readonly string[]>;
