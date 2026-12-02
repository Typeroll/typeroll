// How the Analytics app's provider setup is described to read surfaces
// (portal, HTTP API, MCP). Pure: safe to import from build and projection code.

import type { AppSetupStatus, AppState } from '@typeroll/shared';

const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';

/**
 * Installed apps send first-party events (for example link clicks) that Analytics records only when one of its
 * event rules matches and Analytics is enabled: published pages get the event endpoint only then. Saved rules on
 * a disabled app mean those events are silently lost, so say so without blocking anything.
 */
function eventsNotRecorded(state: AppState | undefined, now: Date): AppSetupStatus | null {
  const rules = Array.isArray(state?.config?.event_rules) ? state!.config.event_rules.length : 0;
  if (!rules) return null;
  return {
    status: 'warning', code: 'analytics_events_not_recorded',
    message: `Analytics is disabled, so events from installed apps that match its ${rules} event rule${rules === 1 ? '' : 's'} (for example link click events) are not recorded.`,
    next_step: 'Enable Analytics (update_app with app_id "analytics" and enabled: true) and publish the site, so its pages send events to Analytics. Remove the event rules instead if these events are no longer needed.',
    checked_at: now.toISOString(),
  };
}

/**
 * The setup status to show for a stored state. States saved before setup was recorded are described from
 * their config, so an enabled app without a token is never reported as fine. A disabled app has no setup,
 * except a non-blocking warning when it still holds event rules that installed apps rely on.
 */
export function analyticsSetupView(state: AppState | undefined, now = new Date()): AppSetupStatus | null {
  if (!state?.enabled) return eventsNotRecorded(state, now);
  if (state.setup) return state.setup;
  const token = text(state.config?.beacon_token), tag = text(state.config?.site_tag);
  if (!token) {
    return {
      status: 'action_required', code: 'analytics_not_provisioned',
      message: 'Analytics is enabled, but no Cloudflare Web Analytics site is linked, so published pages carry no beacon.',
      next_step: 'Enable Analytics again (update_app with app_id "analytics" and enabled: true) to create the Web Analytics site in the Cloudflare account that hosts the site, then redeploy.',
      checked_at: state.enabled_at ?? new Date(0).toISOString(),
    };
  }
  if (!tag) {
    return {
      status: 'action_required', code: 'analytics_site_tag_missing',
      message: 'The beacon is published, but its site_tag is unknown, so Insights cannot read reports.',
      next_step: 'Enable Analytics again (update_app with app_id "analytics" and enabled: true) to find the token’s Web Analytics site in the hosting account.',
      checked_at: state.enabled_at ?? new Date(0).toISOString(),
    };
  }
  return null;
}
