import { useState } from 'react';
import { useDeployProgress } from './useDeployProgress';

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
  return <p role={error ? 'alert' : 'status'} className="muted">{error ?? job?.verification_message ?? 'Distributing… The link will appear automatically when ready.'}</p>;
}
