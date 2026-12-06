import { useState } from 'react';
import { useDeployProgress } from './useDeployProgress';
import { customerDeployError, customerVerificationNotice } from '../lib/publishing/customer-messages';
import { DeployErrorView, VerificationNoticeView } from './DeployErrorView';

/** Resume a pending publication on lists that have no publish controls. */
export default function DeploymentNotice({ siteId }: { siteId: string }) {
  const [error, setError] = useState<string | null>(null);
  const { job } = useDeployProgress(siteId, setError);
  if (!job && !error) return null;
  if (!error && job?.status === 'succeeded') {
    if (!job.warnings?.length) return null;
    return <div role="status" className="muted" style={{ overflowWrap: 'anywhere' }}>
      <p>{job.pages_cache_retention?.length ? 'Published with a cache warning.' : 'Published with warnings.'}</p>
      {job.warnings.map((warning, index) => <p key={index}>{warning}</p>)}
    </div>;
  }
  if (error) return <DeployErrorView error={customerDeployError(job, error, siteId)} className="muted" />;
  const notice = customerVerificationNotice(job, siteId);
  return notice ? <VerificationNoticeView notice={notice} className="muted" />
    : <p role="status" className="muted">Distributing… The link will appear automatically when ready.</p>;
}
