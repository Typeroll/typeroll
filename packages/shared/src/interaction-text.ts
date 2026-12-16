// Words of list filters, share buttons and empty term archives in the page language (ui-text.ts).
import { uiLanguage, type UiLanguage } from './ui-text.js';

const KEYS = ['all', 'no_matches', 'share', 'email', 'copy_link', 'link_copied', 'nothing_here'] as const;
export type InteractionTextKey = typeof KEYS[number];
type Row = readonly [all: string, no_matches: string, share: string, email: string, copy_link: string, link_copied: string, nothing_here: string];

const TEXT: Record<UiLanguage, Row> = {
  en: ['All', 'Nothing matches your choice.', 'Share', 'Email', 'Copy link', 'Link copied', 'Nothing here yet.'],
  sv: ['Alla', 'Inget matchar ditt val.', 'Dela', 'E-post', 'Kopiera länk', 'Länken är kopierad', 'Här finns inget ännu.'],
  nb: ['Alle', 'Ingenting passer valget ditt.', 'Del', 'E-post', 'Kopier lenke', 'Lenken er kopiert', 'Her er det ingenting ennå.'],
  da: ['Alle', 'Intet passer til dit valg.', 'Del', 'E-mail', 'Kopiér link', 'Linket er kopieret', 'Her er intet endnu.'],
  de: ['Alle', 'Nichts entspricht Ihrer Auswahl.', 'Teilen', 'E-Mail', 'Link kopieren', 'Link kopiert', 'Hier gibt es noch nichts.'],
  nl: ['Alle', 'Niets komt overeen met uw keuze.', 'Delen', 'E-mail', 'Link kopiëren', 'Link gekopieerd', 'Hier staat nog niets.'],
  fi: ['Kaikki', 'Mikään ei vastaa valintaasi.', 'Jaa', 'Sähköposti', 'Kopioi linkki', 'Linkki kopioitu', 'Täällä ei ole vielä mitään.'],
  fr: ['Tout', 'Aucun résultat pour votre choix.', 'Partager', 'E-mail', 'Copier le lien', 'Lien copié', 'Rien ici pour le moment.'],
  pl: ['Wszystkie', 'Nic nie pasuje do wyboru.', 'Udostępnij', 'E-mail', 'Kopiuj link', 'Link skopiowany', 'Nic tu jeszcze nie ma.'],
  it: ['Tutti', 'Nessun risultato per la tua scelta.', 'Condividi', 'E-mail', 'Copia link', 'Link copiato', 'Ancora niente qui.'],
  es: ['Todos', 'Nada coincide con tu elección.', 'Compartir', 'Correo electrónico', 'Copiar enlace', 'Enlace copiado', 'Aún no hay nada aquí.'],
  pt: ['Todos', 'Nada corresponde à sua escolha.', 'Partilhar', 'E-mail', 'Copiar ligação', 'Ligação copiada', 'Ainda não há nada aqui.'],
  ru: ['Все', 'Ничего не найдено.', 'Поделиться', 'Эл. почта', 'Копировать ссылку', 'Ссылка скопирована', 'Здесь пока ничего нет.'],
  uk: ['Усі', 'Нічого не знайдено.', 'Поділитися', 'Ел. пошта', 'Копіювати посилання', 'Посилання скопійовано', 'Тут поки нічого немає.'],
  cs: ['Vše', 'Výběru nic neodpovídá.', 'Sdílet', 'E-mail', 'Kopírovat odkaz', 'Odkaz zkopírován', 'Zatím tu nic není.'],
  sk: ['Všetko', 'Výberu nič nezodpovedá.', 'Zdieľať', 'E-mail', 'Kopírovať odkaz', 'Odkaz skopírovaný', 'Zatiaľ tu nič nie je.'],
  hu: ['Összes', 'Nincs a választásnak megfelelő találat.', 'Megosztás', 'E-mail', 'Link másolása', 'Link másolva', 'Itt még nincs semmi.'],
  ro: ['Toate', 'Nimic nu corespunde alegerii.', 'Distribuie', 'E-mail', 'Copiază linkul', 'Link copiat', 'Încă nu există nimic aici.'],
  bg: ['Всички', 'Няма съвпадения.', 'Споделяне', 'Имейл', 'Копиране на връзката', 'Връзката е копирана', 'Тук все още няма нищо.'],
  hr: ['Sve', 'Nema rezultata za vaš odabir.', 'Podijeli', 'E-pošta', 'Kopiraj poveznicu', 'Poveznica kopirana', 'Ovdje još nema ničega.'],
  sr: ['Све', 'Нема резултата за ваш избор.', 'Подели', 'Е-пошта', 'Копирај везу', 'Веза је копирана', 'Овде још нема ничега.'],
  bs: ['Sve', 'Nema rezultata za vaš izbor.', 'Podijeli', 'E-pošta', 'Kopiraj link', 'Link kopiran', 'Ovdje još nema ničega.'],
  sl: ['Vse', 'Ni zadetkov za vašo izbiro.', 'Deli', 'E-pošta', 'Kopiraj povezavo', 'Povezava kopirana', 'Tukaj še ni ničesar.'],
  mk: ['Сите', 'Нема резултати за изборот.', 'Сподели', 'Е-пошта', 'Копирај врска', 'Врската е копирана', 'Тука сè уште нема ништо.'],
  sq: ['Të gjitha', 'Asgjë nuk përputhet me zgjedhjen.', 'Ndaj', 'Email', 'Kopjo lidhjen', 'Lidhja u kopjua', 'Ende nuk ka asgjë këtu.'],
  el: ['Όλα', 'Κανένα αποτέλεσμα για την επιλογή σας.', 'Κοινοποίηση', 'Email', 'Αντιγραφή συνδέσμου', 'Ο σύνδεσμος αντιγράφηκε', 'Δεν υπάρχει τίποτα εδώ ακόμη.'],
  lt: ['Visi', 'Nėra pasirinkimą atitinkančių rezultatų.', 'Dalytis', 'El. paštas', 'Kopijuoti nuorodą', 'Nuoroda nukopijuota', 'Čia kol kas nieko nėra.'],
  lv: ['Visi', 'Nekas neatbilst izvēlei.', 'Kopīgot', 'E-pasts', 'Kopēt saiti', 'Saite nokopēta', 'Šeit vēl nekā nav.'],
  et: ['Kõik', 'Valikule ei vasta midagi.', 'Jaga', 'E-post', 'Kopeeri link', 'Link kopeeritud', 'Siin pole veel midagi.'],
  is: ['Allt', 'Ekkert passar við valið.', 'Deila', 'Netfang', 'Afrita hlekk', 'Hlekkur afritaður', 'Hér er ekkert enn.'],
  tr: ['Tümü', 'Seçiminize uyan sonuç yok.', 'Paylaş', 'E-posta', 'Bağlantıyı kopyala', 'Bağlantı kopyalandı', 'Burada henüz bir şey yok.'],
  az: ['Hamısı', 'Seçiminizə uyğun nəticə yoxdur.', 'Paylaş', 'E-poçt', 'Keçidi kopyala', 'Keçid kopyalandı', 'Burada hələ heç nə yoxdur.'],
  kk: ['Барлығы', 'Таңдауыңызға сай нәтиже жоқ.', 'Бөлісу', 'Эл. пошта', 'Сілтемені көшіру', 'Сілтеме көшірілді', 'Мұнда әзірге ештеңе жоқ.'],
  ka: ['ყველა', 'შედეგი არ მოიძებნა.', 'გაზიარება', 'ელფოსტა', 'ბმულის კოპირება', 'ბმული დაკოპირდა', 'აქ ჯერ არაფერია.'],
  ar: ['الكل', 'لا توجد نتائج مطابقة لاختيارك.', 'مشاركة', 'البريد الإلكتروني', 'نسخ الرابط', 'تم نسخ الرابط', 'لا يوجد شيء هنا بعد.'],
  he: ['הכול', 'אין תוצאות התואמות לבחירה.', 'שיתוף', 'אימייל', 'העתקת קישור', 'הקישור הועתק', 'אין כאן עדיין כלום.'],
  fa: ['همه', 'موردی با انتخاب شما یافت نشد.', 'اشتراک‌گذاری', 'ایمیل', 'کپی پیوند', 'پیوند کپی شد', 'هنوز چیزی اینجا نیست.'],
  ur: ['سب', 'آپ کے انتخاب سے کچھ نہیں ملا۔', 'شیئر کریں', 'ای میل', 'لنک کاپی کریں', 'لنک کاپی ہو گیا', 'یہاں ابھی کچھ نہیں ہے۔'],
  hi: ['सभी', 'आपके चयन से कुछ नहीं मिला।', 'साझा करें', 'ईमेल', 'लिंक कॉपी करें', 'लिंक कॉपी हो गया', 'यहाँ अभी कुछ नहीं है।'],
  bn: ['সব', 'আপনার পছন্দের সঙ্গে কিছু মেলেনি।', 'শেয়ার করুন', 'ইমেল', 'লিঙ্ক কপি করুন', 'লিঙ্ক কপি হয়েছে', 'এখানে এখনও কিছু নেই।'],
  ta: ['அனைத்தும்', 'உங்கள் தேர்வுக்கு எதுவும் பொருந்தவில்லை.', 'பகிர்', 'மின்னஞ்சல்', 'இணைப்பை நகலெடு', 'இணைப்பு நகலெடுக்கப்பட்டது', 'இங்கே இன்னும் எதுவும் இல்லை.'],
  th: ['ทั้งหมด', 'ไม่พบรายการที่ตรงกับตัวเลือก', 'แชร์', 'อีเมล', 'คัดลอกลิงก์', 'คัดลอกลิงก์แล้ว', 'ยังไม่มีรายการที่นี่'],
  vi: ['Tất cả', 'Không có kết quả phù hợp.', 'Chia sẻ', 'Email', 'Sao chép liên kết', 'Đã sao chép liên kết', 'Chưa có gì ở đây.'],
  id: ['Semua', 'Tidak ada yang cocok dengan pilihan Anda.', 'Bagikan', 'Email', 'Salin tautan', 'Tautan disalin', 'Belum ada apa-apa di sini.'],
  ms: ['Semua', 'Tiada yang sepadan dengan pilihan anda.', 'Kongsi', 'E-mel', 'Salin pautan', 'Pautan disalin', 'Belum ada apa-apa di sini.'],
  ja: ['すべて', '該当する項目がありません。', '共有', 'メール', 'リンクをコピー', 'リンクをコピーしました', 'まだ何もありません。'],
  ko: ['전체', '선택과 일치하는 항목이 없습니다.', '공유', '이메일', '링크 복사', '링크가 복사됨', '아직 아무것도 없습니다.'],
  zh: ['全部', '没有符合所选条件的内容。', '分享', '电子邮件', '复制链接', '链接已复制', '这里还没有内容。'],
  'zh-Hant': ['全部', '沒有符合所選條件的內容。', '分享', '電子郵件', '複製連結', '已複製連結', '這裡還沒有內容。'],
  ca: ['Tot', 'Res no coincideix amb la teva tria.', 'Comparteix', 'Correu electrònic', 'Copia l’enllaç', 'Enllaç copiat', 'Encara no hi ha res aquí.'],
};

export function interactionText(language: unknown, key: InteractionTextKey): string {
  return TEXT[uiLanguage(language)][KEYS.indexOf(key)]!;
}
