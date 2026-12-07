import { useState } from 'react';
import { useDeployProgress } from './useDeployProgress';
import { customerDeployError, customerDeployWarnings, customerVerificationNotice } from '../lib/publishing/customer-messages';
import { DeployErrorView, VerificationNoticeView } from './DeployErrorView';

/** Resume a pending publication on lists that have no publish controls. */
export default function DeploymentNotice({ siteId }: { siteId: string }) {
  const [error, setError] = useState<string | null>(null);
  const { job } = useDeployProgress(siteId, setError);
  if (!job && !error) return null;
  if (!error && job?.status === 'succeeded') {
    if (!job.warnings?.length) return null;
    const warnings = customerDeployWarnings(job.warnings);
    return <div role="status" className="muted" style={{ overflowWrap: 'anywhere' }}>
      <p>{job.pages_cache_retention?.length ? 'Published with a cache warning.' : 'Published with notes.'}</p>
      {warnings.notes.map((note, index) => <p key={index}>{note}</p>)}
      {warnings.technical.length > 0 && <details><summary>Technical details</summary>{warnings.technical.map((line, index) => <p key={index}>{line}</p>)}</details>}
    </div>;
  }
  if (error) return <DeployErrorView error={customerDeployError(job, error, siteId)} className="muted" />;
  const notice = customerVerificationNotice(job, siteId);
  return notice ? <VerificationNoticeView notice={notice} className="muted" />
    : <p role="status" className="muted">Distributing… The link will appear automatically when ready.</p>;
}
