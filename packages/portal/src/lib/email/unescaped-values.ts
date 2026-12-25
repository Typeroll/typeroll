// Triple braces in an email action's template.
//
// Every variable an email template can use is a value of the submission: what
// a visitor typed, or what an app passed when it ran the form's actions.
// None of them is HTML written by the site. `{{field}}` inserts a value
// HTML-escaped. `{{{field}}}` used to insert it as it was, which put whatever
// a visitor typed into the HTML of the email. It is now escaped too, unless
// the action sets `allow_unescaped_values`. This module names the tokens an
// editor or an API caller should be told about.
//
// Dependency-free so the form editor can use the same rule as delivery.

const TRIPLE_TOKEN = /\{\{\{\s*([\w.-]+)\s*\}\}\}/g;

export interface UnescapedValuesConfig {
  body?: unknown;
  format?: unknown;
  allow_unescaped_values?: unknown;
}

/** The field names a template puts in triple braces, in order, each once. */
export function tripleBraceFields(template: unknown): string[] {
  if (typeof template !== 'string') return [];
  return [...new Set([...template.matchAll(TRIPLE_TOKEN)].map((match) => match[1]!))];
}

/** Whether `{{{field}}}` inserts the value as it was submitted: an HTML email whose action opted in. */
export function insertsUnescapedValues(config: UnescapedValuesConfig): boolean {
  return config.allow_unescaped_values === true && config.format !== 'text';
}

/**
 * What to tell whoever edits an email action about its triple braces, or
 * null. A plain-text email has no HTML to escape, so it gets no warning.
 */
export function unescapedValuesWarning(config: UnescapedValuesConfig): string | null {
  if (config.format === 'text') return null;
  const fields = tripleBraceFields(config.body);
  if (fields.length === 0) return null;
  const tokens = fields.map((name) => `{{{${name}}}}`).join(', ');
  return insertsUnescapedValues(config)
    ? `The body uses ${tokens} and allow_unescaped_values is on: the submitted value is inserted into the HTML of the email as it was sent, markup included. Use {{field}} unless the value is HTML you trust.`
    : `The body uses ${tokens}. A submitted value is inserted HTML-escaped, exactly like {{field}}, unless allow_unescaped_values is on for this email.`;
}

/** The warnings of a form's email actions, each naming its action by position ("Email 2: …"). */
export function formEmailTemplateWarnings(actions: ReadonlyArray<{ type: string; config?: Record<string, unknown> | null }> | undefined): string[] {
  const warnings: string[] = [];
  let position = 0;
  for (const action of actions ?? []) {
    if (action.type !== 'email') continue;
    position++;
    const warning = unescapedValuesWarning(action.config ?? {});
    if (warning) warnings.push(`Email ${position}: ${warning}`);
  }
  return warnings;
}
