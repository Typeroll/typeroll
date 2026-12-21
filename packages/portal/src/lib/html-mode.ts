// Typeroll does not convert HTML into blocks. A heuristic conversion cannot
// reproduce a designed page faithfully, so HTML pages stay HTML until someone
// rebuilds them with blocks.
//
// Whole-page HTML mode is closed for new pages: every new Page is built with
// blocks in its content type's template, and editors never name a format.
// Existing (imported) HTML pages keep rendering, stay editable and may switch
// to blocks, but nothing switches a page to HTML.

export const AUTOMATIC_CONVERSION_REFUSAL =
  'Typeroll does not convert HTML into blocks. Keep the page in HTML mode, or switch it to blocks and build the content with blocks; the HTML is kept as a revision.';

/** Error code of a write that would create an HTML-mode page or switch one to HTML. */
export const HTML_MODE_REMOVED = 'html_mode_removed';

/** What to send instead, repeated in every refusal so an agent can act on it. */
export const BLOCKS_INSTEAD =
  'Pages are built with blocks in the content type\'s template. Send the body as `blocks`, or as `body_html` (Typeroll turns it into one Text block, core/prose, inside the template\'s content area). The template shows the title, date and featured image from the page\'s own fields.';

export function htmlModeRemovedMessage(what: 'create' | 'switch' | 'html_content' | 'duplicate'): string {
  switch (what) {
    case 'create': return `Whole-page HTML is not available for new pages. ${BLOCKS_INSTEAD}`;
    case 'switch': return `A page cannot be switched to HTML mode. ${BLOCKS_INSTEAD} An existing HTML page keeps its HTML until it is switched to blocks.`;
    case 'html_content': return `This page is built with blocks, so html_content would not be shown. ${BLOCKS_INSTEAD}`;
    case 'duplicate': return `This page is an HTML page, and a copy would be a new HTML page. Create the copy with create_page and build its body with blocks. ${BLOCKS_INSTEAD}`;
  }
}

/** Error code of a write that adds a raw HTML block without the editor's approval. */
export const HTML_BLOCK_REQUIRES_APPROVAL = 'html_block_requires_approval';
/** Error code of a write that adds a raw HTML block on a site that turned it off. */
export const HTML_BLOCK_DISABLED = 'html_block_disabled';
/** Error code of a write that adds a raw HTML block to a record whose template does not allow it. */
export const HTML_BLOCK_NOT_IN_TEMPLATE = 'html_block_not_in_template';
