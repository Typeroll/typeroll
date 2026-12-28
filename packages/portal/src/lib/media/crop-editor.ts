import { button, el } from './dialog-kit';
import { mediaT, type MediaKey } from './media-words';

/** A crop in the picture's own pixels. */
export interface CropRect { x: number; y: number; w: number; h: number }
export interface Size { width: number; height: number }

/** Most browsers, iOS Safari above all, refuse canvases larger than this. */
export const MAX_CANVAS_PIXELS = 16_000_000;
const PREVIEW_WIDTH = 1600;
/** A shape's name: a key of the media words, or the ratio itself. */
const SHAPES: Array<[MediaKey | `${number}:${number}`, number | 'original' | 'exact']> = [
  ['media.crop.original', 'original'], ['media.crop.square', 1], ['4:5', 4 / 5], ['3:2', 3 / 2], ['16:9', 16 / 9], ['9:16', 9 / 16], ['media.crop.exact_size', 'exact'],
];
const shapeName = (name: (typeof SHAPES)[number][0]) => name.startsWith('media.') ? mediaT(name as MediaKey) : name;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The largest crop of `aspect` (width / height) the picture covers, centred on `around` (the picture's centre by default). */
export function coverCrop(picture: Size, aspect: number, around?: { x: number; y: number }): CropRect {
  const w = Math.min(picture.width, picture.height * aspect), h = w / aspect;
  const cx = around?.x ?? picture.width / 2, cy = around?.y ?? picture.height / 2;
  return { x: clamp(cx - w / 2, 0, picture.width - w), y: clamp(cy - h / 2, 0, picture.height - h), w, h };
}

/** Moves the picture under the frame: the crop moves the other way, and stays on the picture. */
export function panCrop(rect: CropRect, dx: number, dy: number, picture: Size): CropRect {
  return { ...rect, x: clamp(rect.x - dx, 0, picture.width - rect.w), y: clamp(rect.y - dy, 0, picture.height - rect.h) };
}

/**
 * Scales the picture under the frame by `factor` (above 1 enlarges it, so the
 * crop takes less of it), keeping the point `around` (picture pixels) where it
 * is, the crop between `minWidth` and the whole picture.
 */
export function zoomCrop(rect: CropRect, factor: number, picture: Size, minWidth: number, around?: { x: number; y: number }): CropRect {
  const aspect = rect.w / rect.h;
  const maxWidth = Math.min(picture.width, picture.height * aspect);
  const w = clamp(rect.w / factor, Math.min(minWidth, maxWidth), maxWidth), h = w / aspect;
  const point = around ?? { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
  const ratio = w / rect.w;
  return { x: clamp(point.x - (point.x - rect.x) * ratio, 0, picture.width - w), y: clamp(point.y - (point.y - rect.y) * ratio, 0, picture.height - h), w, h };
}

/** Whole pixels, inside the picture. */
export function roundCrop(rect: CropRect, picture: Size): CropRect {
  const x = clamp(Math.round(rect.x), 0, picture.width - 1), y = clamp(Math.round(rect.y), 0, picture.height - 1);
  return { x, y, w: clamp(Math.round(rect.w), 1, picture.width - x), h: clamp(Math.round(rect.h), 1, picture.height - y) };
}

/**
 * The size the crop is written at: an exact size when one is asked for,
 * otherwise the crop's own pixels; either way made smaller when a browser
 * could not draw it.
 */
export function outputSize(rect: CropRect, exact?: Size | null): Size & { scaled: boolean; enlarged: boolean } {
  const wanted = exact ?? { width: Math.round(rect.w), height: Math.round(rect.h) };
  const enlarged = Boolean(exact && (exact.width > rect.w + 0.5 || exact.height > rect.h + 0.5));
  const area = wanted.width * wanted.height;
  if (area <= MAX_CANVAS_PIXELS) return { ...wanted, scaled: false, enlarged };
  const scale = Math.sqrt(MAX_CANVAS_PIXELS / area);
  return { width: Math.floor(wanted.width * scale), height: Math.floor(wanted.height * scale), scaled: true, enlarged };
}

/** Draws the crop at its output size and encodes it; the blob's type is what the browser actually wrote. */
export async function exportCrop(source: CanvasImageSource, rect: CropRect, type: string, exact?: Size | null, quality = 0.92): Promise<Blob> {
  const size = outputSize(rect, exact);
  const canvas = el('canvas'); canvas.width = size.width; canvas.height = size.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error(mediaT('media.crop.unsupported'));
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, rect.x, rect.y, rect.w, rect.h, 0, 0, size.width, size.height);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, quality));
  if (!blob) throw new Error(mediaT('media.crop.failed'));
  return blob;
}

export interface CropEditor {
  element: HTMLElement;
  crop(): CropRect;
  /** The exact output size asked for, or null for the crop's own pixels. */
  exact(): Size | null;
  /** True while nothing is cut off and no size is asked for. */
  whole(): boolean;
}

let editors = 0;

/**
 * Crop by moving the picture under a fixed frame: drag it, pinch or scroll to
 * scale it, or use the arrow keys and + and −. The frame has a shape, or an
 * exact size in pixels that the crop is written at.
 */
export function cropEditor(image: CanvasImageSource & { width: number; height: number }): CropEditor {
  const picture = { width: image.width, height: image.height };
  const id = ++editors;
  let aspect = picture.width / picture.height;
  let exact: Size | null = null;
  let rect = coverCrop(picture, aspect);
  const minWidth = () => Math.max(16, Math.min(picture.width, picture.height * aspect) / 20);

  const root = el('div', 'tr-crop');
  const shapes = el('div', 'tr-mp__kinds'); shapes.setAttribute('role', 'group'); shapes.setAttribute('aria-label', mediaT('media.crop.shape'));
  const exactRow = el('div', 'tr-crop__exact'); exactRow.hidden = true;
  const number = (text: string) => {
    const wrap = el('label', 'tr-crop__number');
    const input = el('input'); input.type = 'number'; input.inputMode = 'numeric'; input.min = '1'; input.max = '8000'; input.step = '1';
    wrap.append(el('span', '', `${text} (px)`), input);
    return { wrap, input };
  };
  const exactWidth = number(mediaT('media.crop.width')), exactHeight = number(mediaT('media.crop.height'));
  exactRow.append(exactWidth.wrap, el('span', 'tr-crop__times', '×'), exactHeight.wrap);

  const stage = el('div', 'tr-crop__stage');
  stage.tabIndex = 0; stage.setAttribute('role', 'application');
  stage.setAttribute('aria-roledescription', 'crop'); stage.setAttribute('aria-describedby', `tr-crop-help-${id}`);
  const canvas = el('canvas', 'tr-crop__picture');
  const scale = Math.min(1, PREVIEW_WIDTH / picture.width);
  canvas.width = Math.max(1, Math.round(picture.width * scale)); canvas.height = Math.max(1, Math.round(picture.height * scale));
  canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
  const frame = el('div', 'tr-crop__frame'); frame.setAttribute('aria-hidden', 'true');
  stage.append(canvas, frame);
  const zoom = el('input', 'tr-crop__zoom'); zoom.type = 'range'; zoom.min = '0'; zoom.max = '1000'; zoom.step = '1';
  zoom.setAttribute('aria-label', mediaT('media.crop.scale'));
  const help = el('p', 'tr-crop__help', mediaT('media.crop.help'));
  help.id = `tr-crop-help-${id}`;
  const size = el('p', 'tr-crop__size'); size.setAttribute('aria-live', 'polite');
  root.append(shapes, exactRow, stage, zoom, size, help);

  // Frame inside the stage, in stage pixels; the picture is laid out around it.
  const layout = () => {
    const width = stage.clientWidth || 320;
    const height = Math.min(Math.max(220, width * 0.75), (typeof innerHeight === 'number' ? innerHeight : 800) * 0.5);
    stage.style.height = `${Math.round(height)}px`;
    const pad = 16;
    let fw = width - pad * 2, fh = fw / aspect;
    if (fh > height - pad * 2) { fh = height - pad * 2; fw = fh * aspect; }
    return { fw, fh, left: (width - fw) / 2, top: (height - fh) / 2 };
  };
  const render = () => {
    const box = layout();
    const k = box.fw / rect.w;
    frame.style.cssText = `left:${box.left}px;top:${box.top}px;width:${box.fw}px;height:${box.fh}px`;
    canvas.style.width = `${picture.width * k}px`; canvas.style.height = `${picture.height * k}px`;
    canvas.style.transform = `translate(${box.left - rect.x * k}px, ${box.top - rect.y * k}px)`;
    const max = Math.min(picture.width, picture.height * aspect);
    zoom.value = String(Math.round((Math.log(max / rect.w) / Math.log(max / minWidth() || 2)) * 1000) || 0);
    const out = outputSize(roundCrop(rect, picture), exact);
    size.textContent = `${out.width} × ${out.height} px${out.enlarged ? ` — ${mediaT('media.crop.enlarged')}` : ''}${out.scaled ? ` (${mediaT('media.crop.scaled')})` : ''}`;
    stage.setAttribute('aria-label', mediaT('media.crop.size_label', { width: out.width, height: out.height }));
  };
  const setShape = (value: number | 'original' | 'exact') => {
    exactRow.hidden = value !== 'exact';
    if (value === 'exact') {
      if (!exactWidth.input.value) { const r = roundCrop(rect, picture); exactWidth.input.value = String(r.w); exactHeight.input.value = String(r.h); }
      applyExact();
      return;
    }
    exact = null;
    aspect = value === 'original' ? picture.width / picture.height : value;
    rect = coverCrop(picture, aspect, { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 });
    render();
  };
  const applyExact = () => {
    const width = Math.round(Number(exactWidth.input.value)), height = Math.round(Number(exactHeight.input.value));
    if (!(width >= 1 && height >= 1 && width <= 8000 && height <= 8000)) return;
    exact = { width, height };
    aspect = width / height;
    const centre = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
    // As close as possible to the asked size without enlarging, else the whole picture.
    const cover = coverCrop(picture, aspect, centre);
    rect = cover.w > width ? zoomCrop(cover, cover.w / width, picture, minWidth(), centre) : cover;
    render();
  };
  exactWidth.input.addEventListener('input', applyExact); exactHeight.input.addEventListener('input', applyExact);
  const shapeButtons = SHAPES.map(([label, value]) => {
    const node = button(shapeName(label));
    node.setAttribute('aria-pressed', String(value === 'original'));
    node.addEventListener('click', () => {
      for (const other of shapeButtons) other.setAttribute('aria-pressed', String(other === node));
      setShape(value);
    });
    shapes.append(node);
    return node;
  });

  const toPicture = (clientX: number, clientY: number) => {
    const bounds = stage.getBoundingClientRect(), box = layout(), k = box.fw / rect.w;
    return { x: rect.x + (clientX - bounds.left - box.left) / k, y: rect.y + (clientY - bounds.top - box.top) / k };
  };
  const pointers = new Map<number, { x: number; y: number }>();
  let pinch: { distance: number; rect: CropRect } | null = null;
  const spread = () => { const [a, b] = [...pointers.values()]; return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0; };
  stage.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    try { stage.setPointerCapture(event.pointerId); } catch { /* a pointer the browser no longer tracks */ }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size === 2) pinch = { distance: spread() || 1, rect: { ...rect } };
    stage.focus({ preventScroll: true });
  });
  stage.addEventListener('pointermove', (event) => {
    const last = pointers.get(event.pointerId);
    if (!last) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinch && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      rect = zoomCrop(pinch.rect, spread() / pinch.distance, picture, minWidth(), toPicture((a!.x + b!.x) / 2, (a!.y + b!.y) / 2));
    } else if (pointers.size === 1) {
      const k = layout().fw / rect.w;
      rect = panCrop(rect, (event.clientX - last.x) / k, (event.clientY - last.y) / k, picture);
    }
    render();
  });
  const release = (event: PointerEvent) => { pointers.delete(event.pointerId); if (pointers.size < 2) pinch = null; };
  stage.addEventListener('pointerup', release); stage.addEventListener('pointercancel', release);
  stage.addEventListener('wheel', (event) => {
    event.preventDefault();
    rect = zoomCrop(rect, event.deltaY < 0 ? 1.08 : 1 / 1.08, picture, minWidth(), toPicture(event.clientX, event.clientY));
    render();
  }, { passive: false });
  stage.addEventListener('keydown', (event) => {
    const move = ({ ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] } as Record<string, number[]>)[event.key];
    if (move) { event.preventDefault(); rect = panCrop(rect, move[0]! * rect.w / 50, move[1]! * rect.h / 50, picture); render(); return; }
    if (event.key === '+' || event.key === '=') { event.preventDefault(); rect = zoomCrop(rect, 1.1, picture, minWidth()); render(); }
    if (event.key === '-' || event.key === '_') { event.preventDefault(); rect = zoomCrop(rect, 1 / 1.1, picture, minWidth()); render(); }
  });
  zoom.addEventListener('input', () => {
    const max = Math.min(picture.width, picture.height * aspect);
    const width = max / Math.pow(max / minWidth(), Number(zoom.value) / 1000);
    rect = zoomCrop(rect, rect.w / width, picture, minWidth());
    render();
  });
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => render()).observe(stage);
  queueMicrotask(render);

  return {
    element: root,
    crop: () => roundCrop(rect, picture),
    exact: () => exact,
    whole: () => { const r = roundCrop(rect, picture); return !exact && r.x === 0 && r.y === 0 && r.w === picture.width && r.h === picture.height; },
  };
}
