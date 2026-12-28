// The password field a form shows when the server asks the person to confirm
// their password (lib/password-confirmation.ts).

import { clientTranslator, type Labels } from '../i18n/client';
import english from '../i18n/catalogs/en/core.json' with { type: 'json' };

interface Props {
  value: string;
  onChange: (value: string) => void;
  /** The field's words in the person's language (coreLabels(language, 'password_confirmation')); English without them. */
  labels?: Labels | null;
}

export default function PasswordConfirmation({ value, onChange, labels }: Props) {
  const t = clientTranslator<keyof typeof english>(english, labels);
  return (
    <label className="field">
      <span>{t('core.password_confirmation.label')}</span>
      <input type="password" autoComplete="current-password" autoFocus required maxLength={128} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}
