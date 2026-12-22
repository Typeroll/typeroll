import type { CustomerDeployError, CustomerNotice } from '../lib/publishing/customer-messages';

/**
 * A failed publication in plain language: what happened, the problems to fix
 * with links to the pages that hold them, and the original message collapsed.
 * Colours are inherited so the dark Publish menu and the light Overview can
 * both use it.
 */
export function DeployErrorView({ error, className }: { error: CustomerDeployError; className?: string }) {
  return (
    <>
    <div role="alert" className={`deploy-error-view${className ? ` ${className}` : ''}`}>
      <p className="deploy-error-view__text">{error.text}{error.href && <> <a href={error.href}>{error.hrefLabel ?? 'Open Publishing settings'}</a></>}</p>
      {error.issues.length > 0 && (
        <ul className="deploy-error-view__issues" aria-label="Problems to fix before publishing">
          {error.issues.map((issue, index) => {
            const count = issue.pages.length + issue.more;
            return (
              <li key={index}>
                <strong>{issue.text}</strong> {issue.action}{issue.link && <> <a href={issue.link.href}>{issue.link.label}</a></>}
                {count > 0 && (
                  <span className="deploy-error-view__pages">
                    {issue.used ? 'Used in ' : count === 1 ? 'Found on ' : `Found on ${count} pages: `}
                    {issue.pages.map((page, pageIndex) => (
                      <span key={page.href ?? page.path}>
                        {pageIndex > 0 && ', '}
                        {page.href ? <a href={page.href} title={issue.used ? 'Open it in the editor' : 'Open this page in the editor'}>{page.path}</a> : page.path}
                      </span>
                    ))}
                    {issue.more > 0 && ` and ${issue.more} more`}.
                    {!issue.used && count > 1 && ' When the same link is on several pages, it is usually in a menu, header or footer.'}
                  </span>
                )}
                {issue.others && issue.others.length > 0 && (
                  <details className="deploy-error-view__more">
                    <summary>Show the other {issue.others.length} {issue.others.length === 1 ? 'page' : 'pages'}</summary>
                    <ul>
                      {issue.others.map(page => (
                        <li key={page.path}>{page.href ? <a href={page.href} title="Open this page in the editor">{page.path}</a> : page.path}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {(error.unlisted ?? 0) > 0 && (
        <p className="deploy-error-view__unlisted">{error.unlisted} more {error.unlisted === 1 ? 'problem was' : 'problems were'} found. Fix these first; the next publication lists the rest.</p>
      )}
      {error.technical && error.technical !== error.text && (
        <details className="deploy-error-view__technical">
          <summary>Technical details</summary>
          <p>{error.technical}</p>
        </details>
      )}
    </div>
      <style>{`
        .deploy-error-view { min-width: 0; overflow-wrap: anywhere; }
        .deploy-error-view p { margin: 0; }
        .deploy-error-view a { color: inherit; text-decoration: underline; }
        .deploy-error-view__issues { margin: 0.4rem 0 0; padding-inline-start: 1.1rem; display: grid; gap: 0.4rem; }
        .deploy-error-view__pages { display: block; margin-top: 0.15rem; opacity: 0.9; }
        .deploy-error-view__more { margin-top: 0.15rem; }
        .deploy-error-view__more summary { cursor: pointer; }
        .deploy-error-view__more ul { margin: 0.25rem 0 0; padding-inline-start: 1.1rem; }
        .deploy-error-view__unlisted { margin-top: 0.4rem !important; }
        .deploy-error-view__technical { margin-top: 0.4rem; }
        .deploy-error-view__technical summary { cursor: pointer; opacity: 0.8; }
        .deploy-error-view__technical p { margin-top: 0.35rem; }
      `}</style>
    </>
  );
}

/** A running publication's status line, with a link where a person can act on it. */
export function VerificationNoticeView({ notice, className }: { notice: CustomerNotice; className?: string }) {
  return (
    <p role="status" className={className}>
      {notice.text}{notice.href && <> <a href={notice.href} style={{ color: 'inherit', textDecoration: 'underline' }}>{notice.hrefLabel ?? 'Open Publishing settings'}</a></>}
    </p>
  );
}
