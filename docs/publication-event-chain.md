# Publication event chain

Core 0.2.21 replaces recurring publication observations with persisted next-step
messages. A successful checkpoint immediately continues the same frozen job;
a completed or failed organization build records the next event in the same
store transaction as its result. Queue delivery is at least once. The
publication identity, event generation, atomic claims and saved provider receipts
prevent duplicate messages from publishing different or repeated source.

Running builds have **no estimated restart deadline**. A lost heartbeat is an
execution failure, not permission to start another build. UI and API/MCP status
reads report that failure; a user can investigate the provider log and explicitly
retry publishing. Provider-request ambiguity retains the original dispatch
identity rather than blindly submitting a replacement.

The chain is: frozen source → Git commit → customer build → static deployment →
verification → domain readiness → live. A saved result belongs to the exact
publication, deployment and domain revision. Candidate verification, project
preparation, successful domain preparation and host cache refresh are reused
within that job. A changed domain revision requires a new prepared publication.

Authenticated media/verification checkpoints can release a batch and request the
next batch. This is an explicit continuation, not a guessed execution timeout.
The old attempt loses its authorization before the next claims the same task.
Actual transient errors retry the same work. Visibility checks without a provider
completion event use short increasing delays; they never rebuild source. The
existing maximum verification window ends with a visible error.

## Durable delivery and schedules

`scheduled_work` is a transactional outbox and secondary index. Source changes
and their index entry commit together in the same store object. It contains explicit future
page schedules, coalesced site publication requests, coordinator checkpoints,
and terminal build events. Running remote builds are absent from its due set.
A worker acknowledges only after the next event or terminal outcome is saved.
Old generations are harmless; a completion cannot overwrite a newer checkpoint.
A site blocked behind an active publication is resumed by that job's completion,
without shortening the configured auto-publish debounce for newer edits.

Each store object's alarm delivers its due entries through the portal's
`Scheduler` entrypoint. Retries re-deliver the **same event**, not a new build.
A delivery leases its entry for 60 seconds and renews the lease every 20 seconds
while it runs; the publication target lease of a coordinator attempt works the
same way. An attempt that dies (for example, over the Worker memory limit) stops
renewing, and the object's alarm, which waits for the lease, delivers the same
event again about a minute later instead of after a fixed five minutes.
The portal's five-minute Cron sweep wakes objects whose alarm is overdue; it
does not traverse organizations, sites, pages or publication histories and does
not poll running builds. Local development uses process timers; fixtures and
local in-process execution are not production crash-durability guarantees.

Workflow runs use the same index for their chunks (`workflow_chunk`, one entry
per run, source `organizations/{org}/workflows/{id}`). Each chunk does at most
about 45 seconds of new work, commits its step cursor with a compare-and-update
on the chunk id, and replaces the entry with the next chunk. A delivery for a
chunk that is no longer current does nothing; one for a chunk leased by a
process that died is retried when the lease ends and continues from the cursor.

## Upgrade

This upgrade applies to Firestore-backed installations moving from a release
before Core 0.2.21; `scripts/reindex-publishing.mjs` reads and writes Firestore.
Before enabling the new runtime, drain active publications on the old runtime.
Keep customer content and existing public URLs unchanged. Prepare existing page
schedules and pending auto-publication markers once:

```sh
node --experimental-strip-types scripts/reindex-publishing.mjs --project PROJECT_ID
node --experimental-strip-types scripts/reindex-publishing.mjs --project PROJECT_ID --apply --confirm-project PROJECT_ID
```

Use the deployment environment's existing Application Default Credentials; do
not put credentials in command arguments. The first command is read-only. The
second changes only missing derived index entries, transactionally re-reading
the current source and preserving entries written by the new runtime. Re-running
is safe. It does not dispatch builds, migrate content, copy media, or reset jobs.
The scan occurs only when this command is explicitly run, never on portal boot.
Run it after old writers stop and before new workers start consuming schedules.
New installations need no backfill.

Qualify duplicate delivery, a queue outage after result persistence, a result
arriving during a wait-state write, interrupted coordinator delivery, stale page
schedules and concurrent edits during site dispatch. Confirm that idle recovery
reads only the index, and that advancing time never restarts a running build.
