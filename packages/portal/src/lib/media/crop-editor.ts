import { button, el } from './dialog-kit';

/** A crop in the picture's own pixels. */
export interface CropRect { x: number; y: number; w: number; h: number }

const ASPECTS: Array<[string, number | 'original' | null]> = [
  ['Free', null], ['Original', 'original'], ['Square', 1], ['4:5', 4 / 5], ['3:2', 3 / 2], ['16:9', 16 / 9], ['9:16', 9 / 16],
];
/** Most browsers, iOS Safari above all, refuse canvases larger than this. */
export const MAX_CANVAS_PIXELS = 16_000_000;
const PREVIEW_WIDTH = 1600;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * The largest rectangle of `aspect` (width / height) centred on `around`
 * that fits the picture.
 */
export function fitAspect(width: number, height: number, aspect: number, around?: CropRect): CropRect {
  let w = width, h = w / aspect;
  if (h > height) { h = height; w = h * aspect; }
  const cx = around ? around.x + around.w / 2 : width / 2, cy = around ? around.y + around.h / 2 : height / 2;
  return { x: clamp(cx - w / 2, 0, width - w), y: clamp(cy - h / 2, 0, height - h), w, h };
}

/**
 * Resizes a crop by dragging one corner, the opposite corner fixed, keeping
 * the aspect when there is one, inside the picture and at least `min` wide.
 */
export function resizeCrop(start: CropRect, corner: 'nw' | 'ne' | 'sw' | 'se', dx: number, dy: number, bounds: { width: number; height: number }, aspect: number | null, min = 16): CropRect {
  const west = corner.includes('w'), north = corner.includes('n');
  const fixedX = west ? start.x + start.w : start.x, fixedY = north ? start.y + start.h : start.y;
  const roomX = west ? fixedX : bounds.width - fixedX, roomY = north ? fixedY : bounds.height - fixedY;
  let w = clamp(start.w + (west ? -dx : dx), min, roomX);
  let h = clamp(start.h + (north ? -dy : dy), min, roomY);
  if (aspect) {
    // Follow the larger movement, then fit both within the room on that side.
    if (Math.abs(dx) * start.h >= Math.abs(dy) * start.w) h = w / aspect; else w = h * aspect;
    if (w > roomX) { w = roomX; h = w / aspect; }
    if (h > roomY) { h = roomY; w = h * aspect; }
    if (w < min) { w = min; h = w / aspect; }
  }
  return { x: west ? fixedX - w : fixedX, y: north ? fixedY - h : fixedY, w, h };
}

/** Whole pixels, inside the picture. */
export function roundCrop(rect: CropRect, width: number, height: number): CropRect {
  const x = clamp(Math.round(rect.x), 0, width - 1), y = clamp(Math.round(rect.y), 0, height - 1);
  return { x, y, w: clamp(Math.round(rect.w), 1, width - x), h: clamp(Math.round(rect.h), 1, height - y) };
}

/** The output size of a crop, scaled down when the canvas would be too large. */
export function outputSize(rect: CropRect): { width: number; height: number; scaled: boolean } {
  const area = rect.w * rect.h;
  if (area <= MAX_CANVAS_PIXELS) return { width: Math.round(rect.w), height: Math.round(rect.h), scaled: false };
  const scale = Math.sqrt(MAX_CANVAS_PIXELS / area);
  return { width: Math.floor(rect.w * scale), height: Math.floor(rect.h * scale), scaled: true };
}

/** Draws the crop and encodes it; the type is what the browser actually wrote. */
export async function exportCrop(source: CanvasImageSource, rect: CropRect, type: string, quality = 0.92): Promise<Blob> {
  const size = outputSize(rect);
  const canvas = el('canvas'); canvas.width = size.width; canvas.height = size.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This browser cannot crop pictures.');
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, rect.x, rect.y, rect.w, rect.h, 0, 0, size.width, size.height);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, quality));
  if (!blob) throw new Error('The cropped picture could not be made. Try a smaller crop.');
  return blob;
}

export interface CropEditor {
  element: HTMLElement;
  crop(): CropRect;
  /** True while the crop is the whole picture. */
  whole(): boolean;
}

/**
 * Crop by hand: drag the frame to move it, its corners to resize it, or use
 * the arrow keys (Shift and an arrow key resize). A shape keeps the frame's
 * aspect. Touch, pen and mouse alike.
 */
export function cropEditor(image: CanvasImageSource & { width: number; height: number }, onChange?: (rect: CropRect) => void): CropEditor {
  const width = image.width, height = image.height;
  let rect: CropRect = { x: 0, y: 0, w: width, h: height };
  let aspect: number | null = null;

  const root = el('div', 'tr-crop');
  const shapes = el('div', 'tr-mp__kinds'); shapes.setAttribute('role', 'group'); shapes.setAttribute('aria-label', 'Shape of the crop');
  const stage = el('div', 'tr-crop__stage');
  const canvas = el('canvas', 'tr-crop__image');
  const scale = Math.min(1, PREVIEW_WIDTH / width);
  canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
  canvas.setAttribute('aria-hidden', 'true');
  const frame = el('div', 'tr-crop__frame');
  frame.tabIndex = 0; frame.setAttribute('role', 'img');
  const corners = (['nw', 'ne', 'sw', 'se'] as const).map(corner => {
    const handle = el('span', `tr-crop__handle tr-crop__handle--${corner}`); handle.dataset.corner = corner; return handle;
  });
  frame.append(...corners);
  stage.append(canvas, frame);
  const size = el('p', 'tr-crop__size'); size.setAttribute('aria-live', 'polite');
  const reset = button('Whole picture');
  const tools = el('div', 'tr-crop__tools'); tools.append(size, reset);

  const render = () => {
    frame.style.left = `${(rect.x / width) * 100}%`; frame.style.top = `${(rect.y / height) * 100}%`;
    frame.style.width = `${(rect.w / width) * 100}%`; frame.style.height = `${(rect.h / height) * 100}%`;
    const out = outputSize(roundCrop(rect, width, height));
    size.textContent = `${out.width} × ${out.height} px${out.scaled ? ' (made smaller to fit the browser)' : ''}`;
    frame.setAttribute('aria-label', `Crop: ${out.width} × ${out.height} pixels. Arrow keys move it; Shift and an arrow key change its size.`);
    reset.disabled = rect.x === 0 && rect.y === 0 && rect.w === width && rect.h === height;
    onChange?.(roundCrop(rect, width, height));
  };
  const setAspect = (value: number | null) => {
    aspect = value;
    if (value) rect = fitAspect(width, height, value, rect);
    render();
  };
  const shapeButtons = ASPECTS.map(([label, value]) => {
    const node = button(label);
    node.setAttribute('aria-pressed', String(value === null));
    node.addEventListener('click', () => {
      for (const other of shapeButtons) other.setAttribute('aria-pressed', String(other === node));
      setAspect(value === 'original' ? width / height : value);
    });
    shapes.append(node);
    return node;
  });
  reset.addEventListener('click', () => {
    rect = aspect ? fitAspect(width, height, aspect) : { x: 0, y: 0, w: width, h: height };
    render();
  });

  let drag: { id: number; x: number; y: number; start: CropRect; corner: 'nw' | 'ne' | 'sw' | 'se' | null } | null = null;
  frame.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    try { frame.setPointerCapture(event.pointerId); } catch { /* a pointer the browser no longer tracks */ }
    const corner = (event.target as HTMLElement).dataset?.corner as 'nw' | 'ne' | 'sw' | 'se' | undefined;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, start: { ...rect }, corner: corner ?? null };
    frame.focus({ preventScroll: true });
  });
  frame.addEventListener('pointermove', (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const shown = stage.getBoundingClientRect();
    if (!shown.width || !shown.height) return;
    const dx = ((event.clientX - drag.x) / shown.width) * width, dy = ((event.clientY - drag.y) / shown.height) * height;
    rect = drag.corner
      ? resizeCrop(drag.start, drag.corner, dx, dy, { width, height }, aspect, Math.max(16, width / 100))
      : { ...drag.start, x: clamp(drag.start.x + dx, 0, width - drag.start.w), y: clamp(drag.start.y + dy, 0, height - drag.start.h) };
    render();
  });
  const end = (event: PointerEvent) => { if (drag?.id === event.pointerId) drag = null; };
  frame.addEventListener('pointerup', end); frame.addEventListener('pointercancel', end);
  frame.addEventListener('keydown', (event) => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!step) return;
    event.preventDefault();
    const dx = step[0]! * width / 100, dy = step[1]! * height / 100;
    rect = event.shiftKey
      ? resizeCrop(rect, 'se', dx, dy, { width, height }, aspect, Math.max(16, width / 100))
      : { ...rect, x: clamp(rect.x + dx, 0, width - rect.w), y: clamp(rect.y + dy, 0, height - rect.h) };
    render();
  });

  root.append(shapes, stage, tools);
  render();
  return {
    element: root,
    crop: () => roundCrop(rect, width, height),
    whole: () => { const r = roundCrop(rect, width, height); return r.x === 0 && r.y === 0 && r.w === width && r.h === height; },
  };
}
