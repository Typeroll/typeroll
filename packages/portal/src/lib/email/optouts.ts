import { createHash } from 'node:crypto';
import { paths } from '@typeroll/shared';
import type { MailScope } from './delivery';

/**
 * The opt-out group of bulk mail sent without a delivery group. Bulk mail
 * always checks an opt-out: an opt-out recorded for this group stops every
 * ungrouped bulk message from the same installation.
 */
export const DEFAULT_DELIVERY_GROUP = 'default';
export const queueRecipientDigest = (scope: MailScope, group: string, recipient: string) =>
  createHash('sha256').update(JSON.stringify([scope.installationId, group, recipient.trim().toLowerCase()])).digest('hex');
export const queueOptoutPath = (scope: MailScope, digest: string) => `${paths.site(scope.orgId, scope.siteId)}/mail_queue_optouts/${digest}`;
