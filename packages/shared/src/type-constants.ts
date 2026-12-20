/**
 * The values that belong to the types in types.ts. They have a file of their own
 * because the page renderer uses them, while types.ts holds nothing that can
 * change a page (publication-render-identity.mjs).
 */

/** The version that visitors see; every other version is a branch. */
export const MAIN_VERSION_ID = 'main' as const;

/** The large content of a Page. A list that only names or addresses pages leaves it out. */
export const PAGE_BODY_FIELDS = ['blocks', 'html_content', 'custom_css'] as const;

/**
 * Every key the renderer reads from `style_overrides`, in one place.
 *
 * Declared as a value rather than only a type because the write path has to
 * check against it at runtime: a key outside this set is stored, returned and
 * built without complaint, and never reaches the markup. `custom_class`
 * written as `class` cost someone a deploy and an afternoon before a rendered
 * colour gave it away.
 */
export const STYLE_OVERRIDE_KEYS = ['spacing_before', 'spacing_after', 'custom_css', 'custom_class', 'html_id'] as const;

/**
 * Reserved block type id used by page templates to mark "the page's own
 * blocks render here". The renderer replaces this block with the page's
 * `blocks` tree at render time. Cannot be created as a regular BlockType.
 */
export const TEMPLATE_CONTENT_SLOT_TYPE_ID = 'template_content_slot' as const;

/** Hours a partial submission may stand still before 'partial_abandoned' actions run. */
export const FORM_ABANDONED_MAX_HOURS = 720;
