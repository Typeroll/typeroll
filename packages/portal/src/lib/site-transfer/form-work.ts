// Scheduled form work of a moved site: a webhook delivery waiting for its
// next attempt (form_webhook_retry) and a partial submission waiting for its
// abandoned-partial actions (form_partial_abandoned) are scheduled against
// their document's path. When the submissions follow the site, the copy
// schedules the same work against the target's copy of the document, from the
// document itself (when it is due and what is left). The work waits while the
// target is not yet written or still frozen (scheduling/worker.ts); the
// source's entries find nothing once the source is removed, or run again
// after a cancellation.

import { paths, type Form } from '@typeroll/shared';
import { getStore } from '../datastore';
import { putScheduledWork } from '../scheduling';
import { scheduleAbandonedCheck, type PartialSubmissionDoc } from '../forms/abandoned';

export type FormCache = Map<string, Pick<Form, 'actions'> | null>;

/** Schedule the form work of one copied document at its target path. Returns how many entries it wrote. */
export async function rearmFormWork(input: {
  from: { orgId: string; siteId: string }; to: { orgId: string; siteId: string };
  relative: string; doc: Record<string, unknown>; forms: FormCache; now?: number;
}): Promise<number> {
  const [collection, id, ...rest] = input.relative.split('/');
  if (!id || rest.length) return 0;
  if (collection === 'form_webhook_deliveries') {
    if (input.doc.status !== 'pending' || typeof input.doc.payload !== 'string') return 0;
    const due = Date.parse(String(input.doc.next_attempt_at ?? ''));
    await putScheduledWork({
      kind: 'form_webhook_retry', source: `${paths.formWebhookDeliveries(input.to.orgId, input.to.siteId)}/${id}`,
      due_at: Number.isFinite(due) ? due : input.now ?? Date.now(), payload: {}, generation: crypto.randomUUID(),
    });
    return 1;
  }
  if (collection === 'submissions') {
    const submission = input.doc as unknown as PartialSubmissionDoc;
    if (submission.status !== 'partial' || typeof submission.form_id !== 'string') return 0;
    if (!input.forms.has(submission.form_id)) {
      input.forms.set(submission.form_id, await getStore().getDoc<Form>(`${paths.forms(input.from.orgId, input.from.siteId)}/${submission.form_id}`));
    }
    const form = input.forms.get(submission.form_id);
    if (!form?.actions?.some(action => action.trigger === 'partial_abandoned')) return 0;
    await scheduleAbandonedCheck(input.to.orgId, input.to.siteId, id, form, submission);
    return 1;
  }
  return 0;
}
