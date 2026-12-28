import { Globe } from 'lucide-react';
import { useContentT } from './content-i18n';

/**
 * Which time zone "today" follows, with a link to change it. Shown where days
 * matter: dated snippets and opening hours. `zone` is `siteTimeZone(settings)`.
 */
export default function TimeZoneNote({ siteId, zone, className = '' }: { siteId: string; zone: string; className?: string }) {
  const t = useContentT();
  return (
    <p className={`tz-note ${className}`.trim()} style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', margin: 0, fontSize: '.82rem' }}>
      <Globe size={14} aria-hidden="true" />
      <span>{t('content.fields.time_zone.days', { zone })}</span>
      {/* The time zone sits next to the site language, in the General section of the settings. */}
      <a href={`/app/sites/${encodeURIComponent(siteId)}/settings?section=general`}>{t('content.fields.time_zone.change')}</a>
    </p>
  );
}
