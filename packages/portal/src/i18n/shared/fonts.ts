// English for the fonts words, shared across areas so a model or page script does not bundle a whole
// catalog. The catalogs hold the same keys in every language; a test keeps this table equal to the English catalog.
export const FONTS_ENGLISH = {
  "site.shared.fonts.service_required": "Enter an Adobe Fonts web project ID or a stylesheet URL.",
  "site.shared.fonts.kit_invalid": "An Adobe Fonts web project ID has 5–12 lowercase letters and digits.",
  "site.shared.fonts.url_unsupported": "Use a stylesheet from https://fonts.bunny.net/css or https://api.fontshare.com/v2/css, or an Adobe Fonts web project ID.",
  "site.shared.fonts.kit_example": "An Adobe Fonts web project ID has 5–12 lowercase letters and digits, such as abc1def.",
} as const;
