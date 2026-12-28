// English for the words the block type builder writes itself (lib/block-type-builder.ts): the names of bindings,
// the CSS hints and the markup suggestions. The catalogs hold the same keys in every language; a test keeps this
// table equal to the English catalog.
export const BLOCK_TYPE_BUILDER_ENGLISH = {
  "content.block_types.builder.item": "Item",
  "content.block_types.builder.bind.address": "{field} (address)",
  "content.block_types.builder.bind.opens_new_tab": "{field} (opens in a new tab)",
  "content.block_types.builder.bind.new_tab": "{field} (new tab)",
  "content.block_types.builder.bind.missing": "{field} (missing field)",
  "content.block_types.builder.css.class_on": "Class on {block}",
  "content.block_types.builder.css.every_block": "Every {block} block inside",
  "content.block_types.builder.css.class_in_markup": "Class in the markup",
  "content.block_types.builder.completion.svg": "{field} as SVG (raw)",
  "content.block_types.builder.completion.html": "{field} as HTML (raw)",
  "content.block_types.builder.completion.each": "Repeat for each {field} item",
  "content.block_types.builder.completion.link": "Wrap in a link to {field}",
  "content.block_types.builder.completion.when_set": "Shown when {field} is set",
  "content.block_types.builder.completion.when_empty": "Shown when {field} is empty",
  "content.block_types.builder.completion.loop_value": "Loop value",
  "content.block_types.builder.completion.close": "Close the open section",
  "content.block_types.builder.completion.children": "Child blocks (container types)",
  "content.block_types.builder.completion.page_site": "From the page or Site",
} as const;
