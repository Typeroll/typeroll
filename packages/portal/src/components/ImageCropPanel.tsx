import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { focalPointOf, type FocalPoint, type ImageGuide, type Media } from '@typeroll/shared';
import ImageGuideNote from './ImageGuideNote';
import { useContentT } from './content-i18n';
import { thumbnailSource } from './MediaThumb';
import { focalPicker, type FocalPicker } from '../lib/media/focal-picker';
import { knownMedia, loadMediaRecord, mediaChanged, onMediaChanged } from '../lib/media/media-records';

const MIDDLE: FocalPoint = { x: 50, y: 50 };
const same = (a: FocalPoint, b: FocalPoint) => a.x === b.x && a.y === b.y;

/** A block's own focal point: at the screen size being edited, and whether it has one at all. */
export interface BlockFocal {
  value: FocalPoint;
  own: boolean;
  /** Names the screen size when the point can differ per size, such as "from 640 px". */
  screen?: string;
  /** Null clears it on every screen size. */
  onChange: (point: FocalPoint | null) => void;
}

/** The library record behind an image field, kept current while it is edited. */
function useMediaRecord(siteId: string | undefined, url: string | undefined): Media | null {
  const [record, setRecord] = useState<Media | null>(() => knownMedia(url));
  useEffect(() => {
    let current = true;
    setRecord(knownMedia(url));
    if (siteId && url) void loadMediaRecord(siteId, url).then(item => { if (current) setRecord(item); });
    const stop = onMediaChanged(item => { if (item.cdn_url === url) setRecord(item); });
    return () => { current = false; stop(); };
  }, [siteId, url]);
  return record;
}

/**
 * Everything that decides how a picture is cropped, next to the picture: the
 * block's shape and fit, what that does to it here, and its focal point. The
 * point belongs to the picture and follows it everywhere, unless this block
 * sets its own.
 */
export default function ImageCropPanel({ siteId, value, guide, controls, block }: {
  siteId?: string;
  value?: string;
  guide?: ImageGuide | null;
  controls?: ReactNode;
  block?: BlockFocal;
}) {
  const t = useContentT();
  const bound = Boolean(value?.includes('{{'));
  const src = value && !bound ? value : undefined;
  const record = useMediaRecord(siteId, src);
  const picture = record && (record.mime_type ?? 'image/').startsWith('image/') ? record : null;
  const pictures = focalPointOf(picture?.focal_point);
  const cropped = guide ? guide.uses.some(use => use.sizes.some(size => size.shown !== 'whole')) : false;
  const [open, setOpen] = useState(false);
  const [here, setHere] = useState(Boolean(block?.own));
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const panelId = useId(), groupName = useId();
  useEffect(() => { setHere(Boolean(block?.own)); }, [block?.own]);
  useEffect(() => { setMessage(null); }, [src]);

  // Without a library file only the block can hold a point; without its fields only the picture can.
  const target = !block ? 'picture' : !picture || here ? 'block' : 'picture';
  const available = (src || block) && (cropped || pictures || block?.own) && (picture || block);
  const shown = target === 'block' && block ? (block.own ? block.value : pictures ?? block.value) : pictures ?? MIDDLE;

  async function savePicture(point: FocalPoint | null) {
    if (!picture || !siteId) return;
    const before = picture;
    // The crops answer at once; a refused save puts the point back.
    mediaChanged({ ...before, focal_point: point });
    setMessage({ text: t('content.common.saving') });
    try {
      const response = await fetch(`/api/sites/${encodeURIComponent(siteId)}/media/${encodeURIComponent(before.id)}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ focal_point: point }),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => null) as { error?: string } | null)?.error ?? t('content.fields.crop.save_failed'));
      mediaChanged({ ...before, focal_point: point });
      setMessage({ text: t('content.fields.crop.saved') });
    } catch (error) {
      mediaChanged(before);
      setMessage({ text: error instanceof Error ? error.message : t('content.fields.crop.save_failed'), error: true });
    }
  }
  function pick(point: FocalPoint) {
    if (target === 'picture') { void savePicture(point); return; }
    // The exact middle is the setting's default and would follow the picture instead.
    block!.onChange(same(point, MIDDLE) && pictures && !bound ? { x: 50.1, y: 50 } : point);
  }

  if (!controls && !guide && !available) return null;
  return (
    <div className="image-crop" data-testid="image-crop">
      {controls && <div className="image-crop__controls" role="group" aria-label={t('content.fields.crop.controls_aria')}>{controls}</div>}
      {guide && <ImageGuideNote guide={guide} value={src} focal={block?.own ? null : pictures} />}
      {available && <>
        <button type="button" className="image-crop__toggle" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
          {pictures || block?.own ? t('content.fields.crop.change') : t('content.fields.crop.set')}
        </button>
        {open && <div id={panelId} className="image-crop__focal">
          {block && picture && <fieldset className="image-crop__where">
            <legend>{t('content.fields.crop.where_legend')}</legend>
            <label><input type="radio" name={groupName} checked={target === 'picture'} onChange={() => { setHere(false); if (block.own) block.onChange(null); }} /> {t('content.fields.crop.everywhere')}</label>
            <label><input type="radio" name={groupName} checked={target === 'block'} onChange={() => setHere(true)} /> {block.screen ? t('content.fields.crop.only_here_screen', { screen: block.screen }) : t('content.fields.crop.only_here')}</label>
          </fieldset>}
          {!src && <p>{t('content.fields.crop.no_own')}</p>}
          <Picker key={src ?? ''} src={picture ? thumbnailSource(picture, 1024) : src} value={shown} onPick={pick} />
          {target === 'picture' && pictures && <button type="button" className="image-crop__clear" onClick={() => void savePicture(null)}>{t('content.fields.crop.clear')}</button>}
          {target === 'block' && block?.own && !picture && <button type="button" className="image-crop__clear" onClick={() => block.onChange(null)}>{t('content.fields.crop.clear')}</button>}
          {target === 'picture' && message && <p role={message.error ? 'alert' : 'status'}>{message.text}</p>}
        </div>}
      </>}
    </div>
  );
}

function Picker({ src, value, onPick }: { src?: string; value: FocalPoint; onPick: (point: FocalPoint) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const picker = useRef<FocalPicker | null>(null);
  const latest = useRef(onPick);
  latest.current = onPick;
  useEffect(() => {
    const made = focalPicker({ src, value, onPick: point => latest.current(point) });
    picker.current = made;
    host.current?.replaceChildren(made.element);
    return () => { picker.current = null; };
  }, [src]);
  useEffect(() => { picker.current?.set(value); }, [value.x, value.y]);
  return <div ref={host} />;
}
