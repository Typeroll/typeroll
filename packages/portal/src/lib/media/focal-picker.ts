import type { FocalPoint } from '@typeroll/shared';
import { el } from './dialog-kit';

const CSS = `
.tr-focal{display:grid;gap:.5rem;justify-items:start;min-width:0}
.tr-focal__stage{position:relative;display:inline-block;max-width:100%;cursor:crosshair;line-height:0;border-radius:8px;overflow:hidden;background:#52525b}
.tr-focal__stage img{display:block;max-width:100%;max-height:min(45vh,20rem);width:auto;height:auto;user-select:none;-webkit-user-drag:none}
.tr-focal__stage--empty{width:min(100%,16rem);aspect-ratio:16/9}
.tr-focal__dot{position:absolute;width:44px;height:44px;margin:-22px 0 0 -22px;padding:0;border:0;background:none;cursor:grab;touch-action:none;display:grid;place-items:center;min-height:0}
.tr-focal__dot::before{content:"";width:22px;height:22px;border-radius:50%;border:3px solid #fff;background:rgba(37,99,235,.75);box-shadow:0 0 0 2px #18181b}
.tr-focal__dot:focus-visible{outline:none}
.tr-focal__dot:focus-visible::before{box-shadow:0 0 0 2px #18181b,0 0 0 6px #818cf8}
.tr-focal__help{margin:0;font-size:.8rem;line-height:1.4}
`;

const clamp = (value: number) => Math.min(100, Math.max(0, Math.round(value)));
let pickers = 0;

export interface FocalPicker {
  element: HTMLElement;
  /** Shows another point without reporting it. */
  set(point: FocalPoint): void;
}

/**
 * Mark the most important spot of a picture: click or tap it, drag the marker,
 * or move it with the arrow keys (Shift for larger steps). Without a picture
 * an empty frame stands in, for a setting shared by many pictures.
 * `onPick` gets the point after each finished change.
 */
export function focalPicker(options: { src?: string; value: FocalPoint; onPick: (point: FocalPoint) => void; onMove?: (point: FocalPoint) => void }): FocalPicker {
  if (!document.getElementById('tr-focal-css')) {
    const style = el('style'); style.id = 'tr-focal-css'; style.textContent = CSS; document.head.append(style);
  }
  let point = options.value;
  const root = el('div', 'tr-focal');
  const stage = el('div', options.src ? 'tr-focal__stage' : 'tr-focal__stage tr-focal__stage--empty');
  if (options.src) {
    const image = el('img'); image.src = options.src; image.alt = ''; image.draggable = false;
    stage.append(image);
  }
  const dot = el('button', 'tr-focal__dot'); dot.type = 'button';
  const help = el('p', 'tr-focal__help', 'Click the most important spot, or drag the marker. The arrow keys move it too.');
  help.id = `tr-focal-help-${++pickers}`;
  dot.setAttribute('aria-describedby', help.id);
  stage.append(dot); root.append(stage, help);

  const draw = () => {
    dot.style.left = `${point.x}%`; dot.style.top = `${point.y}%`;
    dot.setAttribute('aria-label', `Focal point: ${point.x}% from the left, ${point.y}% from the top`);
  };
  const move = (next: FocalPoint) => { point = { x: clamp(next.x), y: clamp(next.y) }; draw(); options.onMove?.(point); };
  const at = (event: MouseEvent) => {
    const box = stage.getBoundingClientRect();
    return { x: (event.clientX - box.left) / box.width * 100, y: (event.clientY - box.top) / box.height * 100 };
  };
  // A click rather than a press, so a finger can still scroll the panel over the picture.
  stage.addEventListener('click', (event) => { if (event.target !== dot) { move(at(event)); options.onPick(point); dot.focus({ preventScroll: true }); } });
  let dragging = false;
  dot.addEventListener('pointerdown', (event) => { dragging = true; try { dot.setPointerCapture(event.pointerId); } catch { /* a pointer the browser no longer tracks */ } });
  dot.addEventListener('pointermove', (event) => { if (dragging) move(at(event)); });
  const release = () => { if (dragging) { dragging = false; options.onPick(point); } };
  dot.addEventListener('pointerup', release); dot.addEventListener('pointercancel', release);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => { if (timer) { clearTimeout(timer); timer = undefined; options.onPick(point); } };
  dot.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 10 : 1;
    const delta = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] } as Record<string, [number, number]>)[event.key];
    if (!delta) return;
    event.preventDefault(); event.stopPropagation();
    move({ x: point.x + delta[0], y: point.y + delta[1] });
    clearTimeout(timer); timer = setTimeout(flush, 500);
  });
  dot.addEventListener('blur', flush);
  draw();
  return { element: root, set(next) { point = next; draw(); } };
}
