// Markup for the media and carousel options of core blocks (render version 7).
//
// Before version 7 these fields were stored and never rendered: core/video was
// a bare iframe with the authored URL (a YouTube watch address does not embed),
// core/hero ignored video_url, core/testimonial ignored rating and the
// repeater carousel had no controls. The renderer derives the HTML here; the
// templates that include it exist only from version 7, so older sites keep
// their output byte for byte.

import { uiLanguage, type UiLanguage } from './ui-text.js';
import { LOCALIZED_VIDEO_FACADE_RENDER_VERSION, VIDEO_FIRST_FRAME_RENDER_VERSION, VIDEO_SOURCE_FROM_ADDRESS_RENDER_VERSION } from './render-version.js';

type Data = Record<string, unknown>;
type Lang = UiLanguage;

const escapeAttr = (value: unknown) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

/** Interface language for the few words the platform writes itself. */
export function blockUiLanguage(language: unknown): Lang {
  return uiLanguage(language);
}

const TEXT = {
  en: { pause: 'Pause video', play: 'Play video', previous: 'Previous', next: 'Next', item: 'Show item', pauseSlides: 'Pause', playSlides: 'Play', carousel: 'Carousel', rating: (value: string) => `Rating: ${value} out of 5` },
  de: { pause: 'Video pausieren', play: 'Video abspielen', previous: 'Zurück', next: 'Weiter', item: 'Anzeigen', pauseSlides: 'Pausieren', playSlides: 'Abspielen', carousel: 'Karussell', rating: (value: string) => `Bewertung: ${value} von 5` },
  nl: { pause: 'Video pauzeren', play: 'Video afspelen', previous: 'Vorige', next: 'Volgende', item: 'Toon', pauseSlides: 'Pauzeren', playSlides: 'Afspelen', carousel: 'Carrousel', rating: (value: string) => `Beoordeling: ${value} van 5` },
  nb: { pause: 'Sett video på pause', play: 'Spill av video', previous: 'Forrige', next: 'Neste', item: 'Vis', pauseSlides: 'Pause', playSlides: 'Spill av', carousel: 'Karusell', rating: (value: string) => `Vurdering: ${value} av 5` },
  fi: { pause: 'Keskeytä video', play: 'Toista video', previous: 'Edellinen', next: 'Seuraava', item: 'Näytä', pauseSlides: 'Keskeytä', playSlides: 'Toista', carousel: 'Karuselli', rating: (value: string) => `Arvio: ${value}/5` },
  fr: { pause: 'Mettre la vidéo en pause', play: 'Lire la vidéo', previous: 'Précédent', next: 'Suivant', item: 'Afficher', pauseSlides: 'Pause', playSlides: 'Lecture', carousel: 'Carrousel', rating: (value: string) => `Note : ${value} sur 5` },
  pl: { pause: 'Wstrzymaj wideo', play: 'Odtwórz wideo', previous: 'Poprzedni', next: 'Następny', item: 'Pokaż', pauseSlides: 'Wstrzymaj', playSlides: 'Odtwórz', carousel: 'Karuzela', rating: (value: string) => `Ocena: ${value} na 5` },
  it: { pause: 'Metti in pausa il video', play: 'Riproduci il video', previous: 'Precedente', next: 'Successivo', item: 'Mostra', pauseSlides: 'Pausa', playSlides: 'Riproduci', carousel: 'Carosello', rating: (value: string) => `Valutazione: ${value} su 5` },
  es: { pause: 'Pausar vídeo', play: 'Reproducir vídeo', previous: 'Anterior', next: 'Siguiente', item: 'Mostrar', pauseSlides: 'Pausar', playSlides: 'Reproducir', carousel: 'Carrusel', rating: (value: string) => `Valoración: ${value} de 5` },
  sv: { pause: 'Pausa video', play: 'Spela video', previous: 'Föregående', next: 'Nästa', item: 'Visa', pauseSlides: 'Pausa', playSlides: 'Spela', carousel: 'Karusell', rating: (value: string) => `Betyg: ${value} av 5` },
  da: { pause: 'Sæt video på pause', play: 'Afspil video', previous: 'Forrige', next: 'Næste', item: 'Vis', pauseSlides: 'Pause', playSlides: 'Afspil', carousel: 'Karrusel', rating: (value: string) => `Bedømmelse: ${value} ud af 5` },
  pt: { pause: 'Pausar vídeo', play: 'Reproduzir vídeo', previous: 'Anterior', next: 'Próximo', item: 'Mostrar item', pauseSlides: 'Pausar', playSlides: 'Reproduzir', carousel: 'Carrossel', rating: (value: string) => `Avaliação: ${value} de 5` },
  ru: { pause: 'Приостановить видео', play: 'Воспроизвести видео', previous: 'Предыдущий слайд', next: 'Следующий слайд', item: 'Показать слайд', pauseSlides: 'Пауза', playSlides: 'Воспроизвести', carousel: 'Карусель', rating: (value: string) => `Оценка: ${value} из 5` },
  uk: { pause: 'Призупинити відео', play: 'Відтворити відео', previous: 'Попередній', next: 'Наступний', item: 'Перейти до слайда', pauseSlides: 'Пауза', playSlides: 'Відтворити', carousel: 'Карусель', rating: (value: string) => `Оцінка: ${value} з 5` },
  cs: { pause: 'Pozastavit video', play: 'Přehrát video', previous: 'Předchozí', next: 'Další', item: 'Přejít na snímek', pauseSlides: 'Pozastavit', playSlides: 'Přehrát', carousel: 'Karusel', rating: (value: string) => `Hodnocení: ${value} z 5` },
  sk: { pause: 'Pozastaviť video', play: 'Prehrať video', previous: 'Predchádzajúca', next: 'Ďalšia', item: 'Prejsť na snímku', pauseSlides: 'Pozastaviť', playSlides: 'Prehrať', carousel: 'Karusel', rating: (value: string) => `Hodnotenie: ${value} z 5` },
  hu: { pause: 'Videó szüneteltetése', play: 'Videó lejátszása', previous: 'Előző', next: 'Következő', item: 'Dia', pauseSlides: 'Szünet', playSlides: 'Lejátszás', carousel: 'Karusszel', rating: (value: string) => `Értékelés: ${value}/5` },
  ro: { pause: 'Întrerupe videoclipul', play: 'Redă videoclipul', previous: 'Anterior', next: 'Următor', item: 'Afișează elementul', pauseSlides: 'Pauză', playSlides: 'Redare', carousel: 'Carusel', rating: (value: string) => `Evaluare: ${value} din 5` },
  bg: { pause: 'Пауза на видеото', play: 'Пусни видеото', previous: 'Предишен', next: 'Следващ', item: 'Покажи елемент', pauseSlides: 'Пауза', playSlides: 'Пусни', carousel: 'Карусел', rating: (value: string) => `Оценка: ${value} от 5` },
  hr: { pause: 'Pauziraj videozapis', play: 'Reproduciraj videozapis', previous: 'Prethodno', next: 'Sljedeće', item: 'Prikaži stavku', pauseSlides: 'Pauziraj', playSlides: 'Pokreni', carousel: 'Vrtuljak', rating: (value: string) => `Ocjena: ${value} od 5` },
  sr: { pause: 'Паузирај видео', play: 'Пусти видео', previous: 'Претходно', next: 'Следеће', item: 'Прикажи ставку', pauseSlides: 'Паузирај', playSlides: 'Пусти', carousel: 'Карусел', rating: (value: string) => `Оцена: ${value} од 5` },
  bs: { pause: 'Pauziraj video', play: 'Pokreni video', previous: 'Prethodno', next: 'Sljedeće', item: 'Slajd', pauseSlides: 'Pauza', playSlides: 'Pokreni', carousel: 'Karusel', rating: (value: string) => `Ocjena: ${value} od 5` },
  sl: { pause: 'Začasno ustavi videoposnetek', play: 'Predvajaj videoposnetek', previous: 'Prejšnji', next: 'Naslednji', item: 'Prikaži element', pauseSlides: 'Začasno ustavi', playSlides: 'Predvajaj', carousel: 'Vrtiljak', rating: (value: string) => `Ocena: ${value} od 5` },
  mk: { pause: 'Паузирај го видеото', play: 'Пушти го видеото', previous: 'Претходна', next: 'Следна', item: 'Слајд', pauseSlides: 'Пауза', playSlides: 'Пушти', carousel: 'Карусел', rating: (value: string) => `Оцена: ${value} од 5` },
  sq: { pause: 'Ndalo videon', play: 'Luaj videon', previous: 'E mëparshmja', next: 'Tjetra', item: 'Sllajdi', pauseSlides: 'Pauzë', playSlides: 'Luaj', carousel: 'Karusel', rating: (value: string) => `Vlerësimi: ${value} nga 5` },
  el: { pause: 'Παύση βίντεο', play: 'Αναπαραγωγή βίντεο', previous: 'Προηγούμενο', next: 'Επόμενο', item: 'Μετάβαση στη διαφάνεια', pauseSlides: 'Παύση', playSlides: 'Αναπαραγωγή', carousel: 'Καρουζέλ', rating: (value: string) => `Βαθμολογία: ${value} από 5` },
  lt: { pause: 'Pristabdyti vaizdo įrašą', play: 'Paleisti vaizdo įrašą', previous: 'Ankstesnis', next: 'Kitas', item: 'Rodyti elementą', pauseSlides: 'Pristabdyti', playSlides: 'Paleisti', carousel: 'Karuselė', rating: (value: string) => `Įvertinimas: ${value} iš 5` },
  lv: { pause: 'Pauzēt video', play: 'Atskaņot video', previous: 'Iepriekšējais', next: 'Nākamais', item: 'Rādīt elementu', pauseSlides: 'Pauzēt', playSlides: 'Atskaņot', carousel: 'Karuselis', rating: (value: string) => `Vērtējums: ${value} no 5` },
  et: { pause: 'Peata video', play: 'Esita video', previous: 'Eelmine', next: 'Järgmine', item: 'Näita üksust', pauseSlides: 'Peata', playSlides: 'Esita', carousel: 'Karussell', rating: (value: string) => `Hinnang: ${value}/5` },
  is: { pause: 'Gera hlé á myndbandi', play: 'Spila myndband', previous: 'Fyrri', next: 'Næsta', item: 'Sýna', pauseSlides: 'Hlé', playSlides: 'Spila', carousel: 'Hringekja', rating: (value: string) => `Einkunn: ${value} af 5` },
  tr: { pause: 'Videoyu duraklat', play: 'Videoyu oynat', previous: 'Önceki', next: 'Sonraki', item: 'Slayt', pauseSlides: 'Duraklat', playSlides: 'Oynat', carousel: 'Slayt gösterisi', rating: (value: string) => `Puan: 5 üzerinden ${value}` },
  az: { pause: 'Videonu dayandır', play: 'Videonu oynat', previous: 'Əvvəlki', next: 'Növbəti', item: 'Slayd', pauseSlides: 'Dayandır', playSlides: 'Oynat', carousel: 'Karusel', rating: (value: string) => `Reytinq: 5 üzərindən ${value}` },
  kk: { pause: 'Бейнені кідірту', play: 'Бейнені ойнату', previous: 'Алдыңғы', next: 'Келесі', item: 'Слайд', pauseSlides: 'Кідірту', playSlides: 'Ойнату', carousel: 'Карусель', rating: (value: string) => `Рейтинг: 5-тен ${value}` },
  ka: { pause: 'ვიდეოს დაპაუზება', play: 'ვიდეოს დაკვრა', previous: 'წინა', next: 'შემდეგი', item: 'სლაიდი', pauseSlides: 'პაუზა', playSlides: 'დაკვრა', carousel: 'კარუსელი', rating: (value: string) => `შეფასება: ${value} 5-დან` },
  ar: { pause: 'إيقاف الفيديو مؤقتًا', play: 'تشغيل الفيديو', previous: 'السابق', next: 'التالي', item: 'عرض الشريحة', pauseSlides: 'إيقاف مؤقت', playSlides: 'تشغيل', carousel: 'عرض شرائح', rating: (value: string) => `التقييم: ${value} من 5` },
  he: { pause: 'השהיית הסרטון', play: 'הפעלת הסרטון', previous: 'הקודם', next: 'הבא', item: 'מעבר לשקופית', pauseSlides: 'השהיה', playSlides: 'הפעלה', carousel: 'קרוסלה', rating: (value: string) => `דירוג: ${value} מתוך 5` },
  fa: { pause: 'مکث ویدیو', play: 'پخش ویدیو', previous: 'قبلی', next: 'بعدی', item: 'نمایش اسلاید', pauseSlides: 'مکث', playSlides: 'پخش', carousel: 'اسلایدر', rating: (value: string) => `امتیاز: ${value} از 5` },
  ur: { pause: 'ویڈیو روکیں', play: 'ویڈیو چلائیں', previous: 'پچھلا', next: 'اگلا', item: 'سلائیڈ', pauseSlides: 'روکیں', playSlides: 'چلائیں', carousel: 'کیروسل', rating: (value: string) => `ریٹنگ: 5 میں سے ${value}` },
  hi: { pause: 'वीडियो रोकें', play: 'वीडियो चलाएँ', previous: 'पिछला', next: 'अगला', item: 'आइटम', pauseSlides: 'रोकें', playSlides: 'चलाएँ', carousel: 'कैरूसेल', rating: (value: string) => `रेटिंग: 5 में से ${value}` },
  bn: { pause: 'ভিডিও থামান', play: 'ভিডিও চালান', previous: 'পূর্ববর্তী', next: 'পরবর্তী', item: 'স্লাইড', pauseSlides: 'থামান', playSlides: 'চালান', carousel: 'ক্যারোসেল', rating: (value: string) => `রেটিং: 5-এর মধ্যে ${value}` },
  ta: { pause: 'வீடியோவை இடைநிறுத்து', play: 'வீடியோவை இயக்கு', previous: 'முந்தையது', next: 'அடுத்தது', item: 'ஸ்லைடு', pauseSlides: 'இடைநிறுத்து', playSlides: 'இயக்கு', carousel: 'கரோசல்', rating: (value: string) => `மதிப்பீடு: 5-க்கு ${value}` },
  th: { pause: 'หยุดวิดีโอชั่วคราว', play: 'เล่นวิดีโอ', previous: 'ก่อนหน้า', next: 'ถัดไป', item: 'สไลด์ที่', pauseSlides: 'หยุดชั่วคราว', playSlides: 'เล่น', carousel: 'ภาพสไลด์', rating: (value: string) => `คะแนน: ${value} จาก 5` },
  vi: { pause: 'Tạm dừng video', play: 'Phát video', previous: 'Trước', next: 'Tiếp theo', item: 'Xem mục', pauseSlides: 'Tạm dừng', playSlides: 'Phát', carousel: 'Trình chiếu', rating: (value: string) => `Đánh giá: ${value} trên 5` },
  id: { pause: 'Jeda video', play: 'Putar video', previous: 'Sebelumnya', next: 'Berikutnya', item: 'Tampilkan slide', pauseSlides: 'Jeda', playSlides: 'Putar', carousel: 'Korsel', rating: (value: string) => `Penilaian: ${value} dari 5` },
  ms: { pause: 'Jeda video', play: 'Main video', previous: 'Sebelumnya', next: 'Seterusnya', item: 'Tunjukkan item', pauseSlides: 'Jeda', playSlides: 'Main', carousel: 'Karusel', rating: (value: string) => `Penilaian: ${value} daripada 5` },
  ja: { pause: '動画を一時停止', play: '動画を再生', previous: '前へ', next: '次へ', item: 'スライド', pauseSlides: '一時停止', playSlides: '再生', carousel: 'カルーセル', rating: (value: string) => `評価：5点中${value}点` },
  ko: { pause: '동영상 일시정지', play: '동영상 재생', previous: '이전', next: '다음', item: '슬라이드', pauseSlides: '일시정지', playSlides: '재생', carousel: '캐러셀', rating: (value: string) => `평점: 5점 만점에 ${value}점` },
  zh: { pause: '暂停视频', play: '播放视频', previous: '上一张', next: '下一张', item: '幻灯片', pauseSlides: '暂停', playSlides: '播放', carousel: '轮播', rating: (value: string) => `评分：${value} 分（满分 5 分）` },
  'zh-Hant': { pause: '暫停影片', play: '播放影片', previous: '上一張', next: '下一張', item: '投影片', pauseSlides: '暫停', playSlides: '播放', carousel: '輪播', rating: (value: string) => `評分：${value} 分（滿分 5 分）` },
  ca: { pause: 'Posa en pausa el vídeo', play: 'Reprodueix el vídeo', previous: 'Anterior', next: 'Següent', item: 'Mostra l\'element', pauseSlides: 'Pausa', playSlides: 'Reprodueix', carousel: 'Carrusel', rating: (value: string) => `Valoració: ${value} de 5` },
} as const;

/** http(s) or a root-relative path; anything else is not a media address. */
export function mediaAddress(value: unknown): string {
  const url = String(value ?? '').trim();
  if (/^\/(?!\/)/.test(url)) return url;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : '';
  } catch {
    return '';
  }
}

const YOUTUBE = /^(?:https?:)?\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:[^#]*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/|youtube-nocookie\.com\/embed\/)([A-Za-z0-9_-]{11})/;
const VIMEO = /^(?:https?:)?\/\/(?:www\.|player\.)?vimeo\.com\/(?:video\/)?(\d{4,12})(?:\/([0-9a-f]{6,20}))?/;

/** A video file address (not a YouTube or Vimeo page), or an empty string. */
export function videoFileAddress(value: unknown): string {
  const address = mediaAddress(value);
  return address && !YOUTUBE.test(address) && !VIMEO.test(address) ? address : '';
}

const VIDEO_FILE_EXTENSION = /\.(?:mp4|m4v|webm|mov|ogv)(?:$|[?#])/i;
// A media library file before publication: /api/sites/<site>/media/<id>/content (portal readiness.ts).
const LIBRARY_FILE = /\/api\/sites\/[^/?#]+\/media\/[^/?#]+\/content(?:$|[?#])/;

/**
 * The `core/video` source an address calls for: 'youtube' or 'vimeo' for those
 * providers' addresses, 'url' for a video file (a video file extension or a
 * media library file), and '' for any other address, whose source cannot be told.
 */
export function videoSourceForAddress(value: unknown): 'youtube' | 'vimeo' | 'url' | '' {
  const address = mediaAddress(value);
  if (!address) return '';
  if (YOUTUBE.test(address)) return 'youtube';
  if (VIMEO.test(address)) return 'vimeo';
  return VIDEO_FILE_EXTENSION.test(address) || LIBRARY_FILE.test(address) ? 'url' : '';
}

/**
 * The source a `core/video` renders with. Up to render version 30 it is the
 * stored `source`. From version 31 the address decides when it can (a file
 * plays in the browser, a YouTube or Vimeo address embeds), so a file with
 * `source` left at its default "youtube" plays instead of showing an empty
 * frame; video files only in `sources` count as a file.
 */
export function videoSource(data: Data, renderVersion = 1): string {
  const stored = String(data.source ?? '');
  if (renderVersion < VIDEO_SOURCE_FROM_ADDRESS_RENDER_VERSION) return stored;
  const derived = videoSourceForAddress(data.video_url);
  if (derived) return derived;
  return !mediaAddress(data.video_url) && videoSources(data.sources).length ? 'url' : stored;
}

/** Seconds from a YouTube `t`/`start` value such as 90, 90s or 1m30s. */
function startSeconds(url: URL): number {
  const raw = url.searchParams.get('start') ?? url.searchParams.get('t') ?? '';
  const match = raw.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
  if (!raw || !match) return 0;
  return Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
}

/**
 * The embed address for a YouTube or Vimeo page address, with the block's
 * options. YouTube uses its no-cookie host. Embedded players start muted only
 * when they autoplay, which browsers require; otherwise the visitor controls
 * sound in the player.
 */
export function providerEmbedUrl(address: string, options: { autoplay: boolean; loop: boolean; controls: boolean }): string {
  const youtube = address.match(YOUTUBE);
  if (youtube) {
    const id = youtube[1];
    const params = new URLSearchParams({ rel: '0', playsinline: '1' });
    if (options.autoplay) { params.set('autoplay', '1'); params.set('mute', '1'); }
    if (options.loop) { params.set('loop', '1'); params.set('playlist', id); }
    if (!options.controls) params.set('controls', '0');
    try { const start = startSeconds(new URL(address, 'https://www.youtube.com')); if (start) params.set('start', String(start)); } catch { /* no start time */ }
    return `https://www.youtube-nocookie.com/embed/${id}?${params}`;
  }
  const vimeo = address.match(VIMEO);
  if (vimeo) {
    const params = new URLSearchParams({ dnt: '1' });
    if (vimeo[2]) params.set('h', vimeo[2]);
    if (options.autoplay) { params.set('autoplay', '1'); params.set('muted', '1'); }
    if (options.loop) params.set('loop', '1');
    if (!options.controls) params.set('controls', '0');
    return `https://player.vimeo.com/video/${vimeo[1]}?${params}`;
  }
  return '';
}

/**
 * A video's sizes and formats, from `sources` items ({ src, width, type }),
 * largest last. The type comes from the item, else the file extension; a media
 * library address has none, and the browser then reads the file to tell.
 */
export function videoSources(value: unknown): { src: string; width: number; type: string }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const record: Data = item && typeof item === 'object' ? item as Data : { src: item };
    const src = mediaAddress(record.src);
    const width = Number(record.width ?? 0);
    const declared = record.type === 'video/webm' || record.type === 'video/mp4' ? record.type : '';
    const type = declared || (/\.webm(?:$|[?#])/i.test(src) ? 'video/webm' : /\.(?:mp4|m4v)(?:$|[?#])/i.test(src) ? 'video/mp4' : '');
    return src && !YOUTUBE.test(src) && !VIMEO.test(src) ? [{ src, width: Number.isFinite(width) && width > 0 ? Math.round(width) : 0, type }] : [];
  }).slice(0, 12).sort((a, b) => (a.width || 1e9) - (b.width || 1e9) || (a.type === 'video/webm' ? -1 : 1));
}

/**
 * <source> elements for several sizes and formats. The browser takes the first
 * that fits: each smaller size up to two thirds of its width in CSS pixels (so
 * a high-density phone gets a sharp file), WebM before MP4, the largest last
 * without a media condition.
 */
export function videoSourcesHtml(value: unknown): string {
  const sources = videoSources(value);
  const largest = Math.max(0, ...sources.map((source) => source.width));
  return sources.map((source) => {
    const media = source.width && source.width < largest ? ` media="(max-width: ${Math.round(source.width / 1.5)}px)"` : '';
    return `<source src="${escapeAttr(source.src)}"${source.type ? ` type="${source.type}"` : ''}${media} />`;
  }).join('');
}

/**
 * The player for core/video. Empty when there is no usable address.
 * `language` and `renderVersion` name a click-to-load button: from render
 * version 30 in the page language ("Spela video: <title>"), and without a
 * title (or with the English default "Video") just "Play video" in that
 * language, shown on the button too. Earlier versions keep
 * "Load video: <title>" with "Video" as the title. From render version 31
 * the address decides between the file player and the embed (videoSource).
 */
export function videoPlayerHtml(data: Data, options: { language?: unknown; renderVersion?: number } = {}): string {
  const source = videoSource(data, options.renderVersion);
  const sourcesHtml = source === 'url' ? videoSourcesHtml(data.sources) : '';
  const address = mediaAddress(data.video_url) || (sourcesHtml ? videoSources(data.sources).at(-1)!.src : '');
  if (!address) return '';
  const title = String(data.title ?? '').trim() || 'Video';
  const autoplay = data.autoplay === true;
  const loop = data.loop === true;
  const controls = data.controls !== false;
  const lazy = data.lazy_load !== false;
  if (source === 'url') {
    const poster = mediaAddress(data.poster);
    const attrs = [
      // With several sizes and formats the <source> elements choose; otherwise the one file.
      sourcesHtml ? '' : `src="${escapeAttr(address)}"`,
      poster ? `poster="${escapeAttr(poster)}"` : '',
      controls ? 'controls' : '',
      autoplay ? 'autoplay' : '',
      // Browsers only autoplay muted video.
      autoplay || data.muted !== false ? 'muted' : '',
      loop ? 'loop' : '',
      'playsinline',
      // From render version 31 a file without a poster loads its metadata, so
      // the browser shows its first frame instead of a black box.
      `preload="${lazy && !autoplay && (poster || (options.renderVersion ?? 1) < VIDEO_FIRST_FRAME_RENDER_VERSION) ? 'none' : 'metadata'}"`,
      `aria-label="${escapeAttr(title)}"`,
    ].filter(Boolean).join(' ');
    return `<video ${attrs}>${sourcesHtml}</video>`;
  }
  // A YouTube or Vimeo page address becomes the embed address; an address the
  // block cannot convert is kept and left to the iframe host allowlist.
  const src = providerEmbedUrl(address, { autoplay, loop, controls }) || address;
  if (data.click_to_load === true && providerEmbedUrl(address, { autoplay, loop, controls })) {
    const poster = mediaAddress(data.poster);
    let name = `Load video: ${title}`;
    let shown = title;
    if ((options.renderVersion ?? 1) >= LOCALIZED_VIDEO_FACADE_RENDER_VERSION) {
      const play = TEXT[blockUiLanguage(options.language)].play;
      const authored = title === 'Video' ? '' : String(data.title ?? '').trim();
      name = authored ? `${play}: ${authored}` : play;
      shown = authored || play;
    }
    return `<a href="${escapeAttr(address)}" class="tr-video-facade" data-video-src="${escapeAttr(src)}" data-video-title="${escapeAttr(title)}" aria-label="${escapeAttr(name)}">${poster ? `<img src="${escapeAttr(poster)}" alt="" loading="lazy" />` : ''}<span>▶ ${escapeAttr(shown)}</span></a>`;
  }
  return `<iframe src="${escapeAttr(src)}" title="${escapeAttr(title)}"${lazy ? ' loading="lazy"' : ''} allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
}

export const PAUSE_ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true" focusable="false"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>';
export const PLAY_ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true" focusable="false"><path d="M8 5v14l11-7z"/></svg>';
export const SOUND_ON_ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg>';
export const SOUND_OFF_ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor"/><path d="m16 9 6 6M22 9l-6 6"/></svg>';

/** The labels of a background video's sound controls: the mute button, the volume slider and the group. */
const SOUND_TEXT: Readonly<Record<Lang, readonly [mute: string, volume: string, sound: string]>> = {
  en: ['Mute', 'Volume', 'Sound'], sv: ['Stäng av ljudet', 'Volym', 'Ljud'], nb: ['Demp lyden', 'Volum', 'Lyd'], da: ['Slå lyden fra', 'Lydstyrke', 'Lyd'],
  de: ['Stummschalten', 'Lautstärke', 'Ton'], nl: ['Dempen', 'Volume', 'Geluid'], fi: ['Mykistä', 'Äänenvoimakkuus', 'Ääni'], fr: ['Couper le son', 'Volume', 'Son'],
  pl: ['Wycisz', 'Głośność', 'Dźwięk'], it: ['Disattiva l’audio', 'Volume', 'Audio'], es: ['Silenciar', 'Volumen', 'Sonido'], pt: ['Desativar som', 'Volume', 'Som'],
  ru: ['Выключить звук', 'Громкость', 'Звук'], uk: ['Вимкнути звук', 'Гучність', 'Звук'], cs: ['Ztlumit', 'Hlasitost', 'Zvuk'], sk: ['Stlmiť', 'Hlasitosť', 'Zvuk'],
  hu: ['Némítás', 'Hangerő', 'Hang'], ro: ['Dezactivează sunetul', 'Volum', 'Sunet'], bg: ['Без звук', 'Сила на звука', 'Звук'], hr: ['Isključi zvuk', 'Glasnoća', 'Zvuk'],
  sr: ['Искључи звук', 'Јачина звука', 'Звук'], bs: ['Isključi zvuk', 'Jačina zvuka', 'Zvuk'], sl: ['Utišaj', 'Glasnost', 'Zvok'], mk: ['Исклучи го звукот', 'Јачина на звукот', 'Звук'],
  sq: ['Hiq zërin', 'Volumi', 'Zëri'], el: ['Σίγαση', 'Ένταση', 'Ήχος'], lt: ['Nutildyti', 'Garsumas', 'Garsas'], lv: ['Izslēgt skaņu', 'Skaļums', 'Skaņa'],
  et: ['Vaigista', 'Helitugevus', 'Heli'], is: ['Slökkva á hljóði', 'Hljóðstyrkur', 'Hljóð'], tr: ['Sesi kapat', 'Ses düzeyi', 'Ses'], az: ['Səsi bağla', 'Səs səviyyəsi', 'Səs'],
  kk: ['Дыбысты өшіру', 'Дыбыс деңгейі', 'Дыбыс'], ka: ['ხმის გათიშვა', 'ხმის სიმძლავრე', 'ხმა'], ar: ['كتم الصوت', 'مستوى الصوت', 'الصوت'], he: ['השתקה', 'עוצמת שמע', 'שמע'],
  fa: ['بی‌صدا کردن', 'میزان صدا', 'صدا'], ur: ['آواز بند کریں', 'آواز کی سطح', 'آواز'], hi: ['म्यूट करें', 'आवाज़ का स्तर', 'आवाज़'], bn: ['মিউট করুন', 'ভলিউম', 'শব্দ'],
  ta: ['ஒலியடக்கு', 'ஒலியளவு', 'ஒலி'], th: ['ปิดเสียง', 'ระดับเสียง', 'เสียง'], vi: ['Tắt tiếng', 'Âm lượng', 'Âm thanh'], id: ['Bisukan', 'Volume', 'Suara'],
  ms: ['Senyapkan', 'Kelantangan', 'Bunyi'], ja: ['ミュート', '音量', '音声'], ko: ['음소거', '볼륨', '소리'], zh: ['静音', '音量', '声音'], 'zh-Hant': ['靜音', '音量', '聲音'],
  ca: ['Silencia', 'Volum', 'So'],
};

/**
 * Sound controls for a background video (render version 27): a mute button
 * (aria-pressed while muted) and a volume slider, hidden until the runtime has
 * a playing video to control. The video always starts muted; with
 * `startMuted` false the runtime turns the sound on at the visitor's first
 * click, tap or key press, because browsers allow sound only after one.
 */
export function videoSoundControlsHtml(language: unknown, startMuted: boolean): string {
  const [mute, volume, sound] = SOUND_TEXT[blockUiLanguage(language)];
  return `<div class="tr-video-sound" role="group" aria-label="${escapeAttr(sound)}"${startMuted ? '' : ' data-sound-start="on"'} hidden>`
    + `<button type="button" class="tr-video-mute" aria-pressed="true" aria-label="${escapeAttr(mute)}">${SOUND_OFF_ICON}</button>`
    + `<input type="range" class="tr-video-volume" min="0" max="100" step="5" value="0" aria-label="${escapeAttr(volume)}"></div>`;
}

/** A hero's background video file, or '' (YouTube and Vimeo addresses are not background videos). */
export function heroVideoFile(value: unknown): string {
  const address = mediaAddress(value);
  return !address || YOUTUBE.test(address) || VIMEO.test(address) ? '' : address;
}

/**
 * A hero's background video: a video file, muted and looping behind the text,
 * with the hero image as its poster and, with `pauseButton`, a pause button
 * the runtime reveals (from render version 27 only when the hero turns it on),
 * and with `sound` the sound controls (render version 27).
 * YouTube and Vimeo addresses are not background videos and render nothing.
 *
 * With `video_phone` (every render version: the markup is unchanged until it
 * is set) the browser picks the file from <source media> while it parses the
 * page, so the video starts as early as with `src` and a phone never
 * downloads the large file. The large file comes first: a browser that
 * ignores `media` on video sources (Chrome before 120) plays it everywhere,
 * as without a phone video, instead of a small file on a large screen.
 */
export function heroVideoHtml(data: Data, language: unknown, pauseButton = true, sound?: { startMuted: boolean }): string {
  const address = heroVideoFile(data.video_url);
  if (!address) return '';
  const text = TEXT[blockUiLanguage(language)];
  const poster = mediaAddress(data.image);
  const phone = heroVideoFile(data.video_phone);
  const sources = phone && phone !== address ? `<source src="${escapeAttr(address)}" media="(min-width: 768px)" /><source src="${escapeAttr(phone)}" />` : '';
  return `<video class="block-hero-video"${sources ? '' : ` src="${escapeAttr(address)}"`}${poster ? ` poster="${escapeAttr(poster)}"` : ''} autoplay muted loop playsinline preload="metadata" aria-hidden="true">${sources}</video>`
    + (!pauseButton ? '' : `<button type="button" class="block-hero-video-toggle" data-label-pause="${escapeAttr(text.pause)}" data-label-play="${escapeAttr(text.play)}" aria-label="${escapeAttr(text.pause)}" hidden>${PAUSE_ICON}</button>`)
    + (sound ? videoSoundControlsHtml(language, sound.startMuted) : '');
}

/**
 * A testimonial rating (0–5) as whole stars with a matching text
 * alternative: what a sighted visitor counts and what a screen reader says
 * are the same number.
 */
export function ratingHtml(rating: unknown, language: unknown): string {
  if (typeof rating !== 'number' || !Number.isFinite(rating)) return '';
  const stars = Math.min(5, Math.round(rating));
  if (stars <= 0) return '';
  const lang = blockUiLanguage(language);
  return `<p class="block-testimonial-rating" role="img" aria-label="${escapeAttr(TEXT[lang].rating(String(stars)))}">${'★'.repeat(stars)}${'☆'.repeat(5 - stars)}</p>`;
}

const ARROW_LEFT = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m15 18-6-6 6-6"/></svg>';
const ARROW_RIGHT = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m9 18 6-6-6-6"/></svg>';

/**
 * Carousel controls, hidden until the runtime has something to control.
 * Without JavaScript the track still scrolls and these stay hidden.
 */
export function carouselControlsHtml(data: Data, count: number, language: unknown): string {
  const arrows = data.show_arrows !== false;
  const dots = data.show_dots !== false;
  const autoplay = data.autoplay === true;
  if (count < 2 || (!arrows && !dots && !autoplay)) return '';
  const text = TEXT[blockUiLanguage(language)];
  const parts: string[] = [];
  if (autoplay) parts.push(`<button type="button" class="tr-carousel-button" data-carousel-pause data-label-pause="${escapeAttr(text.pauseSlides)}" data-label-play="${escapeAttr(text.playSlides)}" aria-label="${escapeAttr(text.pauseSlides)}">${PAUSE_ICON}</button>`);
  if (arrows) parts.push(`<button type="button" class="tr-carousel-button" data-carousel-prev aria-label="${escapeAttr(text.previous)}">${ARROW_LEFT}</button>`);
  if (dots) {
    parts.push(`<div class="tr-carousel-dots">${Array.from({ length: Math.min(count, 50) }, (_, i) =>
      `<button type="button" class="tr-carousel-dot" data-carousel-to="${i}" aria-label="${escapeAttr(`${text.item} ${i + 1}`)}"></button>`).join('')}</div>`);
  }
  if (arrows) parts.push(`<button type="button" class="tr-carousel-button" data-carousel-next aria-label="${escapeAttr(text.next)}">${ARROW_RIGHT}</button>`);
  return `<div class="tr-carousel-controls" hidden>${parts.join('')}</div>`;
}

export function carouselRegionLabel(language: unknown): string {
  return TEXT[blockUiLanguage(language)].carousel;
}

/** Runtime for the hero background video's pause button. */
export const HERO_VIDEO_RUNTIME = String.raw`
window.TyperollBlocks.register('core/hero', function (el) {
  var video = el.querySelector(':scope > .block-hero-video');
  var toggle = el.querySelector(':scope > .block-hero-video-toggle');
  if (!video || !toggle) return;
  // Reduced motion: CSS hides the video; stop it downloading and playing too.
  if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) { video.removeAttribute('autoplay'); video.pause(); return; }
  var PAUSE = ${JSON.stringify(PAUSE_ICON)}, PLAY = ${JSON.stringify(PLAY_ICON)};
  function show(paused) { toggle.setAttribute('aria-label', paused ? toggle.dataset.labelPlay : toggle.dataset.labelPause); toggle.innerHTML = paused ? PLAY : PAUSE; }
  toggle.hidden = false;
  toggle.addEventListener('click', function () {
    if (video.paused) { var played = video.play(); if (played && played.catch) played.catch(function () {}); show(false); }
    else { video.pause(); show(true); }
  });
});
`;

/**
 * Runtime for the hero background video from render version 27, where the
 * pause button is optional: reduced motion stops the video with or without
 * a button.
 */
export const HERO_VIDEO_OPTIONAL_PAUSE_RUNTIME = String.raw`
window.TyperollBlocks.register('core/hero', function (el) {
  var video = el.querySelector(':scope > .block-hero-video');
  if (!video) return;
  // Reduced motion: CSS hides the video; stop it downloading and playing too.
  if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) { video.removeAttribute('autoplay'); video.pause(); return; }
  var toggle = el.querySelector(':scope > .block-hero-video-toggle');
  if (!toggle) return;
  var PAUSE = ${JSON.stringify(PAUSE_ICON)}, PLAY = ${JSON.stringify(PLAY_ICON)};
  function show(paused) { toggle.setAttribute('aria-label', paused ? toggle.dataset.labelPlay : toggle.dataset.labelPause); toggle.innerHTML = paused ? PLAY : PAUSE; }
  toggle.hidden = false;
  toggle.addEventListener('click', function () {
    if (video.paused) { var played = video.play(); if (played && played.catch) played.catch(function () {}); show(false); }
    else { video.pause(); show(true); }
  });
});
`;

/** Runtime for repeater carousels: arrows, dots and autoplay with pause. */
export const CAROUSEL_RUNTIME = String.raw`
window.TyperollBlocks.register('core/repeater', function (el) {
  var track = el.querySelector(':scope > .tr-carousel-track');
  var controls = el.querySelector(':scope > .tr-carousel-controls');
  if (!track || !controls) return;
  var items = Array.prototype.slice.call(track.children);
  if (items.length < 2) return;
  var reduced = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var prev = controls.querySelector('[data-carousel-prev]');
  var next = controls.querySelector('[data-carousel-next]');
  var pause = controls.querySelector('[data-carousel-pause]');
  var dots = Array.prototype.slice.call(controls.querySelectorAll('[data-carousel-to]'));
  var PAUSE = ${JSON.stringify(PAUSE_ICON)}, PLAY = ${JSON.stringify(PLAY_ICON)};
  // Distances run from the start edge, so right-to-left tracks (negative
  // offsets and scrollLeft) use the same arithmetic.
  var rtl = getComputedStyle(track).direction === 'rtl';
  function position(i) { var offset = items[i].offsetLeft - items[0].offsetLeft; return rtl ? -offset : offset; }
  function maxScroll() { return track.scrollWidth - track.clientWidth; }
  function scrolled() { return Math.abs(track.scrollLeft); }
  function current() {
    var best = 0, distance = Infinity;
    for (var i = 0; i < items.length; i++) { var d = Math.abs(Math.min(position(i), maxScroll()) - scrolled()); if (d < distance - 1) { distance = d; best = i; } }
    return best;
  }
  function go(i) { var distance = Math.min(position(Math.max(0, Math.min(items.length - 1, i))), maxScroll()); track.scrollTo({ left: rtl ? -distance : distance, behavior: reduced ? 'auto' : 'smooth' }); }
  function update() {
    var at = current();
    if (prev) prev.disabled = scrolled() <= 1;
    if (next) next.disabled = scrolled() >= maxScroll() - 1;
    dots.forEach(function (dot, i) { if (i === at) dot.setAttribute('aria-current', 'true'); else dot.removeAttribute('aria-current'); });
  }
  if (prev) prev.addEventListener('click', function () { go(current() - 1); });
  if (next) next.addEventListener('click', function () { go(current() + 1); });
  dots.forEach(function (dot) { dot.addEventListener('click', function () { go(Number(dot.dataset.carouselTo)); }); });
  var frame = 0;
  track.addEventListener('scroll', function () { if (!frame) frame = requestAnimationFrame(function () { frame = 0; update(); }); }, { passive: true });
  window.addEventListener('resize', update);
  controls.hidden = false;
  update();
  // Autoplay advances every 5 s and stops while the visitor points at or
  // focuses the carousel, while the tab is hidden, after they press pause,
  // and entirely when they prefer reduced motion.
  if (!pause) return;
  if (reduced || el.dataset.carouselAutoplay !== 'true') { pause.hidden = true; return; }
  var stopped = false, hovering = false, focused = false;
  function show() { pause.setAttribute('aria-label', stopped ? pause.dataset.labelPlay : pause.dataset.labelPause); pause.innerHTML = stopped ? PLAY : PAUSE; }
  pause.addEventListener('click', function () { stopped = !stopped; show(); });
  el.addEventListener('mouseenter', function () { hovering = true; });
  el.addEventListener('mouseleave', function () { hovering = false; });
  el.addEventListener('focusin', function () { focused = true; });
  el.addEventListener('focusout', function (event) { if (!el.contains(event.relatedTarget)) focused = false; });
  setInterval(function () {
    if (stopped || hovering || focused || document.hidden || !el.isConnected) return;
    if (scrolled() >= maxScroll() - 1) go(0); else go(current() + 1);
  }, 5000);
});
`;

/**
 * From version 14 the controls show only while the track scrolls: when every
 * card fits, there is nothing to page through.
 */
export const CAROUSEL_RUNTIME_V14 = CAROUSEL_RUNTIME
  .replace('  function update() {\n    var at = current();', '  function update() {\n    controls.hidden = maxScroll() <= 1;\n    var at = current();')
  .replace('  controls.hidden = false;\n  update();', '  update();');

/**
 * Provider connections start only after an explicit visitor action. No automatic thumbnails.
 * Focus moves onto the player that replaces the link, and the player stays in
 * the tab order (no tabindex="-1", which keeps keyboards out of its controls).
 */
export const VIDEO_FACADE_RUNTIME = String.raw`
window.TyperollBlocks.register('core/video', function (el) {
  var button = el.querySelector('.tr-video-facade[data-video-src]');
  if (!button) return;
  button.setAttribute('role', 'button');
  button.addEventListener('keydown', function (event) { if (event.key === ' ') { event.preventDefault(); button.click(); } });
  button.addEventListener('click', function (event) {
    event.preventDefault();
    var url;
    try { url = new URL(button.dataset.videoSrc); } catch (_) { return; }
    if (url.protocol !== 'https:' || !['www.youtube-nocookie.com','player.vimeo.com'].includes(url.hostname)) return;
    var frame = document.createElement('iframe');
    frame.src = url.href; frame.title = button.dataset.videoTitle || 'Video';
    frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    frame.allowFullscreen = true; frame.referrerPolicy = 'strict-origin-when-cross-origin';
    button.replaceWith(frame); frame.focus();
  }, {once:true});
});
`;
