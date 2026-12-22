/**
 * Shared pieces of the portal's media dialogs (the picker, editing, variants
 * and deleting): plain DOM, so they run in the editors and in app admins alike.
 */
export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};
export const button = (text: string, className = '') => { const node = el('button', className, text); node.type = 'button'; return node; };

export function injectMediaDialogStyles(): void {
  if (document.getElementById('tr-mp-css')) return;
  const style = el('style'); style.id = 'tr-mp-css'; style.textContent = CSS; document.head.append(style);
}

/**
 * Shows a modal dialog and resolves when it closes. `settle` decides the
 * value; Escape and abort resolve the fallback. Focus returns to the opener.
 */
export function modal<T>(dialog: HTMLDialogElement, fallback: T, signal?: AbortSignal) {
  injectMediaDialogStyles();
  const opener = document.activeElement as HTMLElement | null;
  let resolve!: (value: T) => void;
  const result = new Promise<T>((done) => { resolve = done; });
  let done = false;
  const settle = (value: T) => {
    if (done) return;
    done = true; resolve(value);
    if (dialog.open) dialog.close();
    dialog.remove();
    opener?.focus?.();
  };
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); if (!dialog.dataset.busy) settle(fallback); });
  signal?.addEventListener('abort', () => settle(fallback), { once: true });
  document.body.append(dialog);
  if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
  // On a touch screen the title takes the focus, not the Close button and its ring.
  const heading = dialog.querySelector<HTMLElement>('h2');
  if (heading && touchScreen()) { heading.tabIndex = -1; heading.focus(); }
  return { result, settle };
}

/** On a touch screen, focusing a text field opens the keyboard over the dialog. */
export const touchScreen = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

// margin:auto centres the modal: the UA sets it, but the portal's reset (`* { margin: 0 }`)
// removes it and pins the dialog to the top-left corner.
const CSS = `
.tr-mp{border:0;padding:0;margin:auto;border-radius:14px;width:min(64rem,calc(100vw - 2rem));max-width:none;max-height:calc(100vh - 2rem);height:min(44rem,calc(100vh - 2rem));
  box-shadow:0 24px 64px rgb(0 0 0/.25);background:#fff;color:#18181b;font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;overflow:hidden}
.tr-mp[open]{display:grid;grid-template-rows:auto auto 1fr auto}
.tr-mp::backdrop{background:rgb(24 24 27/.45)}
.tr-mp *{box-sizing:border-box}
.tr-mp [hidden]{display:none!important}
.tr-mp__head,.tr-mp__bar,.tr-mp__foot{display:flex;gap:.5rem;align-items:center;padding:.75rem 1rem}
.tr-mp__head{justify-content:space-between;border-bottom:1px solid #e4e4e7}
.tr-mp__head h2{font-size:1.0625rem;margin:0;color:inherit}
.tr-mp__bar{flex-wrap:wrap}
.tr-mp__search{flex:1 1 14rem;min-width:0;font:inherit;color:inherit;background:#fff;border:1px solid #d4d4d8;border-radius:8px;padding:.4375rem .625rem}
.tr-mp button{font:inherit;font-size:.875rem;border:1px solid #d4d4d8;background:#fff;color:inherit;border-radius:8px;padding:.375rem .75rem;cursor:pointer}
.tr-mp button:hover:not(:disabled){background:#f4f4f5}
.tr-mp button:disabled{opacity:.5;cursor:default}
.tr-mp :focus-visible{outline:2px solid #4f46e5;outline-offset:2px}
.tr-mp h2[tabindex="-1"]:focus,.tr-mp:focus,.tr-mp:focus-visible{outline:none}
.tr-mp__primary{background:#18181b!important;border-color:#18181b!important;color:#fff!important;font-weight:600}
.tr-mp__kinds{display:inline-flex;flex-wrap:wrap;gap:2px;padding:2px;background:#f4f4f5;border-radius:10px}
.tr-mp__kinds button{border:0;background:transparent;padding:.3125rem .75rem}
.tr-mp__kinds button[aria-pressed=true]{background:#fff;box-shadow:0 1px 2px rgb(0 0 0/.12);font-weight:600}
.tr-mp__body{overflow:auto;padding:.25rem 1rem 1rem;min-height:0}
.tr-mp__grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(8.5rem,1fr));gap:.75rem;list-style:none;margin:0;padding:0}
.tr-mp__tile{position:relative;display:grid;gap:.25rem;width:100%;padding:.375rem!important;text-align:start;border-radius:10px!important}
.tr-mp__tile[aria-selected=true]{border-color:#18181b!important;box-shadow:0 0 0 2px #18181b}
.tr-mp__tile[aria-disabled=true]{opacity:.5;cursor:not-allowed}
.tr-mp__thumb{position:relative;width:100%;aspect-ratio:1;border-radius:6px;background:#f4f4f5;display:grid;place-items:center;overflow:hidden;color:#52525b;font-weight:600;font-size:.75rem;letter-spacing:.04em}
.tr-mp__thumb img,.tr-mp__thumb video{width:100%;height:100%;object-fit:cover;display:block}
.tr-mp__thumb--graphic img{object-fit:contain;padding:10%}
.tr-mp__thumb--pdf{color:#b91c1c;background:#fef2f2}
.tr-mp__thumb--audio{color:#6d28d9;background:#f5f3ff}
.tr-mp__play{position:absolute;inset-inline-end:6px;inset-block-end:6px;display:grid;place-items:center;width:22px;height:22px;border-radius:999px;background:rgb(0 0 0/.6);color:#fff;font-size:10px}
.tr-mp__name{font-size:.75rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tr-mp__meta{font-size:.6875rem;color:#71717a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tr-mp__mark{position:absolute;bottom:.375rem;left:.375rem;font-size:.6875rem;font-weight:600;background:#18181b;color:#fff;border-radius:999px;padding:.0625rem .5rem}
.tr-mp__check{position:absolute;top:.625rem;left:.625rem;width:1.375rem;height:1.375rem;border-radius:999px;background:#18181b;color:#fff;display:none;place-items:center;font-size:.8125rem}
.tr-mp__tile[aria-selected=true] .tr-mp__check{display:grid}
.tr-mp__status{color:#52525b;font-size:.875rem;margin:.75rem 0 0}
.tr-mp__more{display:block;margin:1rem auto 0}
.tr-mp__foot{justify-content:flex-end;border-top:1px solid #e4e4e7}
.tr-mp__count{margin-inline-end:auto;color:#52525b;font-size:.875rem}
.tr-mp__up{display:grid;gap:1rem;max-width:40rem;margin:0 auto;padding-top:.75rem}
.tr-mp__preview{display:grid;place-items:center;background:#f4f4f5;border-radius:10px;overflow:hidden;min-height:8rem;max-height:40vh;color:#52525b;font-weight:600}
.tr-mp__preview img,.tr-mp__preview video{max-width:100%;max-height:40vh;display:block;object-fit:contain}
.tr-mp__preview audio{width:min(100% - 2rem,28rem);margin-block-end:1rem}
.tr-mp__field{display:grid;gap:.25rem}
.tr-mp__field label{font-weight:600;font-size:.875rem}
.tr-mp__field small{color:#52525b;font-size:.8125rem}
.tr-mp__name-row{display:flex;align-items:center;gap:.375rem}
.tr-mp__name-row input{flex:1;min-width:0}
.tr-mp__ext{color:#52525b}
.tr-mp__up input,.tr-mp__up textarea,.tr-md__fields input,.tr-md__fields textarea{font:inherit;color:inherit;background:#fff;border:1px solid #d4d4d8;border-radius:8px;padding:.5rem .625rem;width:100%}
.tr-mp__up textarea,.tr-md__fields textarea{min-height:4.5rem;resize:vertical}
.tr-mp__problem{margin:0;padding:.625rem .75rem;border-radius:8px;background:#fef2f2;color:#991b1b}
.tr-mp__warning{margin:0;padding:.625rem .75rem;border-radius:8px;background:#fffbeb;color:#92400e;border:1px solid #fcd34d}
.tr-mp__note{margin:0;padding:.625rem .75rem;border-radius:8px;background:#f4f4f5;color:#3f3f46}
.tr-mp__progress{display:grid;gap:.25rem;font-size:.875rem;color:#52525b}
.tr-mp__progress progress{width:100%;height:.5rem;accent-color:#18181b}
.tr-mp__actions{display:flex;gap:.5rem;justify-content:flex-end;flex-wrap:wrap}
@media (max-width:40rem){
  .tr-mp{width:100vw;height:100vh;height:100dvh;max-height:100dvh;border-radius:0;box-shadow:none}
  .tr-mp__grid{grid-template-columns:repeat(auto-fill,minmax(6.75rem,1fr));gap:.5rem}
  .tr-mp__foot{padding-bottom:max(.75rem,env(safe-area-inset-bottom))}
}
@media (pointer:coarse){
  .tr-mp button{min-height:2.75rem}
  .tr-mp__kinds button{min-height:2.5rem}
  .tr-mp__tile{min-height:0}
  /* 16px or more, or iOS zooms the page in on focus. */
  .tr-mp__search,.tr-mp__up input,.tr-mp__up textarea,.tr-md__fields input,.tr-md__fields textarea{font-size:16px}
}
.tr-mp--form{height:auto;max-height:calc(100vh - 2rem);width:min(40rem,calc(100vw - 2rem))}
.tr-mp--form[open]{grid-template-rows:auto 1fr}
.tr-mp--form .tr-mp__body{padding-bottom:1rem}
.tr-mp--form .tr-mp__preview,.tr-mp--form .tr-mp__preview img,.tr-mp--form .tr-mp__preview video{max-height:28vh}
.tr-mp__danger{background:#b91c1c!important;border-color:#b91c1c!important;color:#fff!important;font-weight:600}
.tr-mp__note{margin:0;color:#3f3f46}
.tr-mp__list{margin:.25rem 0 0;padding-inline-start:1.25rem;color:#3f3f46}
.tr-mp__choice{display:grid;grid-template-columns:auto 1fr;gap:.25rem .5rem;align-items:start;padding:.625rem .75rem;border:1px solid #e4e4e7;border-radius:10px}
.tr-mp__choice input{margin:.25rem 0 0;width:auto}
.tr-mp__choice small{grid-column:2;color:#52525b}
.tr-mp__choice .tr-mp__pick{grid-column:2;justify-self:start}
.tr-mp__choice > .tr-mp__targets,.tr-mp__choice > input[type=url]{grid-column:2}
.tr-mp__group{border:1px solid #e4e4e7;border-radius:10px;padding:.75rem;margin:0;display:grid;gap:.5rem;min-width:0}
.tr-mp__group legend{font-weight:600;font-size:.875rem;padding:0 .25rem}
.tr-mp__check-row{display:flex;gap:.5rem;align-items:flex-start}
.tr-mp__check-row input{margin:.25rem 0 0;width:auto}
.tr-mp__targets{display:grid;gap:.5rem}
.tr-mp__targets .tr-mp__choice{border-style:dashed}
.tr-mp__targets input[type=url]{grid-column:2;font:inherit;border:1px solid #d4d4d8;border-radius:8px;padding:.5rem .625rem;width:100%}
@media (pointer:coarse){.tr-mp__targets input[type=url]{font-size:16px}}
.tr-mp--form.tr-del{width:min(64rem,calc(100vw - 2rem));height:min(50rem,calc(100vh - 2rem))}
.tr-del .tr-mp__up{max-width:none}
.tr-del__columns{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.3fr);gap:1.25rem;align-items:start}
.tr-del__file,.tr-del__choices{display:grid;gap:.75rem}
.tr-del__name{margin:0;font-weight:600;overflow-wrap:anywhere}
.tr-del__summary{display:grid;gap:.5rem;padding:.75rem 1rem;border-radius:10px;background:#fafafa;border:1px solid #e4e4e7}
.tr-del__summary h3{margin:0;font-size:1rem}
.tr-del__summary ol{margin:0}
.tr-del__consent{font-weight:600}
ul.tr-del__deleted{list-style:none;margin:0;padding:0;display:grid;gap:.5rem}
.tr-del__row{display:flex;gap:.75rem;align-items:center;justify-content:space-between;padding:.625rem .75rem;border:1px solid #e4e4e7;border-radius:10px}
.tr-del__row > div{display:grid;gap:.125rem;min-width:0}
.tr-del__row strong{overflow-wrap:anywhere}
@media (max-width:48rem){.tr-del__columns{grid-template-columns:1fr}.tr-mp--form.tr-del{height:100dvh}}
.tr-crop{display:grid;gap:.5rem}
.tr-crop__stage{position:relative;overflow:hidden;border-radius:8px;background:#27272a;touch-action:none;cursor:grab;user-select:none;-webkit-user-select:none}
.tr-crop__stage:active{cursor:grabbing}
.tr-crop__picture{position:absolute;left:0;top:0;max-width:none;transform-origin:0 0;pointer-events:none}
.tr-crop__frame{position:absolute;box-shadow:0 0 0 9999px rgb(0 0 0/.55);outline:2px solid #fff;pointer-events:none}
.tr-crop__zoom{width:100%;accent-color:#18181b}
.tr-crop__exact{display:flex;align-items:end;gap:.5rem;flex-wrap:wrap}
.tr-crop__number{display:grid;grid-template-columns:auto;gap:.125rem;font-size:.875rem;font-weight:600}
.tr-crop__number input{width:7rem;font:inherit;font-weight:400;border:1px solid #d4d4d8;border-radius:8px;padding:.375rem .5rem}
.tr-crop__times{padding-bottom:.5rem;color:#52525b}
.tr-crop__size{margin:0;color:#3f3f46;font-size:.875rem}
.tr-crop__help{margin:0;color:#71717a;font-size:.8125rem}
@media (pointer:coarse){.tr-crop__number input{font-size:16px}}
@media (max-width:40rem){.tr-mp--form{height:100dvh}}
.tr-mp__item{position:relative}
.tr-mp__select{position:absolute;top:.625rem;left:.625rem;width:1.75rem;height:1.75rem;min-height:0!important;padding:0!important;border-radius:999px!important;display:grid;place-items:center;
  background:rgb(255 255 255/.92)!important;border:2px solid #fff!important;box-shadow:0 0 0 1px rgb(0 0 0/.3);color:transparent!important;font-size:.8125rem}
.tr-mp__select[aria-pressed=true]{background:#18181b!important;color:#fff!important}
@media (pointer:coarse){.tr-mp__select{width:2.25rem;height:2.25rem;top:.5rem;left:.5rem}}
.tr-md{height:min(50rem,calc(100vh - 2rem))}
.tr-md[open]{grid-template-rows:auto auto 1fr}
.tr-md .tr-mp__bar{padding-top:.5rem;padding-bottom:.25rem}
.tr-md__panel{display:grid;gap:1rem;padding-top:.5rem}
.tr-md__view{display:grid;gap:1.25rem;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);align-items:start}
.tr-md__view--variant{grid-template-columns:minmax(0,1.5fr) minmax(0,1fr)}
.tr-md__about,.tr-md__fields,.tr-md__address,.tr-md__replace{display:grid;gap:.75rem}
.tr-md__address{gap:.375rem}
.tr-md__preview{display:grid;place-items:center;border-radius:10px;overflow:hidden;background:repeating-conic-gradient(#f4f4f5 0 25%,#e4e4e7 0 50%) 0 0/16px 16px}
.tr-md__preview img,.tr-md__preview video{display:block;width:100%;height:auto;aspect-ratio:var(--tr-md-aspect,auto);max-height:55vh;object-fit:contain}
.tr-md__preview--graphic img{padding:4%}
.tr-md__preview--file{background:#f4f4f5;padding:1.5rem;min-height:8rem;text-align:center;color:#3f3f46}
.tr-md__preview--file audio{width:100%}
.tr-md__type{font-weight:700;font-size:1.25rem;letter-spacing:.04em;color:#52525b}
.tr-md__facts{display:grid;grid-template-columns:repeat(auto-fill,minmax(7.5rem,1fr));gap:.5rem 1rem;margin:0}
.tr-md__facts dt{font-size:.75rem;color:#71717a}
.tr-md__facts dd{margin:0;font-weight:600;font-size:.875rem;overflow-wrap:anywhere}
.tr-md__crops{display:flex;flex-wrap:wrap;gap:.5rem;margin-top:.5rem}
.tr-md__crops img{display:block;height:64px;object-fit:cover;border-radius:6px;border:1px solid #d4d4d8}
.tr-md__focal{justify-items:start}
.tr-md__check{display:flex;align-items:center;gap:.6rem;min-height:44px;cursor:pointer}
.tr-md__check input{width:20px;height:20px;flex:none;margin:0}
.tr-md__label{font-weight:600;font-size:.875rem}
.tr-md__address code{display:block;font-size:.8125rem;background:#f4f4f5;border-radius:8px;padding:.375rem .5rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tr-md small{color:#52525b;font-size:.8125rem}
.tr-md__row,.tr-md__group{display:flex;gap:.5rem;flex-wrap:wrap;align-items:center}
.tr-md__link{display:inline-flex;align-items:center;border:1px solid #d4d4d8;border-radius:8px;padding:.375rem .75rem;color:inherit;text-decoration:none;font-size:.875rem}
.tr-md__link:hover{background:#f4f4f5}
.tr-md__status{margin:0;color:#3f3f46;font-size:.875rem}
.tr-md__status:empty{display:none}
.tr-md__foot{display:flex;justify-content:space-between;gap:.5rem;flex-wrap:wrap;position:sticky;bottom:-1rem;background:#fff;padding:.75rem 0 1rem;border-top:1px solid #e4e4e7}
.tr-md__delete{color:#b91c1c!important}
.tr-md__replace h3{margin:0;font-size:1rem}
@media (pointer:coarse){.tr-md__link{min-height:2.75rem}}
@media (max-width:48rem){.tr-md__view,.tr-md__view--variant{grid-template-columns:1fr}.tr-md{height:100dvh}}
`;
