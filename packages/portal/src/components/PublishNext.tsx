import type { DeployProgress } from './useDeployProgress';
import { useContentT } from './content-i18n';

/**
 * While a publication runs: publish what was saved after it started. The next
 * one waits its turn; once one waits there is nothing more to ask for.
 */
export default function PublishNext({ job, ready, className, onPublish }: {
  job: DeployProgress | null; ready: boolean; className: string; onPublish: (control: HTMLElement) => void;
}) {
  const t = useContentT();
  if (job?.status !== 'running') return null;
  return (
    <button type="button" className={className} disabled={!ready} onClick={event => onPublish(event.currentTarget)}
      title={t('content.publish.next.title')}>
      {t('content.publish.next.label')}
    </button>
  );
}
