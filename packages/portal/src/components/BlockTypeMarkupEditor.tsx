// Markup tab of the block type builder (template mode): a code field with
// line numbers, suggestions for field names and sections at the cursor, and
// the shared validator's template problems marked on their lines.

import { useId, useMemo, useRef, useState } from 'react';
import type { BlockTypeProblem, FieldDefinition } from '@typeroll/shared';
import { templateCompletions, type Completion } from '../lib/block-type-builder';
import { useContentLanguage, useContentT } from './content-i18n';
import { rich } from './template-rich-text';

export default function BlockTypeMarkupEditor({ value, schema, problems, onChange, blockName }: {
  value: string;
  schema: FieldDefinition[];
  /** Validator problems with path `/template`. */
  problems: BlockTypeProblem[];
  onChange: (template: string) => void;
  blockName: string;
}) {
  const t = useContentT();
  const language = useContentLanguage();
  const area = useRef<HTMLTextAreaElement>(null);
  const gutter = useRef<HTMLDivElement>(null);
  const listId = useId();
  const helpId = useId();
  const [suggest, setSuggest] = useState<{ from: number; items: Completion[] } | null>(null);
  const [active, setActive] = useState(0);
  const lines = value.split('\n').length;
  const lineState = useMemo(() => {
    const out = new Map<number, 'error' | 'warning'>();
    for (const problem of problems) if (problem.line && out.get(problem.line) !== 'error') out.set(problem.line, problem.severity);
    return out;
  }, [problems]);

  const refresh = (text: string, caret: number) => {
    const result = templateCompletions(schema, text.slice(0, caret), t, language);
    setSuggest(result && result.items.length ? result : null);
    setActive(0);
  };
  const accept = (item: Completion) => {
    const el = area.current;
    if (!el || !suggest) return;
    const caret = el.selectionStart;
    const next = value.slice(0, suggest.from) + item.insert + value.slice(caret);
    onChange(next);
    // Land inside a section body when one was inserted, otherwise after the token.
    const close = item.insert.indexOf('}}');
    const bodyAt = item.insert.includes('\n  \n') ? item.insert.indexOf('\n  \n') + 3 : close >= 0 && item.insert.indexOf('{{/') > close ? close + 2 : item.insert.length;
    const position = suggest.from + bodyAt;
    setSuggest(null);
    requestAnimationFrame(() => { el.focus(); el.selectionStart = el.selectionEnd = position; });
  };

  return (
    <div className="bb-panel">
      <label htmlFor={`${listId}-area`} className="bb-field" style={{ marginBottom: 6 }}><span>{t('content.block_types.tab.markup')}</span></label>
      <p id={helpId} className="bb-help" style={{ margin: '0 0 .5rem' }}>
        {rich(t('content.block_types.markup.help', { braces: '{{' }))}
      </p>
      <div className="bb-code">
        <div ref={gutter} className="bb-code__gutter" aria-hidden="true">
          {Array.from({ length: lines }, (_, i) => <div key={i} className={lineState.get(i + 1) === 'error' ? 'is-error' : lineState.get(i + 1) === 'warning' ? 'is-warning' : ''}>{i + 1}</div>)}
        </div>
        <textarea
          id={`${listId}-area`}
          ref={area}
          value={value}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          rows={Math.min(30, Math.max(12, lines + 2))}
          aria-describedby={`${helpId}${problems.length ? ` ${listId}-problems` : ''}`}
          aria-invalid={problems.some(problem => problem.severity === 'error') || undefined}
          aria-autocomplete="list"
          aria-controls={suggest ? listId : undefined}
          aria-activedescendant={suggest ? `${listId}-${active}` : undefined}
          placeholder={`<div class="${blockName || 'my-block'}">\n  <h2>{{title}}</h2>\n</div>`}
          onScroll={e => { if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop; }}
          onChange={e => { onChange(e.target.value); refresh(e.target.value, e.target.selectionStart); }}
          onClick={e => refresh(e.currentTarget.value, e.currentTarget.selectionStart)}
          onBlur={() => window.setTimeout(() => setSuggest(null), 150)}
          onKeyDown={e => {
            if (suggest) {
              if (e.key === 'ArrowDown') { e.preventDefault(); setActive(i => (i + 1) % suggest.items.length); return; }
              if (e.key === 'ArrowUp') { e.preventDefault(); setActive(i => (i - 1 + suggest.items.length) % suggest.items.length); return; }
              if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); accept(suggest.items[active]!); return; }
              if (e.key === 'Escape') { e.preventDefault(); setSuggest(null); return; }
            }
            if (e.key === 'Tab' && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
              e.preventDefault();
              const el = e.currentTarget, start = el.selectionStart, end = el.selectionEnd;
              onChange(value.slice(0, start) + '  ' + value.slice(end));
              requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = start + 2; });
            }
          }}
        />
      </div>
      {suggest && (
        <ul id={listId} className="bb-suggest" role="listbox" aria-label={t('content.block_types.markup.suggestions')}>
          {suggest.items.map((item, index) => (
            <li key={item.label} id={`${listId}-${index}`} role="option" aria-selected={index === active}
              onMouseDown={e => { e.preventDefault(); accept(item); }}>
              <span>{item.label}</span><span>{item.detail}</span>
            </li>
          ))}
        </ul>
      )}
      {problems.length > 0 && (
        <ul id={`${listId}-problems`} className="bb-problems" style={{ marginTop: '.5rem' }}>
          {problems.map((problem, i) => <li key={i} className={`is-${problem.severity}`}><strong>{problem.line
            ? t(problem.severity === 'error' ? 'content.block_types.problem.error_line' : 'content.block_types.problem.warning_line', { line: problem.line })
            : t(problem.severity === 'error' ? 'content.block_types.problem.error' : 'content.block_types.problem.warning')}:</strong> {problem.message}</li>)}
        </ul>
      )}
      <details className="bb-details" style={{ marginTop: '1rem' }}>
        <summary>{t('content.block_types.markup.syntax')}</summary>
        <dl className="bb-syntax">
          <dt>{'{{title}}'}</dt><dd>{t('content.block_types.markup.syntax_field')}</dd>
          <dt>{'{{{body}}}'}</dt><dd>{rich(t('content.block_types.markup.syntax_raw', { icon_svg: '{{{icon_svg}}}' }))}</dd>
          <dt>{'{{#each items}}…{{/each}}'}</dt><dd>{rich(t('content.block_types.markup.syntax_each', { index: '{{@index}}', number: '{{@number}}', first: '{{@first}}', last: '{{@last}}' }))}</dd>
          <dt>{'{{#field}}…{{/field}}'}</dt><dd>{t('content.block_types.markup.syntax_when_set')}</dd>
          <dt>{'{{^field}}…{{/field}}'}</dt><dd>{t('content.block_types.markup.syntax_when_empty')}</dd>
          <dt>{'{{#link link class="x"}}…{{/link}}'}</dt><dd>{t('content.block_types.markup.syntax_link')}</dd>
          <dt>{'{{link.href}}'}</dt><dd>{rich(t('content.block_types.markup.syntax_link_parts', { target: '.target', rel: '.rel' }))}</dd>
          <dt>{'{{page.title}} {{site.name}}'}</dt><dd>{t('content.block_types.markup.syntax_page_site')}</dd>
          <dt>{'{{children}}'}</dt><dd>{t('content.block_types.markup.syntax_children')}</dd>
        </dl>
      </details>
    </div>
  );
}
