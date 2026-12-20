// REBUILD_DEPLOY workflow.
//
// Publishes the site's saved content through the same deploy queue as
// trigger_deploy: the publication is frozen and built by the organization's
// build engine and deployed to its hosting. The step returns once the deploy
// job is accepted; the job (get_deploy_status) reports the publication itself.
// Starting a production run of a cut-over site already required
// confirm_live_domains (workflows/service.ts).

import { MAIN_VERSION_ID } from '@typeroll/shared';
import type { WorkflowDef } from './types';

export const rebuildDeployWorkflow: WorkflowDef = {
  type: 'rebuild_deploy',
  label: 'Rebuild & deploy',
  description: 'Build the static site from current content and push it to your host.',
  steps: [
    {
      name: 'build_and_deploy',
      label: 'Build and deploy',
      async run(ctx) {
        const environment = ctx.config.environment === 'production' ? 'production' : 'staging';
        const versionId = typeof ctx.config.version === 'string' && ctx.config.version ? ctx.config.version : MAIN_VERSION_ID;
        const { publicationTargets } = await import('../publishing/publication-targets');
        const { requestPublication } = await import('../deploy/request-publication');
        const targets = await publicationTargets(ctx.orgId, ctx.siteId, versionId, environment);
        const { job_id: jobId, joined } = await requestPublication({
          orgId: ctx.orgId, siteId: ctx.siteId, versionId, environment, triggeredBy: `workflow:${ctx.workflowId}`, targets, fields: { dry_run: false },
        });
        ctx.log(`Publication ${jobId} ${joined ? 'was already waiting and covers this run' : 'accepted'} for ${environment}; follow it with get_deploy_status.`);
        return {
          results: {
            job_id: jobId,
            environment,
            production: targets.production,
            targets: targets.targets,
          },
        };
      },
    },
  ],
};
