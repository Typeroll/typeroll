import { useId, type CSSProperties } from 'react';
import MediaPicker from './MediaPicker';
import { useContentT } from './content-i18n';

interface Props {
  siteId: string;
  /** The page's `og_image`: an image address, as the media picker's other image fields store it. */
  value: string | undefined;
  onChange: (value: string) => void;
  /** Id of the choose button, which the field label points at. */
  id?: string;
  /** `dark` in the block editor's panel, `light` in the HTML editor's form. */
  theme?: 'light' | 'dark';
  /** The surrounding form's field wrapper and label styles (the block editor's inline ones). */
  groupStyle?: CSSProperties;
  labelStyle?: CSSProperties;
}

const LIGHT_GROUP: CSSProperties = { display: 'flex', flexDirection: 'column', gap: '0.375rem' };
const LIGHT_LABEL: CSSProperties = { fontSize: '0.875rem', fontWeight: 500, color: 'var(--color-text)' };

// The English texts (catalog keys content.fields.sharing_image.*), for callers that name the field outside a mounted component.
export const SHARING_IMAGE_LABEL = 'Sharing image';
export const SHARING_IMAGE_HELP = 'Shown when the page is shared on social media and in link previews. When empty, the site’s default share image is used. A PNG or JPEG of 1200 × 630 px works best.';

/**
 * A page's sharing image (`og_image`), chosen from the media library like any
 * other image field, with its address still editable under "Use a URL
 * instead" so an external address keeps working. Stores the image address
 * exactly as the plain address field did.
 */
export default function SharingImageField({ siteId, value, onChange, id, theme = 'dark', groupStyle, labelStyle }: Props) {
  const t = useContentT();
  const fallbackId = useId();
  const buttonId = id ?? `sharing-image-${fallbackId}`;
  const labelId = `${buttonId}-label`, helpId = `${buttonId}-help`;
  const dark = theme === 'dark';
  // Not the portal's `.field` class: its `input` rule would stretch the picker's hidden upload input over the form.
  return (
    <div style={groupStyle ?? (dark ? undefined : LIGHT_GROUP)} role="group" aria-labelledby={labelId} aria-describedby={helpId} data-testid="sharing-image-field">
      <label id={labelId} htmlFor={buttonId} style={labelStyle ?? (dark ? undefined : LIGHT_LABEL)}>{t('content.fields.sharing_image.label')}</label>
      <p id={helpId} className={dark ? undefined : 'muted text-sm'} style={dark ? { margin: '0 0 6px', fontSize: '.78rem', lineHeight: 1.45, color: '#a1a1aa' } : { margin: 0 }}>{t('content.fields.sharing_image.help')}</p>
      <MediaPicker id={buttonId} label={t('content.fields.sharing_image.label')} siteId={siteId} theme={theme} kind="image" value={value ?? ''} onChange={onChange} />
    </div>
  );
}
