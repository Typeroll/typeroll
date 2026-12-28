import type { DeployJob } from '@typeroll/shared';
import type { BuildForecast } from './build-forecast';
import { englishPublishing, type PublishingKey, type PublishingT } from './publishing-words';

/** What a build did with its render cache, in the reader's language; English without a translator. */
export function cacheSummary(cache: NonNullable<DeployJob['render_report']>['cache'], t: PublishingT = englishPublishing): string {
  if (!cache) return '';
  const messages: string[] = [];
  if (cache.read === 'missing') messages.push(t('core.publish.cache.missing'));
  if (cache.read === 'too_large') messages.push(t('core.publish.cache.too_large'));
  if (cache.read === 'invalid' || cache.read === 'format_mismatch') messages.push(t('core.publish.cache.invalid'));
  if (cache.invalidations?.includes('renderer_changed')) messages.push(t('core.publish.cache.renderer_changed'));
  if (cache.invalidations?.includes('global_inputs_changed')) messages.push(t('core.publish.cache.inputs_changed'));
  if (cache.invalidations?.includes('runtime_changed')) messages.push(t('core.publish.cache.runtime_changed'));
  if (cache.transfer === 'download_failed' || cache.transfer === 'integrity_failed') messages.push(t('core.publish.cache.transfer_failed'));
  if (cache.save === 'partial') messages.push(t('core.publish.cache.partial', { retained: cache.retained_routes ?? 0, omitted: cache.omitted_routes ?? 0 }));
  if (cache.save === 'write_failed' || cache.storage === 'upload_failed' || cache.storage === 'pointer_failed') messages.push(t('core.publish.cache.not_saved'));
  if (cache.save === 'saved' && cache.storage === 'uploaded') messages.push(t('core.publish.cache.saved', { routes: cache.retained_routes ?? 0 }));
  return messages.join(' ');
}

const FORECAST_REASONS: ReadonlySet<string> = new Set(['cache_missing', 'cache_object_missing', 'cache_expired', 'cache_too_large', 'cache_empty', 'cache_account_changed', 'renderer_changed', 'global_inputs_changed']);

export function forecastSummary(forecast: BuildForecast, t: PublishingT = englishPublishing): string {
  if (forecast.mode === 'automatic') return t('core.publish.forecast.automatic');
  if (forecast.mode === 'unknown') return t('core.publish.forecast.unknown');
  const reason = forecast.reasons[0];
  return t('core.publish.forecast.full', { reason: t(`core.publish.forecast.reason.${reason && FORECAST_REASONS.has(reason) ? reason : 'none'}` as PublishingKey) });
}
