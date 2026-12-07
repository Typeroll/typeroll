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

/** The words for a wire type; an unknown type (an app's own) shows as it is. */
export function fieldTypeLabel(type: string): string {
  return FIELD_TYPE_LABELS[type] ?? type;
}
