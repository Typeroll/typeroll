// The font roles and font services in the site settings' Typography card.
// Lives inside the settings form: every role and the service list write
// hidden inputs (fonts.heading … fonts.services) that the form saves.

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };
import { words } from '../i18n/model-words';
import { FONTS_ENGLISH } from '../i18n/shared/fonts';
import { clientTranslator, type Labels } from '../i18n/client';
import { FONT_PLAN_RENDER_VERSION, type FontService, type SiteSettings } from '@typeroll/shared';
import FontPicker from './FontPicker';
import { PROVIDER_LABEL, addService, parseServiceInput, rolesUsingFamilies, serializeServices, serviceKey, serviceLabel, type SiteFonts } from './font-picker-model';
import { useSiteFontFiles } from './font-preview';

interface Props {
  siteId: string;
  fonts: SiteSettings['fonts'];
  /** The site's language, for sample text. */
  language?: string;
  renderVersion: number;
  disabled?: boolean;
  /** The card's words in the person's interface language (labelsFor(language, 'site.settings.', 'site.common.')); English when left out. */
  labels?: Labels;
}

type RoleKey = 'heading' | 'body' | 'display' | 'accent' | 'mono';

export default function SiteFontSettings({ siteId, fonts, language, renderVersion, disabled = false, labels }: Props) {
  const t = useMemo(() => clientTranslator(english, labels), [labels]);
  const domId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const uploads = useSiteFontFiles(siteId);
  const [roles, setRoles] = useState<Record<RoleKey, string>>({
    heading: fonts.heading ?? '', body: fonts.body ?? '', display: fonts.display ?? '', accent: fonts.accent ?? '', mono: fonts.mono ?? '',
  });
  const [services, setServices] = useState<FontService[]>(fonts.services ?? []);
  const [serviceInput, setServiceInput] = useState('');
  const [serviceError, setServiceError] = useState('');
  const [serviceNotice, setServiceNotice] = useState('');
  const [adding, setAdding] = useState(false);
  const servicesInput = useRef<HTMLInputElement>(null);
  const firstServices = useRef(true);
  const before15 = renderVersion < FONT_PLAN_RENDER_VERSION;
  const siteFonts: SiteFonts = { ...roles, services };
  for (const key of Object.keys(roles) as RoleKey[]) if (!roles[key]) delete siteFonts[key];

  useEffect(() => {
    if (firstServices.current) { firstServices.current = false; return; }
    servicesInput.current?.dispatchEvent(new Event('input', { bubbles: true }));
  }, [services]);

  async function add() {
    setServiceError('');
    setServiceNotice('');
    const parsed = parseServiceInput(serviceInput, words(FONTS_ENGLISH, labels));
    if ('error' in parsed) { setServiceError(parsed.error); return; }
    setAdding(true);
    try {
      const response = await fetch(`/api/sites/${encodeURIComponent(siteId)}/fonts/services/inspect`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', accept: 'application/json' }, body: JSON.stringify(parsed.request),
      });
      const body = await response.json().catch(() => ({})) as { families?: string[]; error?: string };
      if (!response.ok) { setServiceError(body.error ?? t('site.settings.fonts.services.read_failed_status', { status: response.status })); return; }
      const families = Array.isArray(body.families) ? body.families : [];
      if (!families.length) { setServiceError(t('site.settings.fonts.services.no_families')); return; }
      const service: FontService = parsed.request.provider === 'adobe'
        ? { provider: 'adobe', kit: parsed.request.kit, families }
        : { provider: parsed.request.provider, url: parsed.request.url, families };
      const result = addService(services, service);
      if ('error' in result) { setServiceError(result.error); return; }
      setServices(result.services);
      setServiceInput('');
      setServiceNotice(families.length === 1
        ? t('site.settings.fonts.services.added_one', { family: families[0]!, provider: PROVIDER_LABEL[service.provider] })
        : t('site.settings.fonts.services.added_many', { count: families.length, provider: PROVIDER_LABEL[service.provider] }));
    } catch (error) {
      setServiceError(error instanceof Error ? error.message : t('site.settings.fonts.services.read_failed'));
    } finally {
      setAdding(false);
    }
  }

  function remove(service: FontService) {
    setServices(services.filter(existing => serviceKey(existing) !== serviceKey(service)));
    const affected = rolesUsingFamilies(siteFonts, service.families);
    setServiceError('');
    setServiceNotice(affected.length
      ? t(affected.length === 1 ? 'site.settings.fonts.services.removed_used_one' : 'site.settings.fonts.services.removed_used_many', { roles: affected.map(role => t(`site.settings.fonts.role_name.${role}`)).join(', ') })
      : t('site.settings.fonts.services.removed'));
  }

  const picker = (role: RoleKey, emptyLabel?: string) => (
    <FontPicker
      key={role} siteId={siteId} role={role} label={t(`site.settings.fonts.role.${role}`)} name={`fonts.${role}`} value={roles[role]}
      onChange={family => setRoles(previous => ({ ...previous, [role]: family }))} emptyLabel={emptyLabel}
      fonts={siteFonts} language={language} uploads={uploads} services={services} renderVersion={renderVersion} disabled={disabled} help={t(`site.settings.fonts.help.${role}`)}
    />
  );

  return (
    <div className="stack site-font-settings">
      <p className="muted text-sm" style={{ margin: 0 }}>
        {t('site.settings.fonts.intro_before')}<a href={`/app/sites/${encodeURIComponent(siteId)}/fonts`}>{t('site.settings.fonts.library')}</a>{t('site.settings.fonts.intro_after')}
      </p>
      {picker('heading')}
      {picker('body')}
      {before15 && (
        <p className="muted text-sm" role="note">
          {t('site.settings.fonts.before_15', { minimum: FONT_PLAN_RENDER_VERSION, current: renderVersion })}
        </p>
      )}
      {picker('display', t('site.settings.fonts.empty.display'))}
      {picker('accent', t('site.settings.fonts.empty.accent'))}
      {picker('mono', t('site.settings.fonts.empty.mono'))}

      <fieldset className="site-font-services" aria-describedby={`${domId}-services-privacy`}>
        <legend>{t('site.settings.fonts.services.title')}</legend>
        <p className="muted text-sm" style={{ margin: 0 }}>
          {t('site.settings.fonts.services.intro')}
        </p>
        <div className="field">
          <label htmlFor={`${domId}-service`}>{t('site.settings.fonts.services.input')}</label>
          <div className="site-font-services__row">
            <input id={`${domId}-service`} value={serviceInput} disabled={disabled || adding} placeholder={t('site.settings.fonts.services.placeholder')}
              aria-invalid={!!serviceError || undefined} aria-describedby={serviceError ? `${domId}-service-error` : undefined}
              onChange={event => setServiceInput(event.target.value)} onInput={event => event.stopPropagation()}
              onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void add(); } }} />
            <button type="button" className="btn btn--secondary" disabled={disabled || adding || !serviceInput.trim()} onClick={() => void add()}>{adding ? t('site.common.reading') : t('site.common.add')}</button>
          </div>
        </div>
        {serviceError && <p id={`${domId}-service-error`} role="alert" className="site-font-services__error">{serviceError}</p>}
        {serviceNotice && <p role="status" className="muted text-sm" style={{ margin: 0 }}>{serviceNotice}</p>}
        {services.length > 0 && (
          <ul className="site-font-services__list">
            {services.map(service => (
              <li key={serviceKey(service)}>
                <div style={{ minWidth: 0 }}>
                  <strong style={{ overflowWrap: 'anywhere' }}>{serviceLabel(service)}</strong>
                  <div className="muted text-sm">{service.families.join(', ')}</div>
                </div>
                {!disabled && <button type="button" className="btn btn--ghost btn--sm" aria-label={t('site.settings.fonts.services.remove_label', { service: serviceLabel(service) })} onClick={() => remove(service)}>{t('site.common.remove')}</button>}
              </li>
            ))}
          </ul>
        )}
        <p id={`${domId}-services-privacy`} className="muted text-sm" style={{ margin: 0 }}>
          {t('site.settings.fonts.services.privacy')}
        </p>
        <input ref={servicesInput} type="hidden" name="fonts.services" value={serializeServices(services)} />
      </fieldset>
      <style dangerouslySetInnerHTML={{ __html: SERVICES_CSS }} />
    </div>
  );
}

const SERVICES_CSS = `
        .site-font-services { border: 1px solid var(--color-border); border-radius: var(--radius-md); padding: .75rem 1rem 1rem; display: grid; gap: .6rem; min-width: 0; }
        .site-font-services legend { font-weight: 600; padding: 0 .25rem; }
        .site-font-services__row { display: flex; gap: .5rem; flex-wrap: wrap; }
        .site-font-services__row input { flex: 1 1 16rem; min-width: 0; }
        .site-font-services__list { list-style: none; margin: 0; padding: 0; display: grid; gap: .4rem; }
        .site-font-services__list li { display: flex; justify-content: space-between; align-items: flex-start; gap: .75rem; padding: .5rem .75rem; border: 1px solid var(--color-border); border-radius: var(--radius-sm); }
        .site-font-services__error { color: var(--color-danger); margin: 0; font-size: .875rem; }
      `;
