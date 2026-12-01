import { paths, sanitizeAttribution, type Form } from "@typeroll/shared";
import { getStore } from "../datastore";
import { runFormActions, RequiredFormActionError } from "./actions";

export interface RequiredCompletion {
  state: "pending" | "running" | "failed" | "notifying" | "done";
  /** When the current `running` claim was taken (ISO). */
  started_at?: string;
  form: Pick<Form, "id" | "actions" | "steps">;
  results?: Array<{ type: string; result: Record<string, unknown> }>;
}
/**
 * A `running` claim older than this is taken over by the next retry: the
 * process that held it has ended (a provider call times out after 15 s).
 * Apps treat submission_id + operation as an idempotency key, so the retry
 * cannot apply a second effect. `notifying` is never reclaimed.
 */
export const REQUIRED_COMPLETION_LEASE_MS = 5 * 60 * 1000;
export const hasRequiredActions = (form: Pick<Form, "actions">) =>
  (form.actions ?? []).some((a) => a.type.startsWith("extension:"));
/** Store this snapshot atomically with final submission data. Retries cannot change its effect. */
export function pendingCompletion(form: Form): {
  required_completion?: RequiredCompletion;
} {
  return hasRequiredActions(form)
    ? {
        required_completion: {
          state: "pending",
          form: {
            id: form.id,
            actions: form.actions ?? [],
            steps: form.steps ?? [],
          },
        },
      }
    : {};
}
export async function completeRequiredActions(
  orgId: string,
  siteId: string,
  formId: string,
  submissionId: string,
) {
  const store = getStore(),
    path = `${paths.submissions(orgId, siteId)}/${submissionId}`;
  type Saved = {
    form_id: string;
    status: string;
    data: Record<string, unknown>;
    updated_at: string;
    attribution?: unknown;
    required_completion: RequiredCompletion;
  };
  const saved = await store.getDoc<Saved>(path);
  if (
    !saved ||
    saved.form_id !== formId ||
    saved.status !== "complete" ||
    !saved.required_completion
  )
    throw new RequiredFormActionError("This submission cannot be resumed");
  const { started_at: _previous, ...job } = saved.required_completion;
  void _previous;
  if (job.state === "done" || job.state === "notifying")
    return job.results ?? [];
  const now = Date.now();
  const claimable = (current: RequiredCompletion | undefined) =>
    !!current &&
    (["pending", "failed"].includes(current.state) ||
      (current.state === "running" &&
        !(Date.parse(current.started_at ?? "") > now - REQUIRED_COMPLETION_LEASE_MS)));
  const claimed = await store.compareAndUpdateDoc<Saved>(
    path,
    (s) => claimable(s.required_completion) &&
      s.required_completion.started_at === saved.required_completion.started_at,
    { required_completion: { ...job, state: "running", started_at: new Date(now).toISOString() } },
  );
  if (!claimed)
    throw new RequiredFormActionError(
      "Your submission is being processed. Contact the organizer if it does not complete.",
    );
  const ctx = {
    orgId,
    siteId,
    formId,
    data: saved.data,
    submittedAt: saved.updated_at,
    subject: { kind: "submission" as const, id: submissionId },
    attribution: sanitizeAttribution(saved.attribution),
  };
  let results: NonNullable<RequiredCompletion["results"]>;
  try {
    results = (
      await runFormActions(
        {
          ...job.form,
          actions: job.form.actions?.filter((a) =>
            a.type.startsWith("extension:"),
          ),
        },
        ctx,
      )
    ).results;
  } catch (error) {
    await store.updateDoc(path, {
      required_completion: { ...job, state: "failed" },
    });
    throw new RequiredFormActionError(
      error instanceof RequiredFormActionError
        ? error.message
        : "The connected app could not complete your submission. Try again; your answers are saved.",
    );
  }
  // `notifying` is never reclaimed on a timer. Unknown email delivery must not become duplicate mail.
  await store.updateDoc(path, {
    required_completion: { ...job, state: "notifying", results },
  });
  await runFormActions(
    {
      ...job.form,
      actions: job.form.actions?.filter(
        (a) => !a.type.startsWith("extension:"),
      ),
    },
    ctx,
  );
  await store.updateDoc(path, {
    required_completion: { ...job, state: "done", results },
  });
  return results;
}
