import type { DeployJob } from '@typeroll/shared';
import { pageEditorHref } from '../lib/publishing/customer-messages';

type LinkWarning = NonNullable<DeployJob['link_warnings']>[number];

const SOURCES: Record<string, string> = { partial: 'Shared block', template: 'Page template', menu: 'Menu' };

/** Where a link is: its page (opened in the editor when known), or the shared block, template or menu it is in. */
function place(warning: LinkWarning, siteId: string) {
  const label = warning.page_title?.trim() || warning.path || SOURCES[warning.from.split(':')[0] ?? ''] || 'Unknown place';
  const name = warning.page_id ? <a href={pageEditorHref(siteId, warning.page_id, warning.block_id ?? undefined)} title="Open this page in the editor">{label}</a> : label;
  const parts = [warning.path && warning.path !== label ? warning.path : null, warning.block_type ? `${warning.block_type} block` : warning.block_id ? `block ${warning.block_id}` : null,
    warning.field ? `field ${warning.field}` : null].filter(Boolean);
  return <>{name}{parts.length > 0 && <span className="pmenu-links__where"> · {parts.join(' · ')}</span>}</>;
}

/**
 * The pre-build link warnings of a publication (`job.link_warnings`): links the
 * build tolerates but visitors may not be able to follow. Collapsed, like the
 * publication checks beside it; each entry names the page, block and field.
 */
export function PublicationLinkWarnings({ siteId, warnings, total }: { siteId: string; warnings: readonly LinkWarning[] | null | undefined; total?: number }) {
  if (!warnings?.length) return null;
  const count = Math.max(total ?? 0, warnings.length), unlisted = count - warnings.length;
  return (
    <details className="pmenu__hint pmenu__validation pmenu-links" data-link-warnings>
      <summary>Link warnings: {count} {count === 1 ? 'link' : 'links'} to check</summary>
      <p>These links do not stop a publication, but visitors may not be able to follow them. Nothing was changed.</p>
      <ul className="pmenu-links__list">
        {warnings.map((warning, index) => (
          <li key={index}>
            <strong>{warning.message}</strong>
            {warning.href && <code className="pmenu-links__href">{warning.href}</code>}
            <span className="pmenu-links__place">{place(warning, siteId)}</span>
          </li>
        ))}
      </ul>
      {unlisted > 0 && <p>{unlisted} more {unlisted === 1 ? 'link is' : 'links are'} not listed here. Fix these, then publish again to see the rest.</p>}
      <style>{`
        .pmenu-links { min-width: 0; }
        .pmenu-links p { margin: 0.35rem 0 0; }
        .pmenu-links__list { margin: 0.35rem 0 0; padding-inline-start: 1.1rem; display: grid; gap: 0.4rem; min-width: 0; }
        .pmenu-links__list li { min-width: 0; overflow-wrap: anywhere; }
        .pmenu-links__href, .pmenu-links__place { display: block; margin-top: 0.1rem; }
        .pmenu-links__href { font-size: 0.8rem; white-space: pre-wrap; word-break: break-all; }
        .pmenu-links a { color: inherit; text-decoration: underline; }
        .pmenu-links__where { opacity: 0.85; }
      `}</style>
    </details>
  );
}
