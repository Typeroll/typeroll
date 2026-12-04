// Generic, schema-driven app config handling — the apps analogue of
// email/connector-config.ts. Encryption, masking, decryption, and the
// build-snapshot projection are all driven from an app's declared field
// schema, so no per-app code is needed here.

import type { AppId, AppSetupStatus, AppState, AppStateMap, SiteApps } from '@typeroll/shared';
import { encryptSecret, decryptSecret, SECRET_MASK } from '../secret-crypto';
import { analyticsSetupView } from './analytics-setup';
import { getAppDef, listAppDefs } from './registry';
import type { AppDef } from './types';

/** Provider setup of an app (Analytics' Cloudflare Web Analytics site), as returned by read and write surfaces. */
export function appSetupView(appId: string, state: AppState | undefined): AppSetupStatus | null {
  return appId === 'analytics' ? analyticsSetupView(state) : null;
}

function isNewSecret(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v !== SECRET_MASK;
}

/**
 * Build a stored AppState from UI input: validate against the app's field
 * schema, encrypt new secrets, preserve unchanged ones (mask sentinel or
 * omitted). Returns the state or a validation-error string.
 */
export function buildAppState(
  appId: string,
  enabled: boolean,
  incoming: Record<string, unknown>,
  existing: AppState | undefined,
  /** The organization's own definition (appDefFor); it knows installed tools. */
  def: AppDef | undefined = getAppDef(appId),
): AppState | string {
  if (!def) return `Unknown app "${appId}"`;

  const config: Record<string, unknown> = {};
  for (const f of def.fields) {
    const raw = incoming[f.key];
    if (f.secret) {
      const encKey = `${f.key}_enc`;
      // null removes a stored secret (disconnect).
      if (isNewSecret(raw)) config[encKey] = encryptSecret(raw.trim());
      else if (raw === null) { /* removed */ }
      else if (existing?.config?.[encKey] !== undefined) config[encKey] = existing.config[encKey];
      // Only enforce required-secret when actually enabling the app.
      if (enabled && f.required && config[encKey] === undefined) return `${f.label} is required`;
    } else {
      let v: unknown = raw;
      if (f.type === 'number') v = raw === '' || raw == null ? undefined : Number(raw);
      else if (f.type === 'boolean') v = raw == null ? undefined : raw === true || raw === 'true' || raw === 'on';
      else if (f.type === 'json' && typeof raw === 'string') {
        try {
          v = JSON.parse(raw);
        } catch {
          return `${f.label} must be valid JSON`;
        }
      }
      // Omitted preserves; explicitly empty clears.
      //
      // Preserving an OMITTED field is what keeps disabling and partial saves
      // from discarding config, so re-enabling stays one click. Preserving an
      // EXPLICITLY EMPTY one left no way to clear a field at all: a caller who
      // sent `""` believing they had removed a key still shipped it. On a
      // surface whose whole purpose is holding values that reach visitors,
      // silently retaining one is the wrong default.
      //
      // Presence is checked on the raw input rather than on `v`, because the
      // number and boolean coercions above turn an empty value into undefined
      // and would otherwise make an explicit clear indistinguishable from an
      // omission.
      if (v === undefined || v === '') {
        v = Object.hasOwn(incoming, f.key) ? undefined : existing?.config?.[f.key];
      }
      if (enabled && f.required && (v === undefined || v === null || v === '')) return `${f.label} is required`;
      if (v !== undefined && v !== '') config[f.key] = v;
    }
  }

  const refused = def.finalizeConfig?.(config, incoming, existing?.config ?? {});
  if (refused) return refused;
  const validationError = def.validateConfig?.(config);
  if (enabled && validationError) return validationError;

  return {
    enabled,
    config,
    enabled_at: enabled ? (existing?.enabled_at ?? new Date().toISOString()) : undefined,
  };
}

export interface MaskedAppState {
  enabled: boolean;
  enabled_at?: string;
  /** field key → raw value (non-secret) or { set: boolean } (secret). */
  config: Record<string, unknown>;
  /** Present when an enabled app's provider setup is known: ready, or the cause and next step. */
  setup?: AppSetupStatus;
}

/** AppState → UI-safe shape; never includes ciphertext or plaintext secrets. */
export function maskAppState(appId: string, s: AppState | undefined, def: AppDef | undefined = getAppDef(appId)): MaskedAppState {
  const config: Record<string, unknown> = {};
  for (const f of def?.fields ?? []) {
    if (f.secret) config[f.key] = { set: Boolean(s?.config?.[`${f.key}_enc`]) };
    else config[f.key] = s?.config?.[f.key] ?? '';
  }
  const setup = appSetupView(appId, s);
  return { enabled: Boolean(s?.enabled), enabled_at: s?.enabled_at, config, ...(setup ? { setup } : {}) };
}

/** AppState → decrypted config for server-side use (dashboard, provisioning). */
export function resolveAppConfig(appId: string, s: AppState): Record<string, unknown> {
  const def = getAppDef(appId);
  const values: Record<string, unknown> = {};
  for (const f of def?.fields ?? []) {
    if (f.secret) {
      const enc = s.config?.[`${f.key}_enc`];
      values[f.key] = typeof enc === 'string' && enc ? decryptSecret(enc) : '';
    } else {
      values[f.key] = s.config?.[f.key] ?? f.default ?? '';
    }
  }
  return values;
}

/**
 * The PUBLIC projection written into build snapshots: enabled apps only,
 * and only each app's declared `public_keys` (never secrets or server-only
 * config). This is the exact doc the customer-site renderer reads.
 */
export function publicAppsSnapshot(doc: SiteApps | undefined, defs: readonly AppDef[] = listAppDefs()): SiteApps {
  for (const [id, state] of Object.entries(doc?.apps ?? {})) {
    if (state?.enabled && !getAppDef(id)) throw new Error('An enabled legacy module requires migration to its app installation before publishing.');
  }
  const out: AppStateMap = {};
  for (const def of defs) {
    const state = doc?.apps?.[def.id];
    if (!state?.enabled) continue;
    const publicConfig: Record<string, unknown> = {};
    for (const key of def.public_keys ?? []) {
      const v = state.config?.[key];
      if (v !== undefined && v !== '') publicConfig[key] = v;
    }
    out[def.id] = { enabled: true, config: { ...publicConfig, ...def.publicConfig?.(state.config ?? {}) } };
  }
  return { apps: out };
}

export function isAppEnabled(doc: SiteApps | undefined, appId: AppId): boolean {
  return Boolean(doc?.apps?.[appId]?.enabled);
}
