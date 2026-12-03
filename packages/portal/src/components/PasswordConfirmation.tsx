// The password field a form shows when the server asks the person to confirm
// their password (lib/password-confirmation.ts).

interface Props { value: string; onChange: (value: string) => void }

export default function PasswordConfirmation({ value, onChange }: Props) {
  return (
    <label className="field">
      <span>Confirm your password</span>
      <input type="password" autoComplete="current-password" autoFocus required maxLength={128} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}
