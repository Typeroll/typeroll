import type { DeployProgress } from './useDeployProgress';

/**
 * While a publication runs: publish what was saved after it started. The next
 * one waits its turn; once one waits there is nothing more to ask for.
 */
export default function PublishNext({ job, ready, className, onPublish }: {
  job: DeployProgress | null; ready: boolean; className: string; onPublish: (control: HTMLElement) => void;
}) {
  if (job?.status !== 'running') return null;
  return (
    <button type="button" className={className} disabled={!ready} onClick={event => onPublish(event.currentTarget)}
      title="Publishes what was saved after the running publication started, as soon as it has finished">
      Publish later changes too
    </button>
  );
}
