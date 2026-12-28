// Words for a form field's wire type (FormField.type), for the Forms manager's
// field builder and the submissions inbox. The stored values stay the wire
// types; only what a person reads changes.

export const FIELD_TYPE_LABELS: Record<string, string> = {
  text: 'Text',
  email: 'Email address',
  tel: 'Phone number',
  url: 'Web address',
  number: 'Number',
  date: 'Date',
  time: 'Time',
  textarea: 'Long text',
  select: 'Dropdown',
  radio: 'One choice',
  checkbox: 'Checkboxes',
  boolean: 'Yes / No',
  gdpr_consent: 'Consent checkbox',
  hidden: 'Hidden value',
};

/**
 * The words for a wire type; an unknown type (an app's own) shows as it is.
 * With a translator the words come from the portal's catalog (`forms.field_type.<type>`),
 * in the person's interface language; without one they are English.
 */
export function fieldTypeLabel(type: string, t?: (key: string) => string): string {
  if (t && Object.hasOwn(FIELD_TYPE_LABELS, type)) return t(`forms.field_type.${type}`);
  return FIELD_TYPE_LABELS[type] ?? type;
}
