// Planned links on demo sites.
//
// A demo site (Site.kind "demo") links to pages that will be built later: the
// menu, category links, buttons. On a demo, a link to an address the
// publication does not serve is a planned link. It keeps its href, look and
// hover style, but a click (or Enter or Space) opens a small dialog that says
// the page is not built yet instead of navigating to a 404. Ordinary sites
// never get the marker or the script, so their output is unchanged.
//
// The static build marks links after the whole artifact exists (it knows
// every route, redirect and file then); the navigable preview marks them from
// the version's routes. Both use markPlannedLinks and plannedLinksScript.

import { Parser } from 'htmlparser2';
import { uiLanguage, type UiLanguage } from './ui-text.js';

/** The attribute that marks a planned link. */
export const PLANNED_LINK_ATTRIBUTE = 'data-tr-planned';

export interface PlannedLinkText { title: string; body: string; close: string }

const PLANNED_LINK_TEXT = {
  en: { title: "This page hasn't been built yet", body: "It's part of the plan for this site and will be added later.", close: 'Close' },
  sv: { title: 'Den här sidan är inte byggd än', body: 'Den ingår i planen för webbplatsen och kommer senare.', close: 'Stäng' },
  nb: { title: 'Denne siden er ikke bygget ennå', body: 'Den er en del av planen for nettstedet og kommer senere.', close: 'Lukk' },
  da: { title: 'Denne side er ikke bygget endnu', body: 'Den er en del af planen for webstedet og kommer senere.', close: 'Luk' },
  de: { title: 'Diese Seite ist noch nicht fertig', body: 'Sie ist für diese Website geplant und folgt später.', close: 'Schließen' },
  nl: { title: 'Deze pagina is nog niet gebouwd', body: 'Ze is gepland voor deze website en volgt later.', close: 'Sluiten' },
  fi: { title: 'Tätä sivua ei ole vielä rakennettu', body: 'Se kuuluu sivuston suunnitelmaan ja lisätään myöhemmin.', close: 'Sulje' },
  fr: { title: "Cette page n'est pas encore construite", body: 'Elle est prévue pour ce site et sera ajoutée plus tard.', close: 'Fermer' },
  pl: { title: 'Ta strona nie jest jeszcze gotowa', body: 'Jest zaplanowana dla tej witryny i zostanie dodana później.', close: 'Zamknij' },
  it: { title: 'Questa pagina non è ancora pronta', body: 'È prevista per questo sito e verrà aggiunta più avanti.', close: 'Chiudi' },
  es: { title: 'Esta página aún no está creada', body: 'Forma parte del plan de este sitio y se añadirá más adelante.', close: 'Cerrar' },
  pt: { title: 'Esta página ainda não foi criada', body: 'Faz parte do plano deste site e será adicionada mais tarde.', close: 'Fechar' },
  ru: { title: 'Эта страница ещё не создана', body: 'Она запланирована для этого сайта и появится позже.', close: 'Закрыть' },
  uk: { title: 'Ця сторінка ще не створена', body: 'Її заплановано для цього сайту, вона з’явиться пізніше.', close: 'Закрити' },
  cs: { title: 'Tato stránka ještě není hotová', body: 'Je v plánu tohoto webu a bude přidána později.', close: 'Zavřít' },
  sk: { title: 'Táto stránka ešte nie je hotová', body: 'Je v pláne tohto webu a pribudne neskôr.', close: 'Zavrieť' },
  hu: { title: 'Ez az oldal még nem készült el', body: 'A webhely tervének része, később kerül fel.', close: 'Bezárás' },
  ro: { title: 'Această pagină nu este încă gata', body: 'Face parte din planul acestui site și va fi adăugată mai târziu.', close: 'Închide' },
  bg: { title: 'Тази страница все още не е готова', body: 'Тя е планирана за този сайт и ще бъде добавена по-късно.', close: 'Затвори' },
  hr: { title: 'Ova stranica još nije izrađena', body: 'Planirana je za ovu web-stranicu i bit će dodana kasnije.', close: 'Zatvori' },
  sr: { title: 'Ова страница још није направљена', body: 'Планирана је за овај сајт и биће додата касније.', close: 'Затвори' },
  bs: { title: 'Ova stranica još nije napravljena', body: 'Planirana je za ovu stranicu i bit će dodana kasnije.', close: 'Zatvori' },
  sl: { title: 'Ta stran še ni izdelana', body: 'Načrtovana je za to spletno mesto in bo dodana pozneje.', close: 'Zapri' },
  mk: { title: 'Оваа страница сè уште не е изработена', body: 'Планирана е за оваа веб-страница и ќе биде додадена подоцна.', close: 'Затвори' },
  sq: { title: 'Kjo faqe nuk është ndërtuar ende', body: 'Është pjesë e planit të kësaj faqeje dhe do të shtohet më vonë.', close: 'Mbyll' },
  el: { title: 'Αυτή η σελίδα δεν έχει δημιουργηθεί ακόμη', body: 'Είναι προγραμματισμένη για αυτόν τον ιστότοπο και θα προστεθεί αργότερα.', close: 'Κλείσιμο' },
  lt: { title: 'Šis puslapis dar nesukurtas', body: 'Jis numatytas šioje svetainėje ir bus pridėtas vėliau.', close: 'Uždaryti' },
  lv: { title: 'Šī lapa vēl nav izveidota', body: 'Tā ir ieplānota šai vietnei un tiks pievienota vēlāk.', close: 'Aizvērt' },
  et: { title: 'Seda lehte pole veel valmis', body: 'See on selle saidi plaanis ja lisatakse hiljem.', close: 'Sulge' },
  is: { title: 'Þessi síða er ekki tilbúin enn', body: 'Hún er hluti af áætlun vefsins og bætist við síðar.', close: 'Loka' },
  tr: { title: 'Bu sayfa henüz hazır değil', body: 'Bu site için planlandı ve daha sonra eklenecek.', close: 'Kapat' },
  az: { title: 'Bu səhifə hələ hazır deyil', body: 'O, bu sayt üçün planlaşdırılıb və sonra əlavə olunacaq.', close: 'Bağla' },
  kk: { title: 'Бұл бет әлі дайын емес', body: 'Ол осы сайтқа жоспарланған және кейінірек қосылады.', close: 'Жабу' },
  ka: { title: 'ეს გვერდი ჯერ არ არის მზად', body: 'ის ამ საიტისთვის იგეგმება და მოგვიანებით დაემატება.', close: 'დახურვა' },
  ar: { title: 'لم يتم إنشاء هذه الصفحة بعد', body: 'إنها ضمن خطة هذا الموقع وستُضاف لاحقًا.', close: 'إغلاق' },
  he: { title: 'הדף הזה עדיין לא נבנה', body: 'הוא מתוכנן לאתר הזה ויתווסף בהמשך.', close: 'סגירה' },
  fa: { title: 'این صفحه هنوز ساخته نشده است', body: 'این صفحه در برنامهٔ این سایت است و بعداً اضافه می‌شود.', close: 'بستن' },
  ur: { title: 'یہ صفحہ ابھی نہیں بنا', body: 'یہ اس سائٹ کے منصوبے میں شامل ہے اور بعد میں شامل کیا جائے گا۔', close: 'بند کریں' },
  hi: { title: 'यह पेज अभी तैयार नहीं हुआ है', body: 'यह इस साइट की योजना में है और बाद में जोड़ा जाएगा।', close: 'बंद करें' },
  bn: { title: 'এই পৃষ্ঠাটি এখনো তৈরি হয়নি', body: 'এটি এই সাইটের পরিকল্পনায় আছে এবং পরে যোগ করা হবে।', close: 'বন্ধ করুন' },
  ta: { title: 'இந்தப் பக்கம் இன்னும் உருவாக்கப்படவில்லை', body: 'இது இந்தத் தளத்துக்குத் திட்டமிடப்பட்டுள்ளது, பின்னர் சேர்க்கப்படும்.', close: 'மூடு' },
  th: { title: 'หน้านี้ยังไม่ได้สร้าง', body: 'หน้านี้อยู่ในแผนของเว็บไซต์และจะเพิ่มในภายหลัง', close: 'ปิด' },
  vi: { title: 'Trang này chưa được xây dựng', body: 'Trang nằm trong kế hoạch của trang web và sẽ được bổ sung sau.', close: 'Đóng' },
  id: { title: 'Halaman ini belum dibuat', body: 'Halaman ini termasuk dalam rencana situs dan akan ditambahkan nanti.', close: 'Tutup' },
  ms: { title: 'Halaman ini belum dibina', body: 'Ia sebahagian daripada rancangan laman ini dan akan ditambah kemudian.', close: 'Tutup' },
  ja: { title: 'このページはまだ作成されていません', body: 'このサイトで公開予定のページです。後日追加されます。', close: '閉じる' },
  ko: { title: '이 페이지는 아직 만들어지지 않았습니다', body: '이 사이트에 계획된 페이지로, 나중에 추가됩니다.', close: '닫기' },
  zh: { title: '此页面尚未建成', body: '该页面已列入本网站的计划，稍后添加。', close: '关闭' },
  'zh-Hant': { title: '此頁面尚未建置', body: '此頁面已列入本網站的規劃，稍後加入。', close: '關閉' },
  ca: { title: 'Aquesta pàgina encara no està feta', body: "Forma part del pla d'aquest lloc i s'afegirà més endavant.", close: 'Tanca' },
} as const satisfies Record<UiLanguage, PlannedLinkText>;

/** Wording of the "not built yet" dialog for a BCP 47 tag, English when untranslated. */
export function plannedLinkText(language: unknown): PlannedLinkText {
  return PLANNED_LINK_TEXT[uiLanguage(language)];
}

const MARKER = ` ${PLANNED_LINK_ATTRIBUTE} aria-haspopup="dialog"`;

/**
 * Marks every link `isPlanned` accepts: the start tag gains
 * `data-tr-planned aria-haspopup="dialog"`, nothing else changes. Links are
 * found with the HTML parser the publication validator uses, so text inside
 * scripts, styles and comments is never touched. `isPlanned` receives the
 * decoded href; `#fragment` links and links already marked are skipped.
 */
export function markPlannedLinks(html: string, isPlanned: (href: string) => boolean): { html: string; count: number } {
  const inserts: number[] = [];
  const parser = new Parser({
    onopentag(name, attributes) {
      if (name !== 'a' || attributes.href === undefined || PLANNED_LINK_ATTRIBUTE in attributes) return;
      const href = attributes.href.trim();
      if (!href || href.startsWith('#')) return;
      // The parser reports the tag's `<`; the marker goes right after `<a`.
      if (html.slice(parser.startIndex, parser.startIndex + 2).toLowerCase() === '<a' && isPlanned(href)) inserts.push(parser.startIndex + 2);
    },
  }, { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true });
  parser.end(html);
  if (!inserts.length) return { html, count: 0 };
  let output = '', at = 0;
  for (const index of inserts) { output += html.slice(at, index) + MARKER; at = index; }
  return { html: output + html.slice(at), count: inserts.length };
}

// The dialog is created on first use, so a page without planned links has
// no markup, and a page with them only this script. A native modal <dialog>
// makes the rest of the page inert (focus stays inside), closes on Escape and
// is announced as a modal dialog; focus returns to the link on close.
// Listeners run on window in the capture phase, ahead of every document
// listener (the preview's navigation bridge, card scripts).
// The site reset (`* { margin: 0 }`) removes the browser's `margin: auto`
// that centres a modal dialog, so the dialog sets it again; without it the
// dialog sat in the top left corner.
const PLANNED_LINK_CSS = '[data-tr-planned-dialog]{margin:auto;padding:0;border:0;border-radius:12px;max-width:min(26rem,calc(100vw - 2rem));color:#1a1a1a;background:#fff;box-shadow:0 20px 50px rgba(0,0,0,.25);font:inherit}'
  + '[data-tr-planned-dialog]::backdrop{background:rgba(0,0,0,.45)}'
  + '[data-tr-planned-dialog]>div{padding:1.5rem}'
  + '[data-tr-planned-dialog] h2{margin:0 0 .5rem;font:inherit;font-size:1.25rem;font-weight:700;line-height:1.3;color:inherit}'
  + '[data-tr-planned-dialog] p{margin:0 0 1.25rem;color:inherit}'
  + '[data-tr-planned-dialog] button{font:inherit;cursor:pointer;padding:.5rem 1.25rem;border:1px solid currentColor;border-radius:6px;background:none;color:inherit}';

const PLANNED_LINK_RUNTIME = `(function(){var t=__TEXT__,d,b,last;
function open(a){last=a;if(!d){var s=document.createElement("style");s.textContent=__CSS__;document.head.appendChild(s);d=document.createElement("dialog");d.setAttribute("data-tr-planned-dialog","");d.setAttribute("aria-modal","true");d.setAttribute("aria-labelledby","tr-planned-title");d.setAttribute("aria-describedby","tr-planned-text");var w=document.createElement("div"),h=document.createElement("h2"),p=document.createElement("p");h.id="tr-planned-title";h.textContent=t.title;p.id="tr-planned-text";p.textContent=t.body;b=document.createElement("button");b.type="button";b.textContent=t.close;b.addEventListener("click",function(){d.close();});d.addEventListener("click",function(e){if(e.target===d)d.close();});d.addEventListener("close",function(){if(last&&last.focus)last.focus();});w.append(h,p,b);d.append(w);document.body.appendChild(d);}if(!d.open){if(d.showModal)d.showModal();else d.setAttribute("open","");}b.focus();}
function link(e){var x=e.target;return x instanceof Element?x.closest("a[${PLANNED_LINK_ATTRIBUTE}]"):null;}
addEventListener("click",function(e){var a=link(e);if(!a)return;e.preventDefault();e.stopImmediatePropagation();open(a);},true);
addEventListener("auxclick",function(e){if(link(e))e.preventDefault();},true);
addEventListener("keydown",function(e){if(e.key!==" "&&e.key!=="Spacebar")return;var a=link(e);if(!a)return;e.preventDefault();open(a);},true);})();`;

const scriptJson = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

/** The planned-link runtime for a page in `language`, as one inline `<script>`. */
export function plannedLinksScript(language: unknown): string {
  const text = plannedLinkText(language);
  return `<script data-tr-planned-links>${PLANNED_LINK_RUNTIME.replace('__TEXT__', () => scriptJson(text)).replace('__CSS__', () => scriptJson(PLANNED_LINK_CSS))}</script>`;
}

/**
 * Adds the planned-link runtime before `</body>` (or at the end), once. Call
 * it only for a document that has planned links.
 */
export function withPlannedLinksScript(html: string, language: unknown): string {
  if (html.includes('<script data-tr-planned-links>')) return html;
  const script = plannedLinksScript(language);
  const close = html.toLowerCase().lastIndexOf('</body>');
  return close === -1 ? html + script : html.slice(0, close) + script + html.slice(close);
}

/**
 * Marks the planned links of a whole HTML document and adds the runtime
 * when it has any. A document without planned links is returned unchanged,
 * byte for byte. The language is the document's own `<html lang>` unless one
 * is given.
 */
export function withPlannedLinks(html: string, isPlanned: (href: string) => boolean, language?: unknown): { html: string; count: number } {
  const marked = markPlannedLinks(html, isPlanned);
  if (!marked.count) return marked;
  const lang = language ?? /<html\b[^>]*?\slang\s*=\s*["']?([^"'\s>]+)/i.exec(marked.html)?.[1];
  return { html: withPlannedLinksScript(marked.html, lang), count: marked.count };
}
