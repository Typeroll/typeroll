import { useContext, useEffect, useRef, useState } from 'react';
import { Bold, Italic, Link as LinkIcon, List, ListOrdered, Unlink } from 'lucide-react';
import { QUOTE_STYLE_IDS, quoteElements, STYLE_ID_PATTERN, styleClassName, stylesForTarget } from '@typeroll/shared';
import { SiteStylesContext } from './editor-context';
import { useContentT } from './content-i18n';
import { cleanPasted, insertClean, liftFromQuote, pastedPlainText, quoteSelection, unquoteSelection } from '../lib/rich-text-dom';

const STYLED_TAGS = new Set(['P', 'H2', 'H3', 'H4', 'LI', 'UL', 'OL', 'BLOCKQUOTE']);
const isStyleClass = (token: string) => token.startsWith('s-') && STYLE_ID_PATTERN.test(token.slice(2));

/** Keep the editing DOM inert. Server-side publication sanitization still applies. */
export function editableHtml(html: string): string {
  const template = document.createElement('template');
  template.innerHTML = html;
  const allowed = new Set(['P', 'H2', 'H3', 'H4', 'BR', 'STRONG', 'B', 'EM', 'I', 'U', 'S', 'A', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'CODE', 'PRE', 'SPAN', 'SUB', 'SUP']);
  const clean = (node: Node): Node[] => {
    if (node.nodeType === Node.TEXT_NODE) return [document.createTextNode(node.textContent ?? '')];
    if (!(node instanceof HTMLElement)) return [];
    if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'SVG', 'MATH', 'TEMPLATE'].includes(node.tagName)) return [];
    const children = [...node.childNodes].flatMap(clean);
    if (!allowed.has(node.tagName)) return children;
    const element = document.createElement(node.tagName.toLowerCase());
    if (node.tagName === 'A') {
      const href = node.getAttribute('href') ?? '';
      if (/^(https?:|mailto:|tel:|\/|#)/i.test(href) && !href.startsWith('//')) element.setAttribute('href', href);
    }
    if (node.id) element.id = node.id;
    // Named site styles (s-<id>) on paragraphs and headings; other classes are not kept.
    const styleClasses = STYLED_TAGS.has(node.tagName) ? [...node.classList].filter(isStyleClass) : [];
    if (styleClasses.length) element.className = styleClasses.join(' ');
    for (const key of ['color', 'backgroundColor'] as const) {
      const value = node.style[key];
      if (/^(#[\da-f]{3,8}|[a-z]+|rgba?\([\d.,%\s]+\))$/i.test(value)) element.style[key] = value;
    }
    if (node.tagName === 'OL' && /^-?\d+$/.test(node.getAttribute('start') ?? '')) element.setAttribute('start', node.getAttribute('start')!);
    element.append(...children);
    return [element];
  };
  const output = document.createElement('div');
  output.append(...[...template.content.childNodes].flatMap(clean));
  return output.innerHTML;
}

export default function RichTextInput({ id, label, required, value, onChange }: { id: string; label: string; required?: boolean; value: string; onChange: (html: string) => void }) {
  const t = useContentT();
  const editor = useRef<HTMLDivElement>(null);
  const selection = useRef<Range | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [href, setHref] = useState('');
  const [sourceMode, setSourceMode] = useState(false);
  const [blockStyle, setBlockStyle] = useState('p');
  const siteTextStyles = stylesForTarget(useContext(SiteStylesContext) ?? [], 'text');
  // A quote is an element of its own in this list, not a style on a paragraph.
  const textStyles = siteTextStyles.filter(style => style.role !== 'quote');
  // Text saved before quotes were an element is shown, and at the next edit saved, as the element.
  const quoteStyles = [...QUOTE_STYLE_IDS, ...siteTextStyles.filter(style => style.role === 'quote').map(style => style.id)].join(' ');
  const dirty = useRef(false);
  useEffect(() => {
    const original = document.createElement('template'), editable = document.createElement('template');
    const text = quoteElements(value, quoteStyles.split(' '));
    original.innerHTML = text; editable.innerHTML = editableHtml(text);
    // Existing media, tables or custom markup must never disappear on blur or
    // while changing a neighboring word. Preserve the original as source when
    // this lightweight text editor cannot round-trip it losslessly.
    const unsupported = !original.content.isEqualNode(editable.content);
    setSourceMode(unsupported);
    if (editor.current && document.activeElement !== editor.current) { editor.current.innerHTML = editable.innerHTML; dirty.current = false; }
  }, [value, sourceMode, quoteStyles]);
  const emit = () => { if (editor.current && dirty.current) { dirty.current = false; onChange(editableHtml(editor.current.innerHTML)); } };
  const command = (name: string, arg?: string) => {
    editor.current?.focus();
    document.execCommand(name, false, arg);
    dirty.current = true;
    emit();
  };
  // The paragraph or heading the caret is in, inside this editor.
  const currentBlock = (): HTMLElement | null => {
    const range = window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0) : null;
    let node: Node | null = range?.startContainer ?? null;
    while (node && node !== editor.current) {
      if (node instanceof HTMLElement && /^(P|H2|H3|H4|LI|BLOCKQUOTE)$/.test(node.tagName)) return node;
      node = node.parentNode;
    }
    return null;
  };
  const describeBlock = (element: HTMLElement | null): string => {
    if (!element) return 'p';
    if (element.closest('blockquote')) return 'quote';
    const style = [...element.classList].find(isStyleClass);
    if (style && element.tagName === 'P') return `style:${style.slice(2)}`;
    return /^H[234]$/.test(element.tagName) ? element.tagName.toLowerCase() : 'p';
  };
  useEffect(() => {
    const update = () => { if (editor.current?.contains(window.getSelection()?.anchorNode ?? null)) setBlockStyle(describeBlock(currentBlock())); };
    document.addEventListener('selectionchange', update);
    return () => document.removeEventListener('selectionchange', update);
  });
  // Paragraph styles work like a word processor's: they apply to the whole
  // paragraph and use the site's named text styles.
  const applyBlockStyle = (choice: string) => {
    const root = editor.current;
    if (!root) return;
    root.focus();
    if (choice === 'quote') {
      if (!currentBlock()) document.execCommand('formatBlock', false, 'p');
      quoteSelection(root);
      setBlockStyle(describeBlock(currentBlock()));
      dirty.current = true;
      emit();
      return;
    }
    unquoteSelection(root);
    const tag = choice.startsWith('style:') ? 'p' : choice;
    let element = currentBlock();
    if (!element || element.tagName.toLowerCase() !== tag) {
      if (!element || element.tagName !== 'LI') document.execCommand('formatBlock', false, tag);
      element = currentBlock();
    }
    if (element) {
      for (const token of [...element.classList]) if (isStyleClass(token)) element.classList.remove(token);
      if (choice.startsWith('style:')) element.classList.add(styleClassName(choice.slice(6)));
      if (!element.classList.length) element.removeAttribute('class');
    }
    setBlockStyle(describeBlock(element));
    dirty.current = true;
    emit();
  };
  if (sourceMode) return <div>
    <p style={{ fontSize: '0.875rem' }}>{t('content.fields.rich_text.source_note')}</p>
    <textarea id={id} aria-label={label} aria-required={required || undefined} value={value} onChange={event => onChange(event.target.value)} rows={10} style={{ width: '100%', minWidth: 0, boxSizing: 'border-box', fontFamily: 'monospace', padding: 12, background: '#19191f', color: '#eee', border: '1px solid #3a3a42', borderRadius: 6 }} />
  </div>;
  const keepSelection = (event: { preventDefault: () => void }) => event.preventDefault();
  return <div className="rich-text-input">
    <div role="toolbar" aria-label={t('content.fields.rich_text.toolbar')} className="rich-text-input__toolbar">
      <select aria-label={t('content.fields.rich_text.paragraph_style')} value={blockStyle} onMouseDown={() => {
        const current = window.getSelection();
        if (current?.rangeCount && editor.current?.contains(current.anchorNode)) selection.current = current.getRangeAt(0).cloneRange();
      }} onChange={e => {
        if (selection.current) { editor.current?.focus(); const current = window.getSelection(); current?.removeAllRanges(); current?.addRange(selection.current); }
        applyBlockStyle(e.target.value);
      }} className="rich-text-input__style">
        <option value="p">{t('content.fields.rich_text.paragraph')}</option>
        <option value="h2">{t('content.fields.shared.heading', { level: 2 })}</option>
        <option value="h3">{t('content.fields.shared.heading', { level: 3 })}</option>
        <option value="h4">{t('content.fields.shared.heading', { level: 4 })}</option>
        <option value="quote">{t('content.fields.rich_text.quote')}</option>
        {textStyles.length > 0 && <optgroup label={t('content.fields.rich_text.text_styles')}>
          {textStyles.map(style => <option key={style.id} value={`style:${style.id}`}>{style.name}</option>)}
        </optgroup>}
        {blockStyle.startsWith('style:') && !textStyles.some(style => `style:${style.id}` === blockStyle) && <option value={blockStyle}>{t('content.fields.rich_text.missing_style', { id: blockStyle.slice(6) })}</option>}
      </select>
      {/* Compact icon buttons, named for assistive technology and shown as a
          tooltip. They stay together on one row; a narrow panel puts the
          paragraph style above them. */}
      <span className="rich-text-input__actions">
        {FORMAT_ACTIONS.map(({ label: name, hint, action, Icon }) =>
          <button key={action} type="button" className="rich-text-input__button" aria-label={t(name)} title={t(hint)} onMouseDown={keepSelection} onClick={() => command(action)}>
            <Icon size={16} aria-hidden="true" />
          </button>)}
        <button type="button" className="rich-text-input__button" aria-label={t('content.fields.rich_text.link')} title={t('content.fields.rich_text.link')} aria-expanded={linkOpen} onMouseDown={keepSelection} onClick={() => {
          const current = window.getSelection();
          selection.current = current?.rangeCount && editor.current?.contains(current.anchorNode) ? current.getRangeAt(0).cloneRange() : null;
          // Editing an existing link starts from its address.
          let node: Node | null = selection.current?.startContainer ?? null;
          while (node && node !== editor.current && !(node instanceof HTMLAnchorElement)) node = node.parentNode;
          setHref(node instanceof HTMLAnchorElement ? node.getAttribute('href') ?? '' : '');
          setLinkOpen(true);
        }}><LinkIcon size={16} aria-hidden="true" /></button>
      </span>
    </div>
    {linkOpen && <div className="rich-text-input__link"><input aria-label={t('content.fields.rich_text.link_url')} placeholder={t('content.fields.rich_text.link_placeholder')} value={href} onChange={e => setHref(e.target.value)} /><button type="button" onClick={() => {
      if (!/^(https?:|mailto:|tel:|\/|#)/i.test(href) || href.startsWith('//')) return;
      editor.current?.focus();
      if (selection.current) { const current = window.getSelection(); current?.removeAllRanges(); current?.addRange(selection.current); }
      command('createLink', href); setLinkOpen(false); setHref('');
    }}>{t('content.common.apply')}</button><button type="button" aria-label={t('content.fields.rich_text.remove_link')} title={t('content.fields.rich_text.remove_link')} onClick={() => {
      editor.current?.focus();
      const range = selection.current;
      // A caret inside a link removes that whole link.
      let node: Node | null = range?.collapsed ? range.startContainer : null;
      while (node && node !== editor.current && !(node instanceof HTMLAnchorElement)) node = node.parentNode;
      if (range && node instanceof HTMLAnchorElement) range.selectNode(node);
      if (range) { const current = window.getSelection(); current?.removeAllRanges(); current?.addRange(range); }
      command('unlink'); setLinkOpen(false); setHref('');
    }}><Unlink size={16} aria-hidden="true" /></button><button type="button" onClick={() => setLinkOpen(false)}>{t('content.common.cancel')}</button></div>}

    <div id={id} className="rich-text-editor" aria-label={label} aria-required={required || undefined} ref={editor} contentEditable suppressContentEditableWarning role="textbox" aria-multiline="true"
      onInput={() => { dirty.current = true; emit(); }} onBlur={emit}
      onFocus={() => { document.execCommand('defaultParagraphSeparator', false, 'p'); }}
      onKeyDown={e => {
        // Return on an empty line ends the quote, as it ends a list.
        const block = e.key === 'Enter' && !e.shiftKey ? currentBlock() : null;
        if (!block || block.tagName !== 'P' || block.textContent?.trim() || block.parentElement?.tagName !== 'BLOCKQUOTE') return;
        e.preventDefault();
        liftFromQuote(block);
        window.getSelection()?.collapse(block, 0);
        dirty.current = true;
        emit();
      }} onPaste={e => {
        e.preventDefault();
        const html = e.clipboardData.getData('text/html'), text = e.clipboardData.getData('text/plain');
        const clean = html ? cleanPasted(quoteElements(html, quoteStyles.split(' ')), textStyles.map(style => styleClassName(style.id))) : '';
        // A picture or an empty wrapper leaves nothing; take the plain text then, if there is any.
        const root = editor.current;
        if (!root || (!clean && !text)) return;
        if (clean) insertClean(root, clean);
        else if (/[\r\n]/.test(text.trim())) insertClean(root, pastedPlainText(text));
        else document.execCommand('insertText', false, text);
        dirty.current = true;
        emit();
      }} />
    <style>{RICH_TEXT_INPUT_CSS}</style>
  </div>;
}

// Each action's name and tooltip, as keys of the content catalog.
const FORMAT_ACTIONS = [
  { label: 'content.fields.rich_text.bold', hint: 'content.fields.rich_text.bold_hint', action: 'bold', Icon: Bold },
  { label: 'content.fields.rich_text.italic', hint: 'content.fields.rich_text.italic_hint', action: 'italic', Icon: Italic },
  { label: 'content.fields.rich_text.bulleted_list', hint: 'content.fields.rich_text.bulleted_list', action: 'insertUnorderedList', Icon: List },
  { label: 'content.fields.rich_text.numbered_list', hint: 'content.fields.rich_text.numbered_list', action: 'insertOrderedList', Icon: ListOrdered },
] as const;

// The editable text matches the inspector's other inputs; touch screens get
// 44 px targets and 16 px text (smaller text makes iOS zoom in on focus).
const RICH_TEXT_INPUT_CSS = `
.rich-text-input { border: 1px solid #3a3a42; border-radius: 6px; overflow: hidden; min-width: 0; }
.rich-text-input__toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; padding: 4px; border-bottom: 1px solid #2a2a30; background: #18181b; }
.rich-text-input__style { flex: 1 1 7rem; min-width: 0; max-width: 100%; height: 28px; padding: 0 6px; margin-right: 4px; font-size: .8rem; background: #1f1f23; color: #fafafa; border: 1px solid #3a3a42; border-radius: 4px; }
.rich-text-input__actions { display: flex; flex-wrap: nowrap; gap: 2px; }
.rich-text-input__button { display: inline-grid; place-items: center; width: 28px; height: 28px; padding: 0; background: transparent; color: #e4e4e7; border: 1px solid transparent; border-radius: 4px; cursor: pointer; }
.rich-text-input__button:hover { background: #27272a; border-color: #52525b; }
.rich-text-input__button[aria-expanded="true"] { background: #27272a; border-color: #818cf8; }
.rich-text-input__button:focus-visible, .rich-text-input__link button:focus-visible { outline: 2px solid #818cf8; outline-offset: 1px; }
.rich-text-input__link { display: flex; gap: 6px; padding: 6px; border-bottom: 1px solid #2a2a30; }
.rich-text-input__link input { flex: 1; min-width: 0; padding: .3rem .5rem; font-size: .85rem; background: #1f1f23; color: #fafafa; border: 1px solid #3a3a42; border-radius: 4px; }
.rich-text-input__link button { display: inline-grid; place-items: center; padding: .25rem .6rem; font-size: .8rem; background: #27272a; color: #f4f4f5; border: 1px solid #52525b; border-radius: 4px; cursor: pointer; }
.rich-text-editor { min-height: 140px; padding: 10px 12px; background: #19191f; color: #eee; font-size: .85rem; line-height: 1.6; overflow-wrap: anywhere; }
.rich-text-editor:focus { outline: 2px solid #818cf8; outline-offset: -2px; }
.rich-text-editor :is(p, ul, ol, blockquote) { margin: 0 0 .6em; }
.rich-text-editor :is(p, ul, ol, blockquote):last-child { margin-bottom: 0; }
.rich-text-editor blockquote { padding-left: 10px; border-left: 3px solid #818cf8; font-style: italic; }
@media (pointer: coarse), (max-width: 1000px) {
  .rich-text-input__style { height: 44px; font-size: 16px; }
  .rich-text-input__button { width: 44px; height: 44px; }
  .rich-text-input__link input, .rich-text-input__link button { min-height: 44px; font-size: 16px; }
  .rich-text-editor { font-size: 16px; }
}
`;
