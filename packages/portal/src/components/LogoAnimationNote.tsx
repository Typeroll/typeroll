import { useEffect, useState } from 'react';
import { privateMediaReferences } from '../lib/media/readiness';
import type { LogoAnimationReport } from '../lib/media/logo-animation';
import { useContentT } from './content-i18n';

/** Under the Site logo's animation field: whether the chosen file plays, or why the ordinary logo is shown. */
export default function LogoAnimationNote({ siteId, value }: { siteId: string; value: string }) {
  const t = useContentT();
  const [report, setReport] = useState<LogoAnimationReport | null>(null);
  const [reference] = value.includes('{{') ? [] : privateMediaReferences(value);
  const mediaId = reference?.siteId === siteId ? reference.mediaId : null;
  useEffect(() => {
    setReport(null);
    if (!mediaId) return;
    const stop = new AbortController();
    fetch(`/api/sites/${encodeURIComponent(siteId)}/media/${encodeURIComponent(mediaId)}/logo-animation`, { signal: stop.signal })
      .then(async response => { if (response.ok) setReport(await response.json() as LogoAnimationReport); })
      .catch(() => { /* The preview shows what the page will show. */ });
    return () => stop.abort();
  }, [siteId, mediaId]);
  if (!mediaId) return null;
  return (
    <div role="status" className="logo-animation-note">
      {report === null ? null : report.usable
        ? <p>{t('content.fields.logo_animation.plays', { frames: report.frames, size: Math.max(1, Math.round(report.size_bytes / 1024)) })}</p>
        : <p className="logo-animation-note--problem">{t('content.fields.logo_animation.fails', { reason: report.reason ?? '' })}</p>}
      {report?.usable && report.notes.map(note => <p key={note} className="logo-animation-note--problem">{note}</p>)}
    </div>
  );
}
