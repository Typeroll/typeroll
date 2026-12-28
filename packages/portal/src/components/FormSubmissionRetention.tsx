// Site-wide opt-in retention for completed form submissions (admins only).
// Empty keeps submissions until someone deletes them, the default.

import { useState } from 'react';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';
import { formsTranslator, type Labels } from './forms-i18n';

interface Props {
  siteId: string;
  initialDays: number | null;
  /** The component's words in the person's interface language; English when left out. */
  labels?: Labels;
}

export default function FormSubmissionRetention({ siteId, initialDays, labels }: Props) {
  const t = formsTranslator(labels);
  const [saved, setSaved] = useState<number | null>(initialDays);
  const [value, setValue] = useState(initialDays === null ? '' : String(initialDays));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);
    const days = value.trim() === '' ? null : Number(value);
    if (days !== null && !await confirmInPage({ ...dangerConfirmation(t('forms.retention.confirm_title', { days }), t('forms.retention.confirm_body'), t('forms.retention.confirm_label')), cancelLabel: t('forms.common.cancel') })) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/sites/${siteId}/form-submission-retention`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ days }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? t('forms.common.save_failed_status', { status: res.status }));
      setSaved(days);
      setMessage({
        ok: true,
        text: days === null
          ? t('forms.retention.kept')
          : t('forms.retention.saved', { count: Number(data.deleted ?? 0) }),
      });
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : t('forms.common.save_failed') });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="card stack" aria-labelledby="form-retention-heading">
      <h2 id="form-retention-heading" style={{ fontSize: '1rem' }}>{t('forms.retention.heading')}</h2>
      <label className="field">
        <span>{t('forms.retention.label')}</span>
        <input
          type="number"
          inputMode="numeric"
          min={30}
          max={3650}
          step={1}
          value={value}
          placeholder={t('forms.retention.placeholder')}
          onChange={(e) => setValue(e.target.value)}
        />
      </label>
      <p className="text-sm muted">
        {t('forms.retention.help')} {saved !== null && t('forms.retention.current', { days: saved })}
      </p>
      {message && <p className="text-sm" role="status" style={message.ok ? undefined : { color: 'var(--color-danger)' }}>{message.text}</p>}
      <div className="row">
        <button type="submit" className="btn" disabled={busy}>{t('forms.retention.save')}</button>
      </div>
    </form>
  );
}
