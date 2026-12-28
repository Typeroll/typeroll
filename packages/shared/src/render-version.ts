/**
 * Render versions protect existing sites from platform output changes.
 *
 * A site renders with the version stored in `SiteSettings.render_version`.
 * A missing value means 1, the output Core produced when versions were
 * introduced. New sites are created at LATEST_RENDER_VERSION.
 *
 * Any change to platform CSS or block markup that alters an existing page is
 * gated on `renderVersion >= N` and listed below. Upgrading a site is an
 * explicit, previewable settings change.
 * See docs/plans/design-system-and-render-versions.md.
 */

export interface RenderVersionInfo {
  version: number;
  /** Core release that introduced this version. */
  core_version: string;
  title: string;
  /** User-facing descriptions of what renders differently from the previous version. */
  changes: string[];
}

export const RENDER_VERSIONS: readonly RenderVersionInfo[] = [
  {
    version: 1,
    core_version: '0.2.57',
    title: 'Baseline',
    changes: ['Block markup and platform CSS as rendered by Core 0.2.56.'],
  },
  {
    version: 2,
    core_version: '0.2.57',
    title: 'Semantic headings and readable defaults',
    changes: [
      'A heading\'s eyebrow and new subtitle are grouped with the heading in an <hgroup> and omitted when empty.',
      'The eyebrow is no longer faded (opacity 0.7). It uses its chosen style, else the site\'s Eyebrow style, else a full-contrast default; the subtitle likewise defaults to the Lead style.',
      'A custom class on a heading or button block is placed on the heading or link element itself instead of the block wrapper. Rewrite CSS such as `.my-class .block-heading-text` as `.my-class`.',
      'Text on primary-coloured buttons and badges is black or white, whichever reads better on the primary colour, instead of always white.',
    ],
  },
  {
    version: 3,
    core_version: '0.2.58',
    title: 'Palette-derived theme tokens',
    changes: [
      'Subtle panel backgrounds (table headers, code, placeholders, tabs) use the site\'s Surface colour instead of a fixed light grey.',
      'Borders are derived from the text and background colours instead of a fixed grey, so they stay visible on dark backgrounds.',
      'Text on secondary-coloured buttons is black or white, whichever reads better on the secondary colour.',
    ],
  },
  {
    version: 4,
    core_version: '0.2.60',
    title: 'Lists in core blocks',
    changes: [
      'Accordion items render as expandable sections; "Default open" opens the first or every item.',
      'Pricing plan features and team member social links render; excluded features are marked.',
      'An icon without a link no longer sits in an empty link, so icons work inside linked cards.',
      'A team member card is a link only when it has one.',
      'A container set to link but without an address renders as a plain container.',
    ],
  },
  {
    version: 5,
    core_version: '0.2.65',
    title: 'Multi-step form navigation',
    changes: [
      'In a multi-step form the button reads "Continue" ("Fortsätt" on Swedish sites) on every step but the last; the last step keeps the form\'s submit text. A step\'s own button label applies on every render version.',
      'Multi-step forms show a "Back" ("Tillbaka") button from the second step. It returns to the previous step with the entered values kept; set the form\'s "allow_back" to false to hide it.',
      'A step that starts with a form heading block no longer also shows the step title above it.',
    ],
  },
  {
    version: 6,
    core_version: '0.2.79',
    title: 'Browser-default font smoothing',
    changes: [
      'Text uses the browser\'s default font smoothing and text rendering. Earlier versions set `-webkit-font-smoothing: antialiased` and `text-rendering: optimizeLegibility` on every page, which on macOS draws dark text on a light background thinner and lighter than other sites at the same font weight.',
      'A site that wants the thinner rendering, for example for light text on a dark background, sets Typography → Font smoothing to "Antialiased" (`fonts.smoothing: "antialiased"`). The setting applies on every render version.',
    ],
  },
  {
    version: 7,
    core_version: '0.2.79',
    title: 'Video, ratings and carousel controls',
    changes: [
      'Video blocks play: a YouTube or Vimeo address becomes the provider\'s embed address (YouTube without cookies), and a file address plays in the browser\'s own player. Poster, autoplay (always muted), loop, muted, controls and lazy loading apply; the player has an accessible title ("title", default "Video").',
      'A hero with a video file address plays it as a muted, looping background behind the text, with the image as its poster and a pause button (from render version 27 only when background_video_pause is on). It does not play when the visitor prefers reduced motion.',
      'A testimonial with a rating shows it as whole stars, with "Rating: 4 out of 5" ("Betyg: 4 av 5" on Swedish sites) for screen readers.',
      'Carousels (repeater layout "carousel", for example testimonials) get previous and next buttons, a dot per item and optional autoplay with a pause button, as their settings say. Items scroll inside the carousel; autoplay stops while the visitor points at or focuses the carousel, and never runs when they prefer reduced motion. Without JavaScript the carousel still scrolls.',
    ],
  },
  {
    version: 8,
    core_version: '0.2.79',
    title: 'Text colour on theme colours by APCA',
    changes: [
      'The automatic text colour on primary, secondary and accent (buttons, badges, tabs, call-to-action sections and styles using "on primary", "on secondary" or "on accent") is black or white by APCA, the perceptual contrast measure, instead of the WCAG 2 ratio. On mid-dark saturated colours such as teal, green or medium blue, text that was near-black becomes white, which reads better; for example white on #00a19c (APCA Lc 63.9) instead of #111827 (Lc 44).',
      'A text colour chosen for a theme colour (Colors → Text on primary/secondary/accent, `colors.on_primary`, `colors.on_secondary`, `colors.on_accent`) applies on every render version and is not changed by this upgrade.',
    ],
  },
  {
    version: 9,
    core_version: '0.2.81',
    title: 'Container shadows above the next block',
    changes: [
      'A container with a shadow ("subtle" or "header") is raised above the blocks after it (`position: relative; z-index: 10`), so its shadow shows over the next block instead of being painted over by that block\'s background or image. A sticky container keeps z-index 100, and menus that open from a shadowed header land above the next block.',
      'A container with a shadow is now the containing block of its absolutely positioned content.',
      'The "header" shadow is `0 2px 6px rgb(0 0 0 / 20%)` instead of `0 2px 5px`, as common site header CSS draws it.',
    ],
  },
  {
    version: 10, core_version: '0.2.114', title: 'Fluid typography and component rhythm',
    changes: [
      'Named type and space steps use fluid defaults controlled by the site ratios and rhythm. Explicit scale overrides remain authoritative.',
      'Heading role margins apply to editorial flow, not component titles. Opening headings in containers and sections have no extra top margin.',
      'Prose uses the configured line length. Preview cards and boxed headings before rebuilding an existing site.',
    ],
  },
  {
    version: 11, core_version: '0.2.115', title: 'Contextual heading and navigation spacing',
    changes: [
      'Editorial headings retain their rhythm inside columns and grids, including after images. Opening headings remain flush with their container; component titles keep their own spacing.',
      'Article heading spacing also works without a saved role library. Explicit heading spacing overrides apply once.',
      'Navigation link groups keep 44px default touch targets without an additional vertical gap. Explicit gaps and compact desktop density are preserved.',
    ],
  },
  {
    version: 12, core_version: '0.2.132', title: 'Constrained containers fill columns',
    changes: [
      'A container with width narrow, normal or wide inside a container that is a column at every breakpoint fills the column up to its maximum width and stays centered. Before, it shrank to its content, so an archive with one card was narrower than one with many.',
      'Such column containers carry data-column-only="true". Rows, and containers that become rows at some breakpoint, are unchanged.',
    ],
  },
  {
    version: 13, core_version: '0.2.140', title: 'Long words stay on small screens',
    changes: [
      'A container that is a column at every breakpoint keeps its children on one line (flex-wrap: nowrap). Before, a child with a long word, address or inline code wider than the screen made every child and the page that wide, so phones scrolled sideways.',
      'Paragraphs, list items and headings in Text blocks, and the Heading block\'s heading, eyebrow and subtitle, break a word that does not fit on a line. Code blocks in Text scroll inside the text column.',
      'Navigation links can have a group label: a visible title above the links that also names the list for screen readers. Lists without a label render as before.',
    ],
  },
  {
    version: 14, core_version: '0.3.7', title: 'Layered platform styles and balanced phone layouts',
    changes: [
      'Platform CSS (reset, base, theme values, blocks, site styles and per-block values) is emitted in cascade layers. Site and page CSS are unlayered, so a plain class or element rule overrides a platform default without !important.',
      'Phones get smaller headings by default (a type ratio of 1.15 below the site setting\'s explicit value), so a heading no longer breaks into lines of a few words.',
      'Pages that end with content outside a section get space before the footer. A Heading block between other blocks in a section has more space above than below, like a heading inside a Text block.',
      'Block defaults fit every width: long words wrap in every block, cards and grids stay inside their column, touch targets are at least 24px, a call to action without a background uses the theme colours, and card padding is compact on phones.',
      'A navigation link\'s minimum height (44px by default, or link_min_height_px) includes its vertical padding, so a heading above a stacked list of links stays further from the links than they are from each other.',
      'Sections, containers, heroes, feature rows and calls to action share three content widths (narrow, normal and wide), so blocks of the same width start at the same edge on wide screens. Heroes and calls to action get a width setting; a block placed directly in the page follows its width instead of a fixed 1080px.',
      'Built-in labels left at their English default (Learn more, On this page, Menu, Previous, Next, Download PDF and others) render in the page language.',
      'A list of ordinary Pages with no filter and no chosen Pages lists the current Page\'s children, instead of every Page on the site.',
      'A feature row inside a tab, column, grid cell or container drops its default outer padding and fills the block around it, and it stacks by its own width, so it also stacks in a narrow column on a wide screen.',
      'Two site settings: date_format (medium, long, numeric, iso or a pattern) and content_widths (the narrow, normal and wide widths in px).',
      'Page dates and card dates read in the page language ("12 okt. 2026" on a Swedish page). A Page date block\'s format setting now applies; card dates keep the machine-readable date in datetime.',
      'An entrance animation (motion: fade, rise, scale or custom) on sections, containers, grids, columns, lists and the larger content blocks. It plays once as the block scrolls in; containers bring in their blocks one after another. Content is visible without script, in print and for visitors who prefer reduced motion.',
      'Sections get a background image, and sections, containers and calls to action a background video file: it starts in view, pauses out of view, has a pause button (from render version 27 only when background_video_pause is on), shows the image on phones unless asked to play, and never plays for reduced motion. A darkening layer (background_overlay) keeps white text readable.',
      'Text over images: darkening evenly, from one side or behind the text in a chosen color; a plate behind the text (solid, see-through, glass that blurs the image, or a full-width band) in a rounded, square, pill, organic, slanted or custom shape; and in sections a text position per screen size with a minimum height.',
      'A gallery opens its images larger on click, with previous and next, the arrow keys and swiping (lightbox, on by default). A logo cloud can be a slowly moving row (layout: marquee) with a pause button.',
      'The site setting motion: reduced turns off entrance animations, carousel autoplay, background and hero videos, moving rows, counting figures and scroll films for every visitor.',
    ],
  },
  {
    version: 15, core_version: '0.3.9', title: 'Menus with submenus and fonts in use',
    changes: [
      'A Navigation links block can show one of the site\'s menus (source: menu, chosen by id or by a location such as location:primary) instead of its own links. Page items take the page\'s current title and address, so renames and moves follow; unpublished or deleted pages drop out. The current page is marked with aria-current and its parent items with block-nav-parent--current. A menu that does not exist renders an empty list. Blocks with their own links render as before.',
      'Menu items with children get a submenu with a button that opens it (aria-expanded, Escape closes). Submenus are "auto" by default: a dropdown panel under the item in a row of links, an accordion in a column and in the mobile menu. They can also always show their links (expanded) or be left out (none). A submenu whose items have children of their own is laid out in columns; headings and short descriptions show in it.',
      'Without script a dropdown opens on hover and keyboard focus, and an accordion shows its links. The small submenu script ships only on pages with a menu-sourced Navigation links block.',
      'Fonts load only the weights and italics the site uses (its styles, block weights and their defaults, and bold and italic rich text, plus fonts.load) instead of a fixed 400–700, and no italics unless the site has italic text. A variable family loads as one file covering the range in use. The body family\'s upright Latin file is preloaded.',
      'A self-hosted family has its own metric-matched fallback face, measured from the copied files, so text keeps its place while the font loads.',
      'Two more font roles: display (large headings and heroes) and accent (eyebrows and quotes), as --font-display and --font-accent. Unset, they use the heading and body families. Blocks and styles choose them like the other roles.',
      'Authored text and HTML can use {{site.name}} and {{site.fields.<name>}} (text, number or true/false values, escaped), so a template names the site it is inserted into. Before, only {{site.current_year}} expanded and other tokens showed as written.',
    ],
  },
  {
    version: 16, core_version: '0.3.15', title: 'Clearer groups and compact controls',
    changes: [
      'An Audio block\'s cover image lines up with the top of its title instead of the middle of the text beside it.',
      'In a stacked container, an Icon followed by content sits beside it (a line of contact details), and the pairs are spaced apart so it is clear what belongs together.',
      'Feature rows that follow each other inside a section, column, tab or container have clearly more space between them.',
      'A grid of logos wraps in centred rows: a short last row sits in the middle, and a phone fits three logos across.',
      'The collapsed Navigation menu is a button with a clearly visible menu symbol before its label, instead of a full-width field with a small symbol.',
      'A Navigation form with a single field is at most 32rem wide, with its button to the right of the field.',
      'Where search cannot run (a preview), the Search block shows its field with the site\'s placeholder instead of an English note.',
      'Plain site CSS can change every platform value without !important. Block settings reach CSS as data attributes (for example [data-block="grid"][data-gap="sm"]) instead of being read from the inline style text, and nothing but custom properties is written inline: authored spacing becomes --space-before/--space-after and an image\'s maximum width --image-max, applied from the instance layer.',
      'The mobile value of a responsive setting is set from the instance layer instead of the inline style, so the values for larger screens need no !important and site CSS can change them.',
      'The per-block styles for a column stacking width, a navigation form\'s layout and visibility at custom breakpoints, the right-to-left mirror, the cookie banner and the default header, footer and 404 page sit in cascade layers.',
      'Platform media queries in block CSS follow the site\'s responsive widths: a fixed width maps to the nearest of the tablet, laptop, desktop and wide breakpoints (for example 720px and 768px to the tablet width). Widths an editor chose, such as a columns block\'s stacking width, are kept.',
      'The site title, page excerpt and site tagline bring the heading and text CSS they use, so their size and alignment settings work on pages without a Heading or Text block.',
      'Text, Text lines, headings and page titles apply their colour and alignment from CSS instead of an inline style. A narrow or wide Text block set to start or end alignment sits at that edge of its column instead of in the middle.',
      'Buttons can be aligned, fill their width and show an icon after the label. Lists can set the space between items, run in two columns and set their text size.',
      'The Hero can use an H2 heading, describe its image, choose whether its image or text comes first on phones (without !important), cap its image width and set its column gap and text colour.',
      'A call to action can use an H3 heading, set its text colour and the focal point of its background image; image position left or right places the image beside the text.',
      'A Media card can show an eyebrow and a second button, align its buttons and text, choose its order on phones and set its gap and padding. A Feature row can align its text and buttons, give its images one aspect, set its text colour and align its columns to the bottom.',
      'Grids of repeated items (feature grids, team, pricing, testimonials) can centre a short last row; logo grids can keep a start-aligned last row and set the logo height, and a logo can have its own height.',
      'Step cards, team members, pricing plans, timeline and scroll step items choose their heading level. Step cards, team members, testimonials, icon boxes, icons, pricing plans, containers, statistics, audio, video, search, before and after, and the announcement bar get the alignment, size, colour and background settings their neighbours already had.',
      'The Navigation block can collapse at another width or never, and set its menu symbol size, link spacing and colour. A Block menu\'s button can show a visible label, take its own colour and position. A row of Navigation links can be centred, end-aligned or spread out. A Navigation form can have a maximum width and alignment, and its layout CSS is layered and selected by attribute.',
      'Two columns can stay side by side at every width (stack_below never), and columns and grids stack without !important.',
      'Form fields render at the site\'s render version. Fields can take half, a third or two thirds of a row, radio and checkbox answers can sit side by side, a form can set its maximum width and alignment and its button\'s alignment and width, and a Yes / No answer\'s labels follow the site\'s language. A form\'s Back and Submit buttons sit together in a .form-actions row, so site CSS that placed the button directly in the form\'s grid (for example grid-column) must target form > .form-actions instead.',
      'The site title can be aligned and link to the home page; the page excerpt and site tagline set their size, alignment and colour; the page featured image can be aligned, rounded and focused, and its rules no longer style other images. Template blocks carry data-template-block with their own name. A small site logo is 2rem tall instead of 1.5rem.',
      'New class names and parts for site CSS: accordion items, the table of contents, the Block menu, form section headings and Yes / No answers, previous and next page links, and the inner parts of section, hero, call to action, feature row, media card, icon box, pricing plan, post card, audio, timeline, before and after, announcement bar, scroll steps, SVG animation and video. Accordion and pricing plan borders read --accordion-border and --pricing-border.',
    ],
  },
  {
    version: 17, core_version: '0.3.20', title: 'Fonts from site CSS and a steady cookie banner',
    changes: [
      'Font weights and italics written in CSS count as in use: the site\'s, pages\' and blocks\' custom CSS, the templates and styles of the site\'s own block types, <style> elements and style attributes in HTML. A rule that names a font role (var(--font-heading) and the others) or targets a heading loads that weight in that role; any other rule loads it in both the body and heading families, because either can inherit it. Before, such a weight was not loaded and the browser drew a nearby or synthesized weight unless fonts.load listed it.',
      'Bare element rules in site CSS (h2, p, a, button and similar) no longer restyle the cookie banner, which keeps its own spacing, weights and colours. Class rules for its parts, such as .tr-consent__title, still change it.',
      'The cookie banner\'s buttons use the site\'s body font at weight 600 instead of the browser\'s default button font.',
    ],
  },
  {
    version: 18, core_version: '0.3.25', title: 'A page that opens with a heading',
    changes: [
      'A Heading, Rich heading or Text block that opens the page has no space above its heading, like the first heading in a section, column or container. Before, it got the 1.6em space of a heading in running text, and that space moved the whole page down.',
    ],
  },
  {
    version: 19, core_version: '0.3.28', title: 'Cookie settings in the footer',
    changes: [
      'With the cookie banner on, visitors reopen it from a small "Cookie settings" link ("Cookie-inställningar" on Swedish pages) at the end of the site footer instead of the floating "Cookies" button in the bottom-left corner, which could cover forms and buttons on phones. The link takes the footer\'s colour and font, and site CSS restyles it through .tr-consent-footer-link.',
      'A footer that already links to #cookie-settings (or has an element with data-tr-open-consent) gets no second link, so a site\'s own link keeps its look. To keep the floating button, set cookie_consent.manage_button to "floating"; "none" still leaves both out.',
    ],
  },
  {
    version: 20, core_version: '0.3.29', title: 'Conversions from forms',
    changes: [
      'With Meta Pixel, Google Analytics 4 or Google Tag Manager set up in the Integrations app, a successful form submission sends one conversion event: Meta fbq(\'track\'), GA4 gtag(\'event\') and a dataLayer push named typeroll_conversion, each with an event id taken from the submission. A Recurring Events registration sends CompleteRegistration / sign_up and an interest-only sign-up Lead / generate_lead (each Series can choose); other forms send what their conversion setting names. The events carry identifiers and campaign (utm_*) values, never answers.',
      'With the cookie banner on, the event waits until the visitor accepts all cookies and fires then, once, if that happens on the same page. Remove any script of your own that fires a conversion from typeroll:form-success, or each sign-up counts twice. The Integrations setting form_conversions ("on" or "off") overrides this default at any render version.',
      'A form action may name a thank-you page on this site (a Recurring Events Series\' thank-you page). The visitor goes there after a successful submission when the form has no redirect of its own.',
    ],
  },
  {
    version: 21, core_version: '0.3.31', title: 'Featured image alt text from the page',
    changes: [
      'Page featured image takes its alt text from the page field named after its image field with _alt added (featured_image_alt for featured_image, og_image_alt for og_image) when that field has a value, and from the page title otherwise. Before, the alt text was always the page title.',
      'A block that names its alt text field (alt_field) uses that field on every render version.',
    ],
  },
  {
    version: 22, core_version: '0.3.37', title: 'Whole-card links with an action label',
    changes: [
      'A Post card with whole_card_link on links the entire card also when it shows an action label such as "Read more": the label goes to the same page as the title, so it no longer turns the whole-card link off. Clicking anywhere on the card opens the page; the title and the label stay separate links for keyboard and screen reader users.',
      'A card with a download link (download_url_field) or an unlinked title still keeps separate links, because the download goes somewhere else.',
    ],
  },
  {
    version: 23, core_version: '0.3.84', title: 'Fields inside text',
    changes: [
      'A text, link or email field of a block may hold {{page.…}}, {{item.…}}, {{props.…}} and {{content_type.…}} among other text, such as "Area: {{page.title}}" or "tel:{{props.phone}}". Before, only a field that held nothing but the token resolved, and a token among other text was shown as typed. Rich text already resolved such tokens and is unchanged.',
      'A value is inserted as text. One that is missing, a list or a group shows nothing. Fields of blocks with their own code (Embed) are unchanged.',
      'Every colour of the site\'s own palette (a colors key such as blush) is written as --color-<key>, with underscores as dashes, and colour fields of blocks accept its name: a container or section background "blush" shows that colour. Before, only the theme colours were written and such a name showed nothing.',
      'In a container with the article rhythm, heading_before_px and heading_after_px are the space before and after its Heading and Rich heading blocks, in a flowing (semantic) container as in a flex column. Before, the space between blocks and the heading block\'s own margin were added on top. Without these values the spacing is unchanged.',
      'A section\'s minimum height can differ per screen size (min_height as { mobile, tablet, laptop, desktop, wide }).',
      'A list\'s empty-state message can be centred or right-aligned (empty_state_align); it then spans the whole list instead of its first column.',
      'Share buttons can be filled in each service\'s colour with a white symbol (variant: brand; email and Copy link use the primary colour) and be round, rounded or square (shape).',
      'A button can show its icon before the label (icon_position: before), such as a document symbol before "Download".',
      'In a container, heading_before_px and heading_after_px set only from a larger screen size apply from there; on smaller screens the headings keep the space of a container without them. Before, the first value set applied on phones too.',
      'The root element of a site block type written as a template carries data-block="<name>" when its template does not set data-block itself, so the type\'s styles (scoped to [data-block="<name>"] and :scope) apply. Before, they matched nothing unless the template wrote the attribute.',
    ],
  },
  {
    version: 24, core_version: '0.3.85', title: 'Aligned link groups',
    changes: [
      'Navigation links can align their links and group label to the start, centre or end (link_align), per screen size. A footer column can centre every line on phones and keep them at the start on wider screens. Before, links in a column always sat at the start.',
    ],
  },
  {
    version: 25, core_version: '0.3.86', title: 'Own text size, hover zoom and smaller backgrounds',
    changes: [
      'A block\'s own text size (font_size_px) wins over the text size of the style it uses. Before, a block with the style "Small text" and font_size_px 13 showed the style\'s size.',
      'Containers, images and post cards can zoom their image on hover (hover_zoom, in percent). The image grows inside its frame while the box and text stay still; it also zooms when the block or a link in it has keyboard focus, and never for visitors who prefer reduced motion or on sites with reduced motion.',
      'Background images of sections, containers and calls to action load in the smaller AVIF and WebP versions that image blocks use, sized for phones and for larger screens, and the first section\'s background is preloaded in that version. Site CSS that matches [style*="--bg-image:url("] no longer matches backgrounds that have such versions.',
    ],
  },
  {
    version: 26, core_version: '0.3.90', title: 'Clickable cards, timeline progress, a before/after slider for touch and headline film captions',
    changes: [
      'A card in a grid (a container that is a direct child of a grid) opens its link from anywhere on the card, including its image and heading, when everything that links in it goes to one address. The card\'s own link is stretched over the card; no link is added, so keyboard and screen reader users meet the same links as before. Buttons and other controls in the card keep working, and the card shows a focus outline while its link has keyboard focus. A hover zoom on an image in the card follows the whole card.',
      'A card stays as it was when it links to two or more addresses or to none, is itself a link, holds form fields, a player or an embedded frame, or its container sets clickable: "off". As with any link, dragging over the text of a clickable card follows the link instead of selecting the text.',
      'A timeline can fill in as the visitor scrolls (progress: "scroll"): the line between the markers fills with colour as each event passes the middle of the screen, and each marker fills when it is reached. Browsers without scroll-driven animations, visitors who prefer reduced motion and sites with reduced motion see it filled. Without the setting a timeline looks as before.',
      'A timeline can show step numbers in larger circles instead of dots (markers: "number"). The line and markers take progress_color (default: the primary colour), an event can have its own marker colour (color), and the number colour on a filled marker is marker_text_color. Site CSS can set --timeline-progress, --timeline-marker-1, --timeline-marker-2 and --timeline-marker-3 (used in turn) and --timeline-marker-text.',
      'Before and after: a press or tap anywhere on the images moves the divider there, and dragging sideways follows the finger or pointer, also on iPhone and iPad, where the divider could only be moved by an invisible thumb before. Swiping up or down still scrolls the page. The knob is at least 44px (--ba-knob-size), and the arrow keys still move the divider.',
      'A scroll film\'s captions can be large headlines straight on the film (caption_look: "headline"): the heading font and weight at up to 7rem, without the dark panel. caption_tone: "dark" sets them in the site\'s text colour for a light film; the default light tone is white with a soft shadow. A film with a dark tone and no background colour of its own sits on the page background. Without script and for reduced motion the captions follow the still image in the same look.',
      'Key figures follow the text colour of the section or container around them when it sets one: the figure takes that colour instead of the theme\'s primary colour, so white text over a dark background or video keeps white figures too. A figure colour of their own (value_color) and the cards look, which has its own background, keep their colours. A section with its own text colour carries data-text-color.',
    ],
  },
  {
    version: 27, core_version: '0.3.91', title: 'Background videos without a pause button, and with sound by choice',
    changes: [
      'A background video (a hero\'s video file, and the background video of sections, containers and calls to action) has no pause button unless its block turns one on (background_video_pause). A decorative, silent loop plays without a control on top; visitors who prefer reduced motion still never see it play, and a video still pauses out of view. Turn the button on for a video that carries content or runs long.',
      'On earlier render versions such a video keeps its pause button unless background_video_pause is set to false.',
      'A background video stays silent unless its block turns sound on (background_video_sound). Then it has a mute button and a volume slider beside the pause button, and it still starts muted, because browsers do not let a page play sound on its own; with background_video_start_muted set to false the sound comes on at the visitor\'s first click, tap or key press. The controls never show for visitors who prefer reduced motion.',
    ],
  },
  {
    version: 28, core_version: '0.3.92', title: 'A style\'s own CSS keeps its text size; headings hyphenate and standard H1 and H2 get more line height',
    changes: [
      'A text size written in a style\'s own CSS, such as a larger section title only between 381 and 767 pixels, applies again where the block has no size of its own. Since render version 25 the style\'s base size took precedence over that CSS, so such headings shrank to the base size on phones. A block\'s own text size (font_size_px) still wins over both.',
      'The standard Heading 1 and Heading 2 styles have line height 1.2 instead of 1.1 (tight), so headings that wrap onto several lines are easier to read. This applies to new sites and to standard styles restored or added at render version 28; a site\'s stored styles do not change when it upgrades.',
      'Headings (H1 to H6) hyphenate long words in the page language, so a long word such as a Swedish compound wraps with a hyphen instead of breaking at an arbitrary letter or overflowing on phones. Only words of at least 10 letters break, with at least 4 letters on each side. A style\'s own CSS can turn it off with hyphens: manual.',
    ],
  },
  {
    version: 29, core_version: '0.3.93', title: 'Readable dimmed and secondary text, calmer decorative motion, and faster fonts',
    changes: [
      'Dimmed and secondary text keeps WCAG 2 AA contrast (4.5:1, 3:1 for large text): inactive scroll steps fade only as far as the colour behind them allows, and eyebrows, subtitles, roles, captions, dates and similar text use the full text colour instead of a fade. A button underlines its label on hover instead of fading.',
      'Text over pictures and videos keeps AA over any picture: a full-image hero with text gets a 55% dark scrim (--hero-scrim), dark plates and the full-width band darken to 58%, and scroll film captions get a stronger panel or a scrim. Carousel dots, form field outlines and unchecked toggles reach 3:1.',
      'Hero videos and videos that autoplay and loop without controls pause while off-screen and show their poster for visitors who prefer reduced motion; SVG animations then show the finished drawing.',
      'A scroll film\'s video is still found a screen ahead, but before the page has loaded it waits for the load event unless the film reaches the screen first.',
      'Key figures can sit beside their text on phones: with "Figure beside text" (phone_layout: beside), a key figures block narrower than 36rem shows one figure per row, the figure on the left and its label and description beside it, aligned at the top. Stacked, the default, looks as before.',
      'Self-hosted fonts start loading sooner: the page includes its @font-face rules in the head instead of linking fonts.css, and preloads the upright Latin file of the body and heading fonts (and of display or accent when they use a font of their own), at most three files. Text looks the same, and fonts.css is still published.',
    ],
  },
  {
    version: 30, core_version: '0.3.95', title: 'Video load buttons in the page language, a focus ring that shows everywhere, and select placeholders',
    changes: [
      'A YouTube or Vimeo video that loads only after a click (click_to_load) names its button in the page language: "Spela video: <title>" on a Swedish site instead of "Load video: <title>". Without a title, or with the English default "Video", the button reads "Play video" ("Spela video") and shows that text instead of "Video".',
      'That button\'s keyboard focus ring is white inside and near-black outside, so it reaches 3:1 against a light or a dark page. Before, it was a white outline that disappeared on a light background.',
      'A select field (form/select) shows its placeholder (placeholder, such as "Välj") as the first answer until the visitor chooses one; it cannot be chosen and sends nothing. A placeholder stored on a select before was not shown.',
    ],
  },
  {
    version: 31, core_version: '0.3.96', title: 'Video blocks play what their address is, and automatic menus list ordinary pages only',
    changes: [
      'A Video block plays its address the way the address calls for, whatever its Source says: a video file (an .mp4, .webm, .m4v, .mov or .ogv address, or a file from the media library) plays in the browser\'s own player, and a YouTube or Vimeo address becomes that provider\'s player. Before, a file with Source left at YouTube or Vimeo was put in an embedded frame and showed nothing, and a YouTube or Vimeo address with Source "Video file" did not play. An address that is neither keeps the chosen Source.',
      'A menu that adds new top-level pages automatically (auto_add_pages, on in a new site\'s primary menu) adds ordinary Pages only. Records of a content type with their own address, such as news posts at /nyheter/{slug}, are no longer added to the header one by one; link their listing page instead. Records the menu links itself stay.',
      'A form\'s select field (form/select) is as tall as the text fields beside it, with the same padding, border and corners and a chevron in the text colour. Before, Safari (also on iPhone) drew it in its own compact style, about 23px tall next to 48px text fields, and Chromium a few pixels shorter. In Windows contrast themes the browser\'s own select is kept.',
      'An Image block, and each picture of a Gallery, whose own alt text is empty uses the alt text the picture has in the media library. Before, it was published with empty alt text (alt=""), so a description saved in Media never reached the page. Alt text written in the block still wins.',
      'A Hero with its image beside or above the text (layout split-left, split-right or centered) and an Aspect ratio other than auto gives that ratio to the image, cropped by Image fit and the focal point; the hero is as tall as its content. Before, the ratio applied to the whole hero: 4:3 made it 1080px tall on a 1440px screen with the text at the top, and on a phone it cut off the image. A full-image hero keeps the ratio for the whole hero.',
      'A published Before and after block whose pictures have smaller files (published in a <picture>) fills both halves. Before, a picture with another shape than the other one covered only part of its half, with the other picture showing beneath it.',
      'A Testimonial (and each quote of Testimonials) puts the comma between role and company only when it has both. Before, a role without a company was published as "Regular,".',
      'A Video block with a video file and no poster loads the file\'s first frame (preload="metadata"), so it no longer shows a black box until it is played. With a poster it still loads nothing until played.',
      'An Audio block without a file is not published, instead of a player that cannot play (0:00). An empty Testimonials, Gallery, Team, Timeline or other list block no longer leaves the space of a block between its neighbours.',
      'A block placed directly in the page, outside a section, keeps the page margin outside its own box, as a block in a section does. A block that draws a box, such as an Audio card, a bordered Accordion or a pricing card, now lines up with the edges of the blocks above and below it and keeps its own inner padding. Before, its box reached a margin\'s width (about 28px on a computer) past them, and the margin replaced its padding. A feature row without a background and a search field still start at the same edge as the text. A call to action, a feature row with a background, a container and a repeater are bands of the page, like a section, and keep their geometry: their background reaches into the margin and their content starts where a section\'s does.',
      'Blocks placed directly in the page after a narrow section without a background, up to the next section, keep that narrow width unless they set a width of their own. A button or text added after the frame of a Page template now lines up with the template\'s title; before, it started at the wider normal edge.',
      'A Two columns block with one empty column gives the whole row to the other column instead of leaving half of it blank, and with both columns empty it takes no space. The editor still shows both columns.',
      'A form\'s consent checkbox is 24px, in a row at least 44px tall that toggles it, instead of about 17px. The field that validation moves to (the first one left empty or invalid) stops 3.5rem below the top of the window, or below a sticky header, so its label stays in view.',
      'A select without a placeholder shows "Choose…" ("Välj…" on Swedish sites) as its first answer, which cannot be chosen, instead of an empty line. A time field fills its row on iPhone, as a date field does.',
      'A Gallery, a Content type List and a Repeater can give all their pictures one shape (Image shape: Square 1:1, Landscape 4:3, Wide 16:9 or Portrait 3:4). Each picture, and each card\'s image, is then cropped to that shape (object-fit: cover, around its focal point), so a row of portrait and landscape pictures lines up and card titles start at the same height. Original, the default, keeps each picture\'s own shape and adds nothing to the page.',
      'A Block menu (navigation_menu) whose "Collapse below" is not set chooses the width where its links fold into the menu button from how many there are: up to 3 links (and buttons) stay in a row from 768px, as on an iPad in portrait, 4 or 5 fold below 1024px as before, and 6 or more below 1280px. A width chosen in the block still applies. Before, every such menu folded below 1024px, so a header with three links showed the menu button on a tablet.',
    ],
  },
  {
    version: 32, core_version: '0.3.98', title: 'Page title styles and button spacing',
    changes: [
      'The Page title block of a Page template (template/page_title) takes a heading style (style_id), like a Heading block: the style\'s class goes on the title\'s heading element, so its size, spacing and colour apply. Before, a style chosen for a page title was saved but not applied.',
      'A Button block (core/button) in a column no longer adds its 1rem margins to the gap that already spaces the column\'s blocks, so a button last in a column no longer leaves 16px below it. The same holds in a container, grid cell or tab panel, and a button first or last among its siblings has no margin on that side.',
    ],
  },
  {
    version: 33, core_version: '0.3.101', title: 'Spacing after full-bleed bands, button styles in blocks, hero headings and header buttons',
    changes: [
      'A section without a background that follows a section framing a full-bleed band (a hero, a call to action, a feature row with a background or a full-width container, last in a section with vertical padding none) keeps its top padding. Before, two sections without a background in a row always shared one padding, so the text after a full-bleed hero touched the hero.',
      'Paragraphs, lists and quotes in the text of a Feature row, Hero, CTA, Media card, Icon box, Team member bio, Step card or Testimonial quote are spaced apart by the page\'s paragraph spacing (1em unless the page body sets one), as in a Text block. Before, they had no space between them and read as one paragraph.',
      'A Hero\'s heading takes the size, weight and line height of the site\'s heading style for its level (H1, or H2 with heading_level h2). Before, it was always the H1 size at weight 700 and line height 1.2, and never larger than 9% of the hero\'s width, so on a 390px phone a full-width hero heading was 31.5px whatever the H1 style said. A hero inside a column, grid cell, tab or container still scales its heading down with its width.',
      'A Post card (core/post_card, also each card of a Page list or a list of post cards) whose image_aspect and image_fit are not set shows its picture at 16:9 (landscape), cropped to fill (cover), with the focal point. Before, the defaults were the picture\'s own shape, shown whole (auto, contain), so one portrait picture made a row of cards uneven. A card that sets either value keeps it.',
      'A Block menu (navigation_menu) lays out the links and buttons of its desktop content side by side in a row, vertically centred, the links taking the free space and a button keeping the width of its label. Before, a button after the links sat below them. In the menu panel on small screens they stack as before.',
      'A Button block in a container or a Block menu keeps the width of its label instead of shrinking with the row, so a header button such as "Kontakta oss" no longer breaks onto two lines, mid-word, while the links beside it keep theirs. A label longer than the whole row still wraps between words; a full-width button fills its row as before.',
      'Buttons in Hero, Feature row and Media card blocks, and primary and secondary Button blocks, take the site\'s first button style and secondary button style when the block chooses no style of its own, so they match the rest of the site. A part style or a style chosen on the block still wins; the inverted buttons of a Call to action block keep their look.',
      'Headings whose font has no bold face show the weight the font has instead of a bold the browser fakes by smearing the letters. This applies only when the heading font was loaded without any weight of 600 or more.',
    ],
  },
  {
    version: 34, core_version: '0.3.102', title: 'Plain post cards without a hover box',
    changes: [
      'A plain Post card (core/post_card with appearance plain, the default, also each card of a Page list or a list of post cards) whose title links no longer gets a tinted background and a primary-coloured frame when it is hovered, tapped or has keyboard focus. Its title link is underlined instead, and a focused link keeps its own focus ring. Before, the frame hugged the card\'s text and the edge of its image, because a plain card has no padding, and looked broken. A card with appearance card, and a plain card that sets its own hover_background or hover_border_color, keeps the box. Nothing moves: the card keeps its size and its links their place.',
    ],
  },
  {
    version: 35, core_version: '0.3.104', title: 'Bot protection for forms',
    changes: [
      'A form asks the forms service for a short-lived, single-use ticket when a visitor starts filling it in, and sends it with the first step. A submission without one (a bot posting the form directly, or a browser without JavaScript) is still kept, but as spam: it is hidden from the inbox and sends no e-mail, webhook or conversion until an administrator releases it. A form sent within 3 seconds of the ticket waits until then before it is sent.',
      'A form runs a Cloudflare Turnstile check when the visitor starts filling it in: the site\'s own Turnstile widget when it has one, else the one the installation provides (Typeroll Cloud always does). The check is invisible unless Cloudflare asks the visitor to confirm, in a box above the submit button.',
      'The hidden anti-spam field is a text field moved out of view, hidden from screen readers and skipped by Tab, instead of an input with the hidden attribute that bots recognize. Nothing on the page moves.',
      'A form no longer computes a proof-of-work in the background.',
    ],
  },
  {
    version: 36, core_version: '0.3.129', title: 'Calmer card hover, fluid spacing and complete lists',
    changes: [
      'A linked post card no longer flashes a dark outline on hover: hover and taps tint its background and/or colour a border the card always has (transparent at rest), which its image never covers. The outline is only the keyboard focus ring, drawn outside the card in the hover colour, and no longer animates.',
      'Post cards have a hover_effect setting: automatic (as before: background and border on a card with a panel or hover colours, an underlined title on a plain card), none, underline, background or border.',
      'A clickable card (a container with a card link) underlines its link on hover and tap; the outline stays the keyboard focus ring.',
      'A post card\'s image_fit contain keeps the whole picture inside the image frame too, instead of being cropped to cover it.',
      'A post card without a title writes no empty heading.',
      'Post cards have a title_display setting: without_image leaves the title out of a card that shows an image (a logo list), and the image link is named by its alt text or the title.',
      'A post card\'s meta line wraps between the date and the author, never inside the date, and uses the site\'s small text size instead of a fixed 14px. Its buttons sit a little further from the text.',
      'A Swedish post card without a site date format writes the month in full ("3 april 2027" instead of "3 apr. 2027").',
      'The small text steps of the fluid type scale never shrink below 14px (sm) and 12px (xs) on large screens.',
      'Headings no longer hyphenate automatically: they break between words, or inside a word only when it is wider than its line.',
      'Button labels keep their words whole; a label wraps between words, never inside one.',
      'Running text (paragraphs, list items, quotes and captions) avoids a lone word on its last line (text-wrap: pretty).',
      'Section padding md, lg and xl follows the screen width: phones get less space, desktops keep it.',
      'Container padding steps follow the container\'s own width, so a narrow card gets less space than a wide band.',
      'Card padding follows the card\'s own width (12px on a narrow card, up to 24px), shared by post cards, testimonials, pricing plans and audio players through --card-padding.',
      'A grid keeps a minimum cell width (10rem, 12rem for containers, 14rem for cards), so it shows fewer, usable columns in a narrow column or on a phone.',
      'A split hero stacks while it is narrower than about 768px, measured by its own width, also inside a column, with a smaller gap between text and image.',
      'A button after text in a container keeps at least 16px from it, also when the container\'s gap is smaller.',
      'Blocks in a column are spaced like blocks in a section, so a heading has the same distance from the text before and after it in both.',
      'A navigation dropdown has side padding, so its links no longer touch its edge.',
      'Focus rings show after keyboard input only, not after a tap or click: the page marks the last input type on <html data-tr-input>.',
      'A site logo image asks for a file of its displayed width (sizes from its height and aspect ratio), loads first with high priority in the header and lazily in the footer, and never takes the page\'s leading image slot.',
      'A list grouped by a field (group_by) or with visitor filters takes its columns per screen width on every group. Before, the phone column count stayed on each group and won at every width, so a list set to one column on phones and three from tablets showed one column everywhere.',
      'A choice set per screen width that names a size, such as the Gap of a Grid, list or Container ({ mobile: "md", desktop: "lg" }), a Container\'s or Feature row\'s vertical and side padding, a Spacer\'s height or an Icon\'s size, applies at each width. Before, the phone value applied at every width; the pixel settings (gap_px and others) already worked per width.',
      'Part styles (part_styles) and custom CSS (style_overrides.custom_css) on blocks inside a custom block type built from blocks apply wherever the block type is shown, also through a global block. Before, they were saved but missing from the page\'s CSS.',
      'A custom block type built from one section, hero or full-width container spans the page like that block placed directly on the page. Before, its wrapper made it a narrow block in the page column with white space beside it. A custom block type in a Grid cell or a list in grid layout fills its cell, so its cards in a row are equally tall.',
      'A Heading block whose text is empty, for example bound to a field that is empty on this record, renders nothing. Before, it wrote an empty heading element.',
      'An Image block without a picture, for example bound to an empty field, renders nothing. Before, it wrote an <img> without a source, which browsers show as a broken image.',
      'A condition (Show if, and a site\'s own conditional block types) may write a value as a binding, {{props.logo}} or {{item.logo}}, and a site\'s conditional block type uses the default of its condition field. Before, such a condition was always false, so the blocks inside never showed.',
      'A hero\'s aspect ratio set per screen width shapes its image beside or above the text, as the phone value already did, and the whole hero only behind a full image. Before, a wider screen\'s ratio applied to the whole section, so a split hero was cut off or padded out.',
      'A grid list (List, Logo cloud) takes a minimum item width (min_item_width_px): a narrow column or screen shows fewer columns once items would be narrower. Without it the default for the item block applies as before.',
      'Navigation links take a row gap (row_gap_px) apart from the gap, for links that wrap onto more rows or stand in a column.',
      'A post card in a list of Pages shows the Page\'s publication date: the date field defaults to date_published. Before, it defaulted to published_at, which no Page has, so the date stayed empty unless the field was set.',
      'A list of Pages can show the records with any of several values of its filter field (filter_values) and, optionally, in the order of those values (order_by_filter_values), so one list can hold, for example, gold partners followed by silver partners.',
      'A list of related Pages or backlinks applies its own filter (filter_field with filter_value or filter_values), as a list of Pages does. Before, the filter was ignored.',
      'A list grouped by a choice field of its content type shows the groups in the order of the field\'s choices, values that are not choices after them. Before, groups were always alphabetical.',
      'A logo cloud can show the logos of the Pages of a content type (logo, name and link fields, with filter, sort and limit), leaves out logos without a picture, uses the name as alt text, can show its logos unlinked or set their links to nofollow or sponsored and a new tab, and can put every logo on an equal white tile. A logo without a link is no longer an empty link.',
    ],
  },
  {
    version: 37, core_version: '0.3.131', title: 'Shared stylesheets, steady embeds and sharper logos',
    changes: [
      'A stacked hero (centred, or a split hero shown above each other on a narrow screen or in a narrow column) keeps 1rem between its text and image instead of 2rem to 3rem, less than the space between blocks, so the next block no longer seems to belong to the hero\'s text. The hero\'s gap setting still applies.',
      'An embed keeps space while it loads: its Reserved height, or the height its iframe sets until the iframe is shown, so the page no longer jumps when a widget appears. Its new Fallback content is shown instead when the embed has not loaded a few seconds after it came into view, when its iframe has no allowed address, or when a script widget has drawn nothing; the embed comes back if it loads later. Without fallback content the block adds no script.',
      'The platform CSS every page shares (reset, theme, content well, the block styles and the site\'s styles) is published as content-hashed stylesheets in /_astro/ on the website\'s own address, cached for a year, instead of inline in every page. Each page\'s HTML is typically 70 to 100 KB smaller and later pages reuse the cached files; a block\'s own CSS, site and page CSS stay inline, and the cascade is unchanged.',
      'A site logo image in the header or footer also offers small copies of itself, 80, 160 and 240 px wide in WebP and AVIF, which Typeroll prepares for the image set as the site logo. A logo shown 40 to 60 px tall no longer downloads a copy 320 px or more wide; without these copies the logo is shown as before.',
      'A button style has colours for dark surfaces: on a section or container whose background is dark (white text reaches 4.5:1 on it), or that is set to a dark surface (surface_tone), a button uses the style\'s on_dark colours, or colours derived from its own that reach 4.5:1 and change visibly on hover. A light section or container inside a dark one uses the normal colours again, and a dark one inside that uses the dark colours again. Sections and containers with a background colour carry data-surface="light" or "dark". Heroes and calls to action do too: measured from their background colour (a call to action\'s is the primary colour when it sets none) under the hero\'s overlay, or dark over an image or background video when an even overlay is dark enough for white text; surface_tone sets it.',
      'A list of Pages can give each value of one of its fields a page of its own (category_field): /<list page>/<field>/<value>/, paginated like the list, in the list page\'s layout. The list links to these pages with plain links, so filtering works without JavaScript; lists without the setting are unchanged.',
      'Part styles reach the breadcrumbs, page author, site logo and featured image blocks. These blocks name their root element differently from their type (data-block="breadcrumbs" for page_breadcrumbs), so a part style chosen for them, site-wide or on one block, matched nothing; it now styles the part. A featured image\'s part styles never reach an Image block.',
      'A site can keep taxonomies: categories or tags with stable ids, names, addresses, headings, intros and SEO texts, kept once for the site and linked from a choice field of any number of content types. Each term gets an archive page at the taxonomy\'s address (archive_path, such as /topics/{term}/), generated by the list whose category_field names a linked field, showing every listed content type\'s Pages with the term, titled by the term\'s heading and showing its intro and the term\'s own blocks on its first page. A Page field list links a term to its archive page, and a menu item of type terms lists every term. Sites without a taxonomy are unchanged.',
      'A list of Pages can list several content types (content_types): their Pages are merged, sorted and paginated together, newest first by publication date unless the types share a default order or the list sets one. Lists of one content type are unchanged.',
      'A Tabs and links block (core/tabs) shows more than six choices: link choices (with a direct link, href) after the sixth are shown too, up to 24 choices in all, and wrap like the others. A tab with its own panel still has one of the six panels, so a seventh choice without a link is not shown; writes warn about it. Before, every choice after the sixth was left out without a warning.',
      'Numbered list and archive pages (/page/2/ and on) get a title of their own, such as "Sport – Page 2" in the site\'s language, and no meta description copied from the first page. A term archive page names itself as canonical address, and one with no Pages is noindex and left out of the sitemap.',
      'A Site logo can show its image and a text, such as a club crest with the club\'s name, in one link to the home page (mode "Image and text"): the text sits beside or below the image, with its own text style and space, and can be hidden on small screens while screen readers still read it. The image has empty alt text there, so the name is read once. Logos in the Image or Text mode are unchanged.',
    ],
  },
  {
    version: 38, core_version: '0.3.144', title: 'Lists that follow publications by themselves',
    changes: [
      'A list of records in a page template, header or footer that 50 pages or more share, such as "More news" below every article, no longer makes every one of those pages be built again when a record is published. The browser reads the current records from a small public file that each publication writes. The page holds the list as it was when the page was last built, for search engines and visitors without JavaScript, and is built again when a record it shows is unpublished or moves. This needs a site with a media host. Lists on fewer pages, and lists with pages, groups, categories, several content types or a carousel, work as before.',
    ],
  },
  {
    version: 39, core_version: '0.3.147', title: 'A line between cards stacked on a phone',
    changes: [
      'In a grid or list of plain Post cards with images, a thin line between the cards on a phone shows which text an image belongs to. The cards stand at least 2rem apart there, or as far apart as a Gap (px) says, with the line in the middle. Cards with a panel, border, shadow or card style, lists without images and wider screens are unchanged. Set mobile_dividers to none on the list to leave the line out.',
    ],
  },
  {
    version: 40, core_version: '0.3.156', title: 'Minified shared stylesheets and padding that follows a card',
    changes: [
      'The shared stylesheet files are minified, so they are smaller to download. They are still shared by all pages, and how a page looks is unchanged by that.',
      'A call to action shown as a card or in a narrow box, such as a grid cell or a column, uses the shared card padding (--card-padding) by its own width. From about 28rem its padding grows, and from about 50rem it has the roomy padding of a wide band as before. A call to action placed directly in the page, or in a section without side padding, is a band at every width and is unchanged.',
      'A container\'s padding steps follow its own width also when it is narrower than the box it sits in: limited by its width setting or maximum width, or beside other containers in a row that keeps on one line. Padding in pixels and style settings still win.',
    ],
  },
  {
    version: 41, core_version: '0.3.159', title: 'Form buttons follow the site\'s button style',
    changes: [
      'The submit button of a form takes the site\'s first style with the role Button, as the buttons of other blocks do since render version 33: shape, colours, text and hover. It also replaces --form-accent-color and --form-field-radius on the button. The fields and the Back button of a form in steps are unchanged, and so is a site without such a style.',
      'A named style can be chosen for the submit button on a Form block (part_styles.submit_button), or for every form with core/form.submit_button in the style\'s parts.',
    ],
  },
  {
    version: 42, core_version: '0.3.161', title: 'Image files that match the width in the HTML',
    changes: [
      'An <img> in HTML with a width in pixels and no sizes of its own loads a file for that width, at most the width of the screen. Before, it loaded a file for the general size (800 px on larger screens, the full width for the first image) or the page\'s image_sizes_default. A small picture downloads less and a large one is sharp.',
      'Only a width that the author wrote counts, not the file\'s own width that Typeroll adds. An <img> with sizes, a hand-written <picture> and the images of blocks are unchanged.',
    ],
  },
  {
    version: 43, core_version: '0.3.162', title: 'Space between the blocks in a flow container',
    changes: [
      'Blocks in a container with the layout Flow and the default content spacing stand apart by --block-gap-tight (0.75rem), as in an article. Before, they had no space between them, so a button touched the text above it and the next button. Sections, heroes and full-width containers that follow each other still touch.',
      'The container\'s Gap and Gap (px) apply with the layout Flow too. Before, they did nothing there. Choose Gap none to keep blocks flush.',
      'A container with the layout Flex, and one with the content spacing Article, are unchanged.',
    ],
  },
  {
    version: 44, core_version: '0.3.166', title: 'No image element without an image',
    changes: [
      'A hero, testimonial, team member, media card, feature row or author line without its picture has no <img> for it, and no empty box around it. Before, the page carried a hidden <img> without an address, which is invalid HTML.',
      'A feature row without a picture keeps its text across the whole row, as before.',
      'A logo without a picture, and a before and after comparison that lacks one of its two pictures, are not shown. The editor keeps them, so the picture can be chosen.',
    ],
  },
  {
    version: 45, core_version: '0.3.173', title: 'A form says when it could not be sent',
    changes: [
      'A form that cannot reach the service that receives it (no connection, a content blocker or network filter, or no answer within 10 seconds for the ticket and 30 seconds for the submission) says that the message was not sent and suggests checking the connection or a content blocker. A form is never sent without the ticket of the forms service: when the service refuses one (too many requests, or an error), the form says so and nothing is sent. Before, the visitor saw "Something went wrong", or a confirmation although the submission was kept as spam for lack of a ticket.',
      'When the spam check (Cloudflare Turnstile) asks the visitor to confirm and the visitor has pressed send, a note by the check says that it must be completed, the check is scrolled into view, and the form is sent by itself as soon as it is done, for at most five minutes. A check that runs by itself for more than three seconds says that it is running, and so does a send or a ticket request that takes that long ("Sending your message…"), so the button is never disabled without a word. Before, the form waited 30 seconds without a word and was then sent without the check\'s answer.',
      'A form of one step whose spam check cannot load or does not answer within 30 seconds is still sent without the check\'s answer and kept as spam, as before, so the answers are not lost. But the visitor no longer sees the confirmation or the thank-you page: the form stays, says that the check could not be completed and that the message is held for review, and can be sent again. A form of several steps is not sent at all in that case, so that nobody fills in the remaining steps of a submission that is already held. An error the check reports does not end the wait: Cloudflare may recover by itself.',
      'A form says that the service has a problem when it answers with a server error or an unreadable reply. When a visitor sends again after a submission that got no answer in time and the service says that it had arrived, the form shows the confirmation instead of sending a second time. The form and what the visitor typed stay in every case.',
      'The page reports such a failure to the forms service, at once when it can and otherwise with its next visit to a form: the form, the step that failed, the kind of failure, an HTTP status or Turnstile error code, the render version and when it happened. One attempt gives one report. It carries no answers. Until it is delivered the report is kept in the browser\'s local storage, at most five entries for seven days. The form\'s page in the portal counts these reports. A form that posts to an app\'s endpoint reports nothing and keeps its one text.',
      'A site whose language is Dutch (nl, nl-NL, nl-BE) gets the form\'s built-in texts in Dutch: buttons, validation messages, errors and the texts above. Before, every language but Swedish read English.',
    ],
  },
  {
    version: 46, core_version: '0.3.180', title: 'Form texts in German, French and Spanish',
    changes: [
      'A site whose language is German (de, de-AT, de-CH), French (fr, fr-CA, fr-BE) or Spanish (es, es-MX, es-AR) gets the form\'s built-in texts in that language: buttons, the step counter, the Yes and No answers, validation messages, errors and the texts shown when a form could not be sent. Before, such a site\'s form read English. Texts written on the form itself, such as its own button text, success message and error messages, are unchanged, and so are forms on sites in English, Swedish, Dutch or any other language.',
    ],
  },
];

/** Render version from which a German, French or Spanish site's published form reads its language (renderedFormLanguage in form-fields.ts). Dutch came with 45. */
export const FORM_LANGUAGES_DE_FR_ES_RENDER_VERSION = 46;

/** Render version from which a form tells the visitor why it could not be sent and reports the failure (forms-runtime.ts FORMS_RUNTIME_JS_V45, render-form.ts). */
export const FORM_DELIVERY_FAILURE_RENDER_VERSION = 45;

/**
 * Render version from which a block without its picture has no <img> for it: the element and a wrapper that
 * exists only for it are left out (tier1-blocks.ts), and a logo or comparison without its pictures is not shown
 * (render-blocks.ts).
 */
export const IMAGELESS_MARKUP_RENDER_VERSION = 44;

/** Render version from which an <img>'s own width in pixels gives its `sizes` when it has none (seo-transform.ts). */
export const AUTHOR_WIDTH_SIZES_RENDER_VERSION = 42;
/** On a block's image: its `width` is the file's own, so it says nothing about the page. The SEO transform removes it. */
export const FILE_WIDTH_MARKER = 'data-tr-file-width';

/** Render version from which a form's submit button is a part of core/form and takes the site's button style (block-parts.ts). */
export const FORM_BUTTON_STYLE_RENDER_VERSION = 41;

/** Render version from which stacked plain post cards with images have a line between them on a phone (BLOCK_TYPE_DEFAULTS_V39 in block-defaults.ts). */
export const MOBILE_DIVIDERS_RENDER_VERSION = 39;

/** Render version from which lists in shared templates, headers and footers are read by the browser and do not rebuild their pages (live-list.ts shareRecordLists). */
export const DYNAMIC_TEMPLATE_LISTS_RENDER_VERSION = 38;

/** Render version from which shared platform CSS is published as content-hashed stylesheets in /_astro/ instead of inline (shared-stylesheets.ts). */
export const SHARED_STYLESHEETS_RENDER_VERSION = 37;

/** Render version from which core/embed keeps a reserved height while loading and can show fallback content (embed-fallback.ts). */
export const EMBED_FALLBACK_RENDER_VERSION = 37;

/** Render version from which a stacked hero keeps 1rem between text and image by default (BLOCK_TYPE_DEFAULTS_V37 in block-defaults.ts). */
export const STACKED_HERO_GAP_RENDER_VERSION = 37;

/** Render version from which button styles use their dark-surface colours (on_dark, or derived) inside a section or container with a dark surface, marked data-surface (site-styles.ts, render-blocks.ts). */
export const BUTTON_SURFACE_COLORS_RENDER_VERSION = 37;

/** Render version from which a list of Pages can generate a static page per value of one field (category_field) and link to them (category-pages.ts, render-blocks.ts, site-template routes.ts). */
export const CATEGORY_PAGES_RENDER_VERSION = 37;

/** Render version from which part styles of template types whose root is not data-block="<name>" select their real root (PART_SCOPE_ROOTS in block-parts.ts). */
export const PART_SCOPE_ROOTS_RENDER_VERSION = 37;

/** Render version from which a paginated list inside a composed block type gets its numbered pages (/page/N/), planned with the instance's props and show-if conditions as rendered (findPaginatedListing in render-blocks.ts). */
export const COMPOSED_LIST_PAGES_RENDER_VERSION = 37;

/** Render version from which a list of Pages can show several content types together (`content_types`), merged, sorted and paginated as one list (page-source.ts, render-blocks.ts). */
export const MULTI_TYPE_LIST_RENDER_VERSION = 37;

/** Render version from which a numbered archive page (/page/N/) gets its own title ("… – Page 2") and no meta description, and an empty term archive is noindex and left out of the sitemap (archive-seo.ts, SEOHead.astro, site-template routes.ts). */
export const ARCHIVE_PAGE_SEO_RENDER_VERSION = 37;

/** Render version from which a choice field's taxonomy renders: term archive pages at archive_path with the term's heading, intro and SEO texts, term links in field lists and `terms` menu items (taxonomy-terms.ts). */
export const TAXONOMY_RENDER_VERSION = 37;

/** Render version from which core/tabs shows link choices (`href`) after the sixth, up to TABS_MAX_CHOICES (tabs.ts). */
export const TABS_LINK_CHOICES_RENDER_VERSION = 37;

/** Render version from which template/site_logo can show its image and a text in one home link (mode image_and_text; site-logo.ts, render-blocks.ts). */
export const SITE_LOGO_IMAGE_AND_TEXT_RENDER_VERSION = 37;

/** Render version from which a site logo image lists its logo variants, 80, 160 and 240 px wide, in its srcset (render-blocks.ts, seo-transform.ts). */
export const LOGO_VARIANTS_RENDER_VERSION = 37;

/**
 * Attribute on a site logo image (render version 37): the SEO transform may
 * add the image's prepared logo variants to its srcset, and removes it.
 */
export const SITE_LOGO_VARIANTS_ATTRIBUTE = 'data-tr-logo-variants';

/** Render version from which a Heading block whose text is empty (an unset field it is bound to) renders nothing instead of an empty heading element (render-blocks.ts). */
export const EMPTY_HEADING_HIDDEN_RENDER_VERSION = 36;

/** Render version from which an Image block without a picture (an empty field it is bound to) renders nothing instead of an <img> without a source (render-blocks.ts). */
export const EMPTY_IMAGE_HIDDEN_RENDER_VERSION = 36;

/**
 * Render version from which a condition (core/show_if, template/show_if and
 * custom conditional block types) may write its values as bindings
 * (`{{props.logo}}`, `{{item.logo}}`), and a custom conditional block type's
 * default condition applies. Before, a braced condition and an unset one were
 * always false, so the blocks inside never showed (render-blocks.ts).
 */
export const CONDITION_BINDINGS_RENDER_VERSION = 36;

/**
 * Render version from which a custom (composed) block type built from one
 * section, hero or full-width container spans the page like that block, and
 * one in a grid cell fills the cell, so its card is as tall as the others in
 * the row (render-blocks.ts renderComposedBlock, COMPOSED_BLOCK_CSS_V36).
 */
export const COMPOSED_BLOCK_LAYOUT_RENDER_VERSION = 36;

/**
 * Render version from which a page's CSS includes the custom CSS
 * (`style_overrides.custom_css`) and the part styles (`part_styles`) of the
 * blocks inside the custom (composed) block types it uses. Before, only the
 * blocks of the page itself and its global blocks were read, so such styles
 * were saved and shown nowhere (render-blocks.ts, collectBlockAssets).
 */
export const COMPOSITION_STYLES_RENDER_VERSION = 36;

/**
 * Render version from which a choice setting set per screen width (a grid's,
 * list's or container's gap, a container's padding, a spacer's height) takes
 * effect at each width. Its CSS reads the value from a data attribute, which
 * holds only the phone value, so the per-width value never applied; the
 * instance layer now repeats the declarations of the chosen value for each
 * width (render-blocks.ts, compileResponsiveData).
 */
export const RESPONSIVE_CHOICE_RENDER_VERSION = 36;

/**
 * Render version from which every root of a grouped or filtered list (one per
 * group, inside the list's filter wrapper) takes the list's responsive column
 * count and other per-breakpoint values. Before, only the first element got
 * them, so the mobile value stayed inline on each list and won at every width
 * (render-blocks.ts, repeater branch).
 */
export const REPEATER_RESPONSIVE_ROOTS_RENDER_VERSION = 36;

/**
 * Render version where a hero's aspect ratio set per screen width shapes its
 * image beside or above the text (and the whole hero only behind a full
 * image), as the phone value has since HERO_IMAGE_ASPECT_RENDER_VERSION.
 * Before, a wider screen's ratio applied to the whole section.
 */
export const HERO_RESPONSIVE_ASPECT_RENDER_VERSION = 36;

/**
 * Render version where a grid list (core/repeater, core/logo_cloud) takes
 * its own minimum item width, `min_item_width_px`, instead of the default
 * for its item block.
 */
export const LIST_MIN_ITEM_WIDTH_RENDER_VERSION = 36;

/**
 * Render version where a list of navigation links takes a row gap of its
 * own, `row_gap_px`, apart from `gap_px`.
 */
export const NAVIGATION_ROW_GAP_RENDER_VERSION = 36;

/**
 * Render version where a post card's `date_field` defaults to
 * `date_published`, the field that holds a Page's publication date, and an
 * item without the selected field gives the date under the other name
 * (`date_published` or `published_at`). Before, the default `published_at`
 * matched no Page, so a card in a list of Pages showed no date.
 */
export const POST_CARD_DATE_FIELD_RENDER_VERSION = 36;

/**
 * Render version where a list of Pages filters on several values of its
 * filter field (`filter_values`, any of them) and can order its Pages by
 * those values (`order_by_filter_values`).
 */
export const LIST_FILTER_VALUES_RENDER_VERSION = 36;

/**
 * Render version where a list of related Pages or backlinks applies its own
 * `filter_field` with `filter_value` or `filter_values`, as a list of Pages
 * does. Before, the filter was ignored.
 */
export const REFERENCE_LIST_FILTER_RENDER_VERSION = 36;

/**
 * Render version where a list grouped by a choice field of its content type
 * shows the groups in the order of the field's choices (other values follow,
 * alphabetically). Before, groups were always alphabetical.
 */
export const GROUP_CHOICE_ORDER_RENDER_VERSION = 36;

/**
 * Render version where a logo cloud (a list of core/logo_item) can list the
 * Pages of a content type (logo, name and link fields), skips logos without
 * a picture, takes the name as alt text, sets its links' rel and new tab or
 * leaves logos unlinked, and can show every logo on an equal white tile
 * (`display: "tiles"`). A logo without a link renders without an empty link.
 */
export const LOGO_CLOUD_SOURCES_RENDER_VERSION = 36;

/**
 * Render version from which a post card's hover and taps tint its background
 * or colour its border instead of animating an outline, its keyboard focus
 * ring sits outside the card at rest colour, `hover_effect` chooses the
 * feedback, and a clickable card in a grid underlines its link on hover
 * (tier1-blocks.ts, block-defaults.ts).
 */
export const CARD_HOVER_RENDER_VERSION = 36;

/** Render version from which a post card's image_fit contain also applies to an image inside its frame (tier1-blocks.ts). */
export const POST_CARD_CONTAIN_RENDER_VERSION = 36;

/** Render version from which a post card without a title writes no heading (tier1-blocks.ts, render-blocks.ts). */
export const EMPTY_CARD_TITLE_RENDER_VERSION = 36;

/** Render version from which a post card's title_display can leave the title out when the card shows an image (render-blocks.ts). */
export const CARD_TITLE_DISPLAY_RENDER_VERSION = 36;

/** Render version from which a post card's meta line wraps between its items, follows the small text size and its actions sit further from the text (tier1-blocks.ts). */
export const CARD_TEXT_RENDER_VERSION = 36;

/** Render version from which a Swedish card or page date without a site date format spells out the month ("3 april 2027", render-blocks.ts). */
export const LONG_MONTH_DATE_RENDER_VERSION = 36;

/** Render version from which the xs and sm type steps never shrink below 12px and 14px on larger screens (design-tokens.ts). */
export const SMALL_TEXT_FLOOR_RENDER_VERSION = 36;

/** Render version from which headings break only between words, or inside a word that is wider than its line, without automatic hyphens (fonts.ts, block-defaults.ts). */
export const HEADING_WRAP_RENDER_VERSION = 36;

/**
 * Render version from which spacing, wrapping and stacking defaults follow
 * the screen or the block's own width: fluid section and container steps, a
 * shared card padding, grid cells with a minimum card width, heroes that stack
 * by their width, buttons that keep words whole and keep space from text,
 * columns spaced like sections and body text without lone last words
 * (BLOCK_DEFAULTS_V36_CSS and BLOCK_TYPE_DEFAULTS_V36 in block-defaults.ts,
 * contentWellCss).
 */
export const SPACING_DEFAULTS_RENDER_VERSION = 36;

/** Render version from which focus rings show after keyboard input only, not after a tap or click (input-modality.ts, contentWellCss). */
export const KEYBOARD_FOCUS_RING_RENDER_VERSION = 36;

/** Render version from which a site logo image asks for a file of its displayed width and loads first in the header, last in the footer (render-blocks.ts, seo-transform.ts). */
export const SITE_LOGO_SIZES_RENDER_VERSION = 36;

/**
 * Attribute on a site logo image (render version 36) with the CSS height in
 * px it is shown at. The SEO transform turns it into `sizes` and removes it.
 */
export const SITE_LOGO_HEIGHT_ATTRIBUTE = 'data-tr-logo-height';

/**
 * Render version from which a form fetches a per-page-view ticket, runs
 * Turnstile (the site's widget or the installation's) and renders a
 * CSS-hidden honeypot text field instead of a hidden input (render-form.ts,
 * forms-runtime.ts).
 */
export const FORM_BOT_PROTECTION_RENDER_VERSION = 35;

/**
 * Render version from which a plain post card shows its hover, tap and focus
 * feedback on the title link instead of a box around the card. Appearance
 * card and authored hover colours keep the box (data-hover-box, tier1-blocks.ts).
 */
export const PLAIN_CARD_HOVER_RENDER_VERSION = 34;

/** Render version from which a plain section after a section that ends with a full-bleed band keeps its top padding (content-well.ts). */
export const SECTION_AFTER_BAND_RENDER_VERSION = 33;

/** Render version from which paragraphs, lists and quotes in a component's rich text are spaced apart (BLOCKS_RUNTIME_CSS_V33 in render-blocks.ts). */
export const COMPONENT_TEXT_SPACING_RENDER_VERSION = 33;

/** Render version from which a hero heading follows the heading role of its level, uncapped in a full-width hero (tier1-blocks.ts). */
export const HERO_HEADING_ROLE_RENDER_VERSION = 33;

/** Render version from which a post card's image_aspect defaults to landscape and image_fit to cover (versioned_default, tier1-blocks.ts). */
export const POST_CARD_IMAGE_DEFAULTS_RENDER_VERSION = 33;

/** Render version from which a Block menu's desktop content is a row of links and buttons (navigation-menu.ts). */
export const MENU_ROW_RENDER_VERSION = 33;

/** Render version from which a button in a container or menu row keeps the width of its label (core-blocks.ts). */
export const BUTTON_IN_ROW_RENDER_VERSION = 33;

/** Render version from which block buttons take the site's first button and secondary button styles by default (`default_role` on block parts, block-parts.ts). */
export const BUTTON_ROLE_DEFAULT_RENDER_VERSION = 33;

/** Render version from which headings never get a synthesized bold when the heading font has no bold face (headingWeightSynthesisCss in fonts.ts). */
export const HEADING_SYNTHESIS_RENDER_VERSION = 33;

/** Render version from which template/page_title applies its heading style (style_id). */
export const PAGE_TITLE_STYLE_RENDER_VERSION = 32;

/** Render version from which a split or centered hero's aspect ratio shapes its image, not the whole hero (tier1-blocks.ts). */
export const HERO_IMAGE_ASPECT_RENDER_VERSION = 31;

/** Render version from which a before-and-after picture published in a <picture> fills its pane (story-blocks.ts). */
export const BEFORE_AFTER_PICTURE_RENDER_VERSION = 31;

/** Render version from which a testimonial's role and company are separated only when both are set (tier1-blocks.ts). */
export const TESTIMONIAL_SEPARATOR_RENDER_VERSION = 31;

/** Render version from which a video file without a poster preloads its metadata, so its first frame shows (block-media.ts). */
export const VIDEO_FIRST_FRAME_RENDER_VERSION = 31;

/** Render version from which an audio block without a file and an empty list block take no space (story-blocks.ts, repeater-blocks.ts). */
export const EMPTY_BLOCKS_HIDDEN_RENDER_VERSION = 31;

/** Render version from which a block placed directly in the page keeps the gutter outside its box, and blocks after a plain narrow section keep its width (content-well.ts). */
export const PAGE_BLOCK_WIDTH_RENDER_VERSION = 31;

/** Render version from which an empty half of Two columns takes no space and the other half fills the row (core-blocks.ts). */
export const EMPTY_COLUMN_HIDDEN_RENDER_VERSION = 31;

/** Render version from which an Image block (and a Gallery picture) with empty alt text takes the media library's alt text (render-blocks.ts, seo-transform.ts). */
export const LIBRARY_ALT_RENDER_VERSION = 31;
/** The attribute that marks such an image until the SEO transform has given it the library's alt text and removed it. */
export const LIBRARY_ALT_MARKER = 'data-tr-library-alt';

/** Render version from which a form/select drops the browser's own drawing, so it is as tall as a text field (FORM_SELECT_CSS_V31 in form-blocks.ts). */
export const FORM_SELECT_HEIGHT_RENDER_VERSION = 31;

/** Render version from which a select without a placeholder shows "Choose…" ("Välj…") in the page language as its first answer instead of an empty one (render-form.ts). */
export const SELECT_DEFAULT_PLACEHOLDER_RENDER_VERSION = 31;

/** Render version from which a consent checkbox is 24px with a 44px tap row, and a field focused by validation keeps its label in view (FORM_FIELD_TOUCH_CSS_V31 in form-blocks.ts). */
export const FORM_FIELD_TOUCH_RENDER_VERSION = 31;

/** Render version from which a menu's auto_add_pages adds ordinary Pages only, not content type records (menus.ts resolveMenu). */
export const MENU_AUTO_ADD_PAGES_ONLY_RENDER_VERSION = 31;

/** Render version from which a Video block's source follows its address: a video file plays in the browser, a YouTube or Vimeo address embeds (block-media.ts videoSource). */
export const VIDEO_SOURCE_FROM_ADDRESS_RENDER_VERSION = 31;

/** Render version from which a list's image_shape crops its pictures to one shape; Original adds nothing (image-shape.ts). */
export const IMAGE_SHAPE_RENDER_VERSION = 31;

/** Render version from which a Block menu without a chosen collapse width picks one from its number of links (navigation-menu.ts). */
export const MENU_COLLAPSE_BY_ITEMS_RENDER_VERSION = 31;

/** Render version from which a click-to-load video's button is named in the page language (block-media.ts). */
export const LOCALIZED_VIDEO_FACADE_RENDER_VERSION = 30;

/** Render version from which a click-to-load video's focus ring is two-tone, so it shows on light and dark pages (tier1-blocks.ts). */
export const VIDEO_FACADE_FOCUS_RENDER_VERSION = 30;

/** Render version from which a form/select shows its placeholder as a first, unselectable answer (render-blocks.ts). */
export const SELECT_PLACEHOLDER_RENDER_VERSION = 30;

/** Render version from which inactive scroll steps keep WCAG AA contrast (story-blocks.ts). Apps can read it from `<html data-tr-render>`. */
export const READABLE_DIMMING_RENDER_VERSION = 29;

/** Render version from which a scroll film's video, still found a screen ahead, starts downloading only after the page has loaded (story-blocks.ts). */
export const DEFERRED_FILM_VIDEO_RENDER_VERSION = 29;

/** Render version from which decorative autoplaying video and animation pause off-screen and respect reduced motion. */
export const ACCESSIBLE_MOTION_RENDER_VERSION = 29;

/** Render version from which dimmed, secondary and translucent-panel text keeps WCAG 2 AA contrast, and carousel dots, arrows, toggle tracks and dividers that convey information keep 3:1. */
export const READABLE_TEXT_RENDER_VERSION = 29;

/** Render version from which a style's own CSS overrides the style's text size (site-styles.ts). */
export const STYLE_CSS_SIZE_RENDER_VERSION = 28;

/** Render version from which headings hyphenate long words in the page language (HEADING_HYPHENS_CSS in fonts.ts). */
export const HEADING_HYPHENS_RENDER_VERSION = 28;

/** Render version from which the standard H1 and H2 styles have line height 1.2 instead of tight (standardStylesFor in site-styles.ts). */
export const HEADING_LEADING_RENDER_VERSION = 28;

/** Render version from which a background video can play its sound, with a mute button and a volume slider (background_video_sound; block-effects.ts, block-media.ts). */
export const BACKGROUND_VIDEO_SOUND_RENDER_VERSION = 27;

/** Render version from which a background video has a pause button only when background_video_pause is on (block-effects.ts, block-media.ts). */
export const BACKGROUND_VIDEO_PAUSE_OPTIONAL_RENDER_VERSION = 27;

/** Render version from which a card in a grid with one link destination is clickable everywhere (clickable-cards.ts). */
export const CLICKABLE_CARDS_RENDER_VERSION = 26;

/** Render version from which the before/after stage follows the pointer and its knob is a 44px touch target (story-blocks.ts). */
export const BEFORE_AFTER_POINTER_RENDER_VERSION = 26;

/** Render version from which a timeline can fill in on scroll and number its markers (story-blocks.ts). */
export const TIMELINE_PROGRESS_RENDER_VERSION = 26;

/** Render version from which a scroll film's captions can be large headlines and dark text (story-blocks.ts). */
export const SCROLL_FILM_CAPTIONS_RENDER_VERSION = 26;

/** Render version from which a section with its own text colour marks it (data-text-color) and key figures follow it (core-blocks.ts, story-blocks.ts). */
export const SECTION_TEXT_COLOR_RENDER_VERSION = 26;

/** Render version from which background images use their AVIF/WebP variants. */
export const BACKGROUND_VARIANTS_RENDER_VERSION = 25;

/** Render version from which containers, images and post cards can zoom their image on hover. */
export const HOVER_ZOOM_RENDER_VERSION = 25;

/** Render version from which a block's own font_size_px wins over its style's size. */
export const OWN_TEXT_SIZE_RENDER_VERSION = 25;

/** Render version from which `core/navigation_links.link_align` aligns links and the group label. */
export const NAVIGATION_LINK_ALIGN_RENDER_VERSION = 24;

/** Render version from which the root of a site template block type carries `data-block="<name>"` (block-css-scope.ts). */
export const BLOCK_ROOT_NAME_RENDER_VERSION = 23;

/** Render version from which a site's own palette colours become `--color-<key>` and colour fields accept their names. */
export const OWN_PALETTE_RENDER_VERSION = 23;

/** Render version from which a field's tokens resolve among other text. */
export const INLINE_BINDINGS_RENDER_VERSION = 23;

/** Render version from which an action label (same destination as the title) keeps a Post card's whole-card link. */
export const WHOLE_CARD_ACTION_RENDER_VERSION = 22;

/** Render version from which the featured image reads `<image field>_alt` by default. */
export const FEATURED_IMAGE_ALT_RENDER_VERSION = 21;

/**
 * Render version from which a call to action in a card or narrow box has the
 * shared card padding, and a container's padding steps read its own width when
 * it is narrower than the box it sits in (BLOCK_TYPE_DEFAULTS_V40 in block-defaults.ts).
 */
export const CARD_WIDTH_PADDING_RENDER_VERSION = 40;

/** Render version from which blocks in a flow container have space between them and its Gap applies (BLOCK_TYPE_DEFAULTS_V43 in block-defaults.ts). */
export const FLOW_CONTAINER_GAP_RENDER_VERSION = 43;

/** Render version from which the shared stylesheet files are minified (shared-stylesheets.ts). */
export const MINIFIED_STYLESHEETS_RENDER_VERSION = 40;

export const LATEST_RENDER_VERSION = RENDER_VERSIONS[RENDER_VERSIONS.length - 1].version;

/** Version for sites whose settings predate render versions. */
export const BASELINE_RENDER_VERSION = 1;

export function isRenderVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= LATEST_RENDER_VERSION;
}

/** The version a site renders with. Missing or unknown values fall back to the baseline. */
export function resolveRenderVersion(value: unknown): number {
  return isRenderVersion(value) ? value : BASELINE_RENDER_VERSION;
}

/**
 * A field's default at a render version: its `versioned_default` for that
 * version when it has one, else its `default`. An unknown version (null, as
 * in an editor without a site) counts as the latest.
 */
export function fieldDefaultAt(
  field: Pick<import('./types.js').FieldDefinition, 'default' | 'versioned_default'>,
  renderVersion: number | null | undefined,
): unknown {
  const versioned = field.versioned_default;
  if (!versioned) return field.default;
  const version = renderVersion == null ? LATEST_RENDER_VERSION : renderVersion;
  return version >= versioned.render_version ? versioned.from : versioned.before;
}

/** Versions newer than `current`, oldest first: what an upgrade would change. */
export function renderVersionsAfter(current: number): RenderVersionInfo[] {
  return RENDER_VERSIONS.filter(info => info.version > current);
}

export interface RenderVersionStatus {
  version: number;
  latest: number;
  /** What upgrading to the latest version would change, oldest first. */
  upgrades: RenderVersionInfo[];
}

export function renderVersionStatus(stored: unknown): RenderVersionStatus {
  const version = resolveRenderVersion(stored);
  return { version, latest: LATEST_RENDER_VERSION, upgrades: renderVersionsAfter(version) };
}

/** The template and styles a block type renders with at a render version. */
export function blockOutputForVersion(
  blockType: Pick<import('./types.js').BlockType, 'template' | 'styles' | 'render_versions'> & { script?: string },
  version: number | undefined,
): { template: string; styles: string; script: string } {
  const resolved = resolveRenderVersion(version);
  let template = blockType.template ?? '';
  let styles = blockType.styles ?? '';
  // A script added in a later version must not reach older sites either: it
  // also adds the runtime hook (data-block-type) to every instance.
  let script = blockType.script ?? '';
  const entries = [...(blockType.render_versions ?? [])].sort((a, b) => a.from - b.from);
  for (const entry of entries) {
    if (entry.from > resolved) break;
    if (entry.template !== undefined) template = entry.template;
    if (entry.styles !== undefined) styles = entry.styles;
    if (entry.script !== undefined) script = entry.script;
  }
  return { template, styles, script };
}
