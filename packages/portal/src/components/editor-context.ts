import { createContext } from 'react';
import type { BlockType, FieldDefinition, SiteSettings, SiteStyle } from '@typeroll/shared';

/** The site's style library, for `type: 'style'` fields. Null when no editor provides it. */
export const SiteStylesContext = createContext<SiteStyle[] | null>(null);

/** The site's render version. Null when no editor provides it; every field is then shown. */
export const RenderVersionContext = createContext<number | null>(null);

/** Whether a field renders on a site at this render version. */
export function fieldAvailable(field: FieldDefinition, renderVersion: number | null): boolean {
  return renderVersion === null || (field.min_render_version ?? 1) <= renderVersion;
}

export interface GlobalBlockSummary { id: string; name: string; status: 'draft' | 'published'; content_mode: 'blocks' | 'html' }

/** The site's global blocks (free partials), for `type: 'global_block'` fields and the block library. */
export const GlobalBlocksContext = createContext<{ siteId: string; blocks: GlobalBlockSummary[] } | null>(null);

/**
 * The block type whose fields are being edited, for the `part_styles` field
 * (one style picker per part an instance may style). Null outside a block's
 * field form; the field then shows nothing.
 */
export const EditedBlockTypeContext = createContext<Pick<BlockType, 'id' | 'parts' | 'extension'> | null>(null);

/**
 * The site's font roles, so a block's font setting names each role's family
 * ("Heading — Playfair Display"). Null when no editor provides it; the
 * choices then show the role alone.
 */
export const SiteFontsContext = createContext<Partial<SiteSettings['fonts']> | null>(null);

/** The site's colours, so a colour field offers the site's own colours by name. Null when no editor provides it. */
export const SiteColorsContext = createContext<Partial<Record<string, unknown>> | null>(null);

/**
 * The stored data of the block whose fields are being edited, for a field
 * whose hint depends on another field (the Form block's submit label shows
 * the chosen form's button text). Null when no editor provides it; the field
 * then shows its help text only.
 */
export const EditedBlockDataContext = createContext<Record<string, unknown> | null>(null);
