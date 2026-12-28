import { useEffect, useMemo, useState } from 'react';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };
import { clientTranslator, type Labels } from '../i18n/client';
import {
  ON_COLOR_TEXT,
  ON_COLOR_TOKENS,
  formatContrast,
  isOnColorValue,
  onColor,
  onColorBase,
  textContrast,
  type OnColorToken,
  type SiteColors,
} from '@typeroll/shared';

interface Props {
  colors: SiteColors;
  /** The site's render version: it decides the automatic choice. */
  renderVersion: number;
  /** The fields' words in the person's interface language (labelsFor(language, 'site.settings.', 'site.common.')); English when left out. */
  labels?: Labels;
}


/**
 * The text colour on primary, secondary and accent, inside the Settings
 * form. Automatic picks black or white; a chosen colour applies on every
 * render version. Each field shows both contrast measures live, as the
 * palette colours above it change.
 */
export default function OnColorFields({ colors, renderVersion, labels }: Props) {
  const t = useMemo(() => clientTranslator(english, labels), [labels]);
  const label = (token: OnColorToken) => t(`site.settings.design.on_color.${token}`);
  const [palette, setPalette] = useState<SiteColors>(colors);
  const [chosen, setChosen] = useState<Partial<Record<OnColorToken, boolean>>>(
    Object.fromEntries(ON_COLOR_TOKENS.map(token => [token, isOnColorValue(colors[token])])),
  );
  const [values, setValues] = useState<Partial<Record<OnColorToken, string>>>(
    Object.fromEntries(ON_COLOR_TOKENS.map(token => [token, isOnColorValue(colors[token]) ? colors[token] : onColor(colors[onColorBase(token)], renderVersion)])),
  );

  // Follow the palette pickers rendered by the form around this island.
  useEffect(() => {
    const form = document.querySelector<HTMLInputElement>('input[name="colors.primary"]')?.form;
    if (!form) return;
    const update = (event: Event) => {
      const input = event.target as HTMLInputElement;
      const match = input.name?.match(/^colors\.(primary|secondary|accent)$/);
      if (match) setPalette(current => ({ ...current, [match[1]]: input.value }));
    };
    form.addEventListener('input', update);
    return () => form.removeEventListener('input', update);
  }, []);

  return (
    <div className="stack" style={{ gap: '0.75rem' }}>
      <p className="muted text-sm" style={{ margin: 0 }}>
        {renderVersion >= 8 ? t('site.settings.design.on_color.intro_apca') : t('site.settings.design.on_color.intro_wcag')}
      </p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem' }}>
        {ON_COLOR_TOKENS.map(token => {
          const base = onColorBase(token);
          const automatic = onColor(palette[base], renderVersion);
          const text = chosen[token] ? values[token] : automatic;
          const measured = textContrast(text, palette[base], ON_COLOR_TEXT);
          const id = `colors-${token}`;
          return (
            <div className="field" key={token}>
              <label htmlFor={`${id}-mode`}>{label(token)}</label>
              <select id={`${id}-mode`} name={`colors.${token}.mode`} value={chosen[token] ? 'custom' : 'auto'}
                onChange={event => setChosen(current => ({ ...current, [token]: event.target.value === 'custom' }))}>
                <option value="auto">{t('site.settings.design.on_color.automatic', { color: automatic })}</option>
                <option value="custom">{t('site.settings.design.on_color.choose')}</option>
              </select>
              {chosen[token] && (
                <input id={id} aria-label={t('site.settings.design.on_color.colour_label', { label: label(token) })} name={`colors.${token}`} type="color" value={values[token]}
                  onChange={event => setValues(current => ({ ...current, [token]: event.target.value }))}
                  style={{ height: '40px', padding: '0.25rem' }} />
              )}
              {measured && (
                <p className="text-sm" style={{ margin: 0 }}>
                  <span aria-hidden="true" style={{ display: 'inline-block', padding: '0.125rem 0.5rem', borderRadius: '0.25rem', fontWeight: 600, background: palette[base], color: text, marginRight: '0.5rem' }}>Aa</span>
                  {formatContrast(measured)}.{' '}
                  {measured.apca_pass
                    ? <span>{t('site.settings.design.on_color.readable')}</span>
                    : <strong>{t('site.settings.design.on_color.hard_to_read')}</strong>}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
