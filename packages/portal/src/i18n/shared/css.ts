// English for the css words, shared across areas so a model or page script does not bundle a whole
// catalog. The catalogs hold the same keys in every language; a test keeps this table equal to the English catalog.
export const CSS_ENGLISH = {
  "content.shared.css.error_line": "Error, line {line}:",
  "content.shared.css.warning_line": "Warning, line {line}:",
  "content.shared.css.insert": "Insert a selector:",
  "content.shared.css.saving": "Saving…",
  "content.shared.css.save": "Save CSS",
  "content.shared.css.saved": "Saved",
  // What the shared CSS check (checkCustomCss) finds, as it writes it: the editor says a problem from these.
  "content.shared.css.problem.style_end": "\"</style\" would end the stylesheet early. Remove it.",
  "content.shared.css.problem.expression": "CSS expression() is not allowed.",
  "content.shared.css.problem.javascript_url": "javascript: URLs are not allowed in CSS.",
  "content.shared.css.problem.script_binding": "Script bindings (-moz-binding, behavior) are not allowed.",
  "content.shared.css.problem.comment_open": "A comment is not closed with */.",
  "content.shared.css.problem.string_open": "A quoted string is not closed on the same line.",
  "content.shared.css.problem.platform_selector": "\"{slice}\" targets platform markup that can change between render versions. Use a named style class (s-…) or a CSS class set on the block instead.",
  "content.shared.css.problem.no_selector": "A rule has no selector before \"{\".",
  "content.shared.css.problem.unmatched_close": "There is a \"}\" without a matching \"{\".",
  "content.shared.css.problem.import": "@import delays the page while another stylesheet loads. Choose web fonts in site settings instead.",
  "content.shared.css.problem.outside_rule": "\"{slice}\" is outside any rule. Put declarations inside a selector's { }.",
  "content.shared.css.problem.unclosed_brace": "A \"{\" is not closed with \"}\".",
  "content.shared.css.problem.incomplete": "\"{slice}\" is incomplete: a selector needs { declarations }.",
  "content.shared.css.problem.too_long": "Custom CSS is limited to {max} characters.",
} as const;
