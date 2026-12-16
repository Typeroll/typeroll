// Search engine signals of generated archive pages (render version 37).
//
// A numbered page of a list (`/news/page/2/`, `/topics/sport/page/2/`) is a
// separate address with the same heading and description as page 1. From
// render version 37 its <title> names the page number ("Sport – Page 2", in
// the page's language) and it has no meta description: only page 1 carries
// the description, so search engines do not see duplicates. A term archive
// whose term no Page has yet is noindex and left out of the sitemap until it
// has Pages. Design: docs/plans/taxonomies.md ("Search engines").
import { ARCHIVE_PAGE_SEO_RENDER_VERSION, resolveRenderVersion } from './render-version.js';
import { uiLanguage, type UiLanguage } from './ui-text.js';

/** "Page {n}" in each interface language; other languages use English. */
const PAGE_N: Record<UiLanguage, string> = {
  en: 'Page {n}', sv: 'Sida {n}', nb: 'Side {n}', da: 'Side {n}', de: 'Seite {n}', nl: 'Pagina {n}', fi: 'Sivu {n}', fr: 'Page {n}',
  pl: 'Strona {n}', it: 'Pagina {n}', es: 'Página {n}', pt: 'Página {n}', ru: 'Страница {n}', uk: 'Сторінка {n}', cs: 'Strana {n}',
  sk: 'Strana {n}', hu: '{n}. oldal', ro: 'Pagina {n}', bg: 'Страница {n}', hr: 'Stranica {n}', sr: 'Страница {n}', bs: 'Stranica {n}',
  sl: 'Stran {n}', mk: 'Страница {n}', sq: 'Faqja {n}', el: 'Σελίδα {n}', lt: 'Puslapis {n}', lv: '{n}. lapa', et: 'Lehekülg {n}',
  is: 'Síða {n}', tr: 'Sayfa {n}', az: 'Səhifə {n}', kk: '{n}-бет', ka: 'გვერდი {n}', ar: 'الصفحة {n}', he: 'עמוד {n}', fa: 'صفحه {n}',
  ur: 'صفحہ {n}', hi: 'पृष्ठ {n}', bn: 'পৃষ্ঠা {n}', ta: 'பக்கம் {n}', th: 'หน้า {n}', vi: 'Trang {n}', id: 'Halaman {n}', ms: 'Halaman {n}',
  ja: '{n}ページ', ko: '{n}페이지', zh: '第 {n} 页', 'zh-Hant': '第 {n} 頁', ca: 'Pàgina {n}',
};

/** Whether numbered archive pages get their own title and no description, and empty term archives are noindex. */
export function rendersArchivePageSeo(renderVersion: unknown): boolean {
  return resolveRenderVersion(renderVersion) >= ARCHIVE_PAGE_SEO_RENDER_VERSION;
}

/** "Page 2" in the page's language. */
export function archivePageLabel(page: number, language: unknown): string {
  return PAGE_N[uiLanguage(language)].replace('{n}', String(page));
}

/**
 * The title of a numbered archive page: the page's title with " – Page N"
 * (page 1 and earlier render versions keep the title as it is). A site's
 * SEO suffix comes after it, as on every page.
 */
export function archivePageTitle(title: string, page: number | undefined, language: unknown, renderVersion: unknown): string {
  if (!page || page < 2 || !rendersArchivePageSeo(renderVersion)) return title;
  return `${title} – ${archivePageLabel(page, language)}`;
}
