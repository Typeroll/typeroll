import type { CustomerDeployError, CustomerNotice } from '../lib/publishing/customer-messages';
import { useContentT } from './content-i18n';

/**
 * A failed publication in plain language: what happened, the problems to fix
 * with links to the pages that hold them, and the original message collapsed.
 * Colours are inherited so the dark Publish menu and the light Overview can
 * both use it.
 */
export function DeployErrorView({ error, className }: { error: CustomerDeployError; className?: string }) {
  const t = useContentT();
  return (
    <>
    <div role="alert" className={`deploy-error-view${className ? ` ${className}` : ''}`}>
      <p className="deploy-error-view__text">{error.text}{error.href && <> <a href={error.href}>{error.hrefLabel ?? t('content.publish.open_publishing_settings')}</a></>}</p>
      {error.issues.length > 0 && (
        <ul className="deploy-error-view__issues" aria-label={t('content.publish.error.problems_label')}>
          {error.issues.map((issue, index) => {
            const count = issue.pages.length + issue.more;
            return (
              <li key={index}>
                <strong>{issue.text}</strong> {issue.action}{issue.link && <> <a href={issue.link.href}>{issue.link.label}</a></>}
                {count > 0 && (
                  <span className="deploy-error-view__pages">
                    {issue.used ? t('content.publish.error.used_in') : count === 1 ? t('content.publish.error.found_on') : t('content.publish.error.found_on_pages', { count })}{' '}
                    {issue.pages.map((page, pageIndex) => (
                      <span key={page.href ?? page.path}>
                        {pageIndex > 0 && ', '}
                        {page.href ? <a href={page.href} title={issue.used ? t('content.publish.error.open_it') : t('content.publish.open_page_in_editor')}>{page.path}</a> : page.path}
                      </span>
                    ))}
                    {issue.more > 0 && ` ${t('content.publish.error.and_more', { count: issue.more })}`}.
                    {!issue.used && count > 1 && ` ${t('content.publish.error.same_link_hint')}`}
                  </span>
                )}
                {issue.others && issue.others.length > 0 && (
                  <details className="deploy-error-view__more">
                    <summary>{t('content.publish.error.show_other_pages', { count: issue.others.length })}</summary>
                    <ul>
                      {issue.others.map(page => (
                        <li key={page.path}>{page.href ? <a href={page.href} title={t('content.publish.open_page_in_editor')}>{page.path}</a> : page.path}</li>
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
        <p className="deploy-error-view__unlisted">{t('content.publish.error.more_problems', { count: error.unlisted ?? 0 })}</p>
      )}
      {error.technical && error.technical !== error.text && (
        <details className="deploy-error-view__technical">
          <summary>{t('content.publish.technical_details')}</summary>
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
  const t = useContentT();
  return (
    <p role="status" className={className}>
      {notice.text}{notice.href && <> <a href={notice.href} style={{ color: 'inherit', textDecoration: 'underline' }}>{notice.hrefLabel ?? t('content.publish.open_publishing_settings')}</a></>}
    </p>
  );
}
