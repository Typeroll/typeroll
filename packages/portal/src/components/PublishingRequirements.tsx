import type { PublishingSetup } from './usePublishingReadiness';
import { useContentT } from './content-i18n';

export function PublishingRequirements({ setup, error, retry }: {
  setup: PublishingSetup | null; error: string | null; retry: () => void;
}) {
  const t = useContentT();
  if (error) return <div role="alert">{error} <button type="button" className="btn btn--secondary btn--sm" onClick={retry}>{t('content.publish.check_again')}</button></div>;
  if (!setup) return <span role="status">{t('content.publish.setup.checking')}</span>;
  if (setup.ready) return null;
  return <div role="status" style={{ flexBasis: '100%', minWidth: 0 }}>
    <p>{t('content.publish.setup.incomplete')}</p>
    <ul>{setup.required.map(item => <li key={item.code}><a href={item.settings_url} style={{ color: 'inherit', textDecoration: 'underline', textUnderlineOffset: '0.15em' }}>{item.message}</a></li>)}</ul>
  </div>;
}
