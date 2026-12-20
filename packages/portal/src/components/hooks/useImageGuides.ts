import { useEffect, useState } from 'react';
import type { ContentType, ImageGuide } from '@typeroll/shared';

/** Where the content type's image fields are shown, by field name. Null until known, or when the type has none. */
export function useImageGuides(siteId: string, contentType: ContentType | null | undefined, template: string | null | undefined): Record<string, ImageGuide> | null {
  const [guides, setGuides] = useState<Record<string, ImageGuide> | null>(null);
  const name = contentType?.fields.some(field => field.type === 'image') ? contentType.name : null;
  useEffect(() => {
    if (!name) { setGuides(null); return; }
    let current = true;
    const query = template ? `?template=${encodeURIComponent(template)}` : '';
    fetch(`/api/sites/${encodeURIComponent(siteId)}/content-types/${encodeURIComponent(name)}/image-guides${query}`)
      .then(response => response.ok ? response.json() as Promise<{ image_guides?: Record<string, ImageGuide> }> : null)
      .then(body => { if (current) setGuides(body?.image_guides ?? null); })
      // The field works without its guide, so a failed read says nothing.
      .catch(() => {});
    return () => { current = false; };
  }, [siteId, name, template]);
  return guides;
}
