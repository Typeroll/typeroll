import { usePublishWords } from './publish-words';
import { useState } from 'react';
import { useDeployProgress } from './useDeployProgress';
import { customerDeployError, customerDeployWarnings, customerVerificationNotice } from '../lib/publishing/customer-messages';
import { DeployErrorView, VerificationNoticeView } from './DeployErrorView';
import { useContentT, withContentLabels } from './content-i18n';

/** Resume a pending publication on lists that have no publish controls. */
function DeploymentNotice({ siteId }: { siteId: string }) {
  const t = useContentT(), core = usePublishWords().core;
  const [error, setError] = useState<string | null>(null);
  const { job } = useDeployProgress(siteId, setError, undefined, true, core('core.publish.deploy_failed'));
  if (!job && !error) return null;
  if (!error && job?.status === 'succeeded') {
    if (!job.warnings?.length) return null;
    const warnings = customerDeployWarnings(job.warnings, core);
    return <div role="status" className="muted" style={{ overflowWrap: 'anywhere' }}>
      <p>{job.pages_cache_retention?.length ? t('content.publish.notice.published_cache_warning') : t('content.publish.notice.published_with_notes')}</p>
      {warnings.notes.map((note, index) => <p key={index}>{note}</p>)}
      {warnings.technical.length > 0 && <details><summary>{t('content.publish.technical_details')}</summary>{warnings.technical.map((line, index) => <p key={index}>{line}</p>)}</details>}
    </div>;
  }
  if (error) return <DeployErrorView error={customerDeployError(job, error, siteId, core)} className="muted" />;
  const notice = customerVerificationNotice(job, siteId, core);
  return notice ? <VerificationNoticeView notice={notice} className="muted" />
    : <p role="status" className="muted">{t('content.publish.distributing_link')}</p>;
}

export default withContentLabels(DeploymentNotice);
