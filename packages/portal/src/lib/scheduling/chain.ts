// Single-flight delivery chains.
//
// Some background work polls: it runs, then asks to run again later. Each
// caller that wants the work started used to add its own chain of deliveries,
// so a busy period could leave dozens of chains polling the same work every
// ten seconds. A chain record makes every request for the same key join the
// one chain: a request while it runs marks it to run again, a request while a
// delivery is pending keeps the earlier time, and a delivery from a replaced
// generation is dropped. The record lives in the store, so the rule holds for
// every transport (store-object alarms, local timers). An idle chain's
// record expires through the store's TTL a week after its last delivery.

import { createHash } from 'node:crypto';
import { getStore } from '../datastore';

/** Minimum gap between two deliveries of one chain. */
export const CHAIN_FLOOR_MS = 5_000;
/**
 * A running delivery holds the chain this long; a heartbeat renews it every
 * CHAIN_LEASE_RENEW_MS while the work runs. A delivery that died stops
 * renewing, so its chain is free again within a lease.
 */
export const CHAIN_LEASE_MS = 60_000;
export const CHAIN_LEASE_RENEW_MS = 20_000;
/** A pending delivery overdue by more than this was lost; a new request restarts the chain. */
export const CHAIN_LOST_AFTER_MS = 5 * 60_000;
/** An idle chain record is removed this long after its last change. */
export const CHAIN_IDLE_TTL_MS = 7 * 24 * 60 * 60_000;

interface ChainRecord { key: string; generation: number; due_at: number | null; lease_until: number; rerun: boolean; deliveries: number; updated_at: number; delete_at?: number | null }
export type Enqueue = (generation: number, delayMs: number) => Promise<void>;

const chainPath = (key: string) => `scheduling_chains/${createHash('sha256').update(key).digest('hex')}`;
const fresh = (key: string, now: number): ChainRecord => ({ key, generation: 0, due_at: null, lease_until: 0, rerun: false, deliveries: 0, updated_at: now });

async function update(key: string, decide: (record: ChainRecord) => ChainRecord | null): Promise<ChainRecord | null> {
  const store = getStore(), path = chainPath(key);
  for (let attempt = 0; attempt < 20; attempt++) {
    const current = await store.getDoc<ChainRecord>(path);
    const base = current ? (({ id: _id, ...rest }) => rest)(current as ChainRecord & { id: string }) as ChainRecord : fresh(key, Date.now());
    const next = decide(structuredClone(base));
    if (!next) return null;
    // Idle: nothing pending and no delivery running. Only then may the record expire.
    next.delete_at = next.due_at === null && !next.rerun && next.lease_until <= next.updated_at ? next.updated_at + CHAIN_IDLE_TTL_MS : null;
    if (await store.compareAndReplaceDoc(path, current, next)) return next;
  }
  throw new Error(`Scheduling chain ${key} is contended; retry`);
}

/** Ask for the chain to run within `delayMs`; joins an existing chain instead of adding one. */
export async function requestChain(key: string, delayMs: number, enqueue: Enqueue, now = Date.now()): Promise<'scheduled' | 'joined'> {
  const due = now + Math.max(0, delayMs);
  const record = await update(key, record => {
    if (record.lease_until > now) return record.rerun ? null : { ...record, rerun: true, updated_at: now };
    // A pending delivery at or before the requested time covers this request,
    // unless it is overdue by so much that it was lost: then restart.
    if (record.due_at !== null && record.due_at <= due && record.due_at > now - CHAIN_LOST_AFTER_MS) return null;
    return { ...record, generation: record.generation + 1, due_at: due, updated_at: now };
  });
  if (!record || record.lease_until > now) return 'joined';
  await enqueue(record.generation, due - now);
  return 'scheduled';
}

/** This generation's delivery claimed the chain and died: it left its lease set (a finished one clears it). */
const crashed = (record: ChainRecord, generation: number) => record.generation === generation && record.due_at === null && record.lease_until > 0;

/**
 * Run one delivery of a chain. `work` returns the delay before it needs to run
 * again, or null when it is done. A delivery from a superseded generation, or
 * a repeat of one that already ran, does nothing. A repeat of one that died
 * while running runs it again once its lease expired, and throws (so the
 * transport retries it) while that lease is still held.
 */
export async function runChainDelivery(key: string, generation: number, work: () => Promise<number | null>, enqueue: Enqueue, now = () => Date.now()): Promise<'ran' | 'superseded'> {
  const started = now();
  let held = false;
  // Only the pending delivery of the current generation runs, or the redelivery of one that died.
  const claimed = await update(key, record => {
    if (record.generation !== generation) return null;
    if (record.lease_until > started) { held = crashed(record, generation); return null; }
    if (record.due_at === null && !crashed(record, generation)) return null;
    return { ...record, due_at: null, lease_until: started + CHAIN_LEASE_MS, rerun: false, deliveries: record.deliveries + 1, updated_at: started };
  });
  if (held) throw new Error(`Chain ${key} delivery is still running or its lease has not expired; retry`);
  if (!claimed) return 'superseded';
  console.info(JSON.stringify({ event: 'scheduled_delivery', chain: key, generation, deliveries: claimed.deliveries }));
  const stopRenewing = renewChainLease(key, generation, claimed.lease_until, now);
  let delay: number | null;
  try { delay = await work(); }
  catch (error) {
    await stopRenewing();
    // Release the lease and leave it pending so the transport's retry of this delivery can claim it again.
    await update(key, record => record.generation === generation ? { ...record, lease_until: 0, due_at: now(), updated_at: now() } : null);
    throw error;
  }
  await stopRenewing();
  const finished = now();
  const next = await update(key, record => {
    if (record.generation !== generation) return null;
    const again = delay !== null || record.rerun;
    if (!again) return { ...record, lease_until: 0, rerun: false, due_at: null, updated_at: finished };
    const wait = Math.max(CHAIN_FLOOR_MS, delay ?? 0);
    return { ...record, lease_until: 0, rerun: false, generation: record.generation + 1, due_at: finished + wait, updated_at: finished };
  });
  if (next?.due_at !== null && next?.due_at !== undefined) {
    try { await enqueue(next.generation, next.due_at - finished); }
    catch (error) {
      // Not scheduled after all: clear the pending time so the next request restarts the chain.
      await update(key, record => record.generation === next.generation ? { ...record, due_at: null, updated_at: now() } : null);
      throw error;
    }
  }
  return 'ran';
}

/**
 * Renew a running delivery's chain lease while its work runs. A renewal applies
 * only while this generation's delivery still holds the unexpired lease it set
 * (identified by its last lease time), so it never revives an expired lease.
 */
function renewChainLease(key: string, generation: number, leaseUntil: number, now: () => number): () => Promise<void> {
  let renewal: Promise<void> = Promise.resolve(), held = true, current = leaseUntil;
  const timer = setInterval(() => {
    if (!held) return;
    renewal = renewal.then(async () => {
      const at = now(), until = at + CHAIN_LEASE_MS;
      const renewed = await update(key, record => record.generation === generation && record.due_at === null && record.lease_until === current && current > at
        ? { ...record, lease_until: until, updated_at: at } : null);
      if (renewed) current = until;
      else held = false;
    }).catch(() => { /* the next beat tries again while the lease is unexpired */ });
  }, CHAIN_LEASE_RENEW_MS);
  (timer as { unref?: () => void }).unref?.();
  return async () => {
    held = false;
    clearInterval(timer);
    await renewal;
  };
}
