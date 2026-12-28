// "Start from a template or another site" on the new-site page: choose
// another site of the organization, a whole-site package from the
// collection or a .typeroll file; see who made it, its licence and
// signature (an invalid one cannot be used), confirm the font licence when
// it carries font files, then create the site and open its overview, whose
// readiness lists the demo images to replace. The logic lives in
// new-site-template-model.ts.

import { useEffect, useId, useRef, useState } from 'react';
import { packageLinkUrl, type PackageDesignMode } from '@typeroll/shared';
import {
  NEW_SITE_DESIGN_MODES, START_KINDS, choiceReady, chosenAccessGroup, createBlockers, createRequest, createdNotes, previewRequest,
  startApiError, startContents, startOptions, startPublisher, startScriptLines, startSignature,
  type CreatedSite, type PackageApiError, type SourcePackage, type SourceSite, type StartChoice, type StartKind, type StartPreview,
} from './new-site-template-model';
import { ACCEPTED_PACKAGE_FILES, formatBytes } from './package-import-model';
import { coreT, type Labels } from './publishing-text';
import { richLabel } from './rich-label';

interface Props {
  sites: SourceSite[];
  /** Whole-site packages of the collection; absent when the person may not use the collection. */
  packages?: SourcePackage[];
  /** Tests: open the page without navigating. */
  navigate?: (url: string) => void;
  /** The form's words in the person's interface language (`core.template.`, `core.new_site.`, `core.common.`); English when left out. */
  labels?: Labels;
}

type Phase = 'idle' | 'previewing' | 'ready' | 'creating' | 'done';

export default function NewSiteFromTemplate({ sites, packages, navigate, labels }: Props) {
  const t = coreT(labels);
  const domId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const kinds = START_KINDS.filter(kind => kind.value !== 'collection_entry' || packages !== undefined);
  const [name, setName] = useState('');
  const [choice, setChoice] = useState<StartChoice>({ kind: sites.length ? 'site' : packages?.length ? 'collection_entry' : 'package' });
  const [design, setDesign] = useState<PackageDesignMode>('full');
  const [fontLicence, setFontLicence] = useState(false);
  const [allowScripts, setAllowScripts] = useState(false);
  const [demo, setDemo] = useState(false);
  const [preview, setPreview] = useState<StartPreview | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState<PackageApiError | null>(null);
  const [created, setCreated] = useState<{ site: CreatedSite; notes: string[] } | null>(null);
  const request = useRef(0);

  const needsFontLicence = !!preview?.needs.font_licence;
  const needsScripts = !!preview?.needs.scripts;
  const options = startOptions({ design, needsFontLicence, fontLicenceConfirmed: fontLicence, allowScripts: needsScripts && allowScripts });
  // The preview only depends on the source and the look (fonts travel with the whole look).
  const previewKey = JSON.stringify([choice.kind, choice.siteId, choice.entryId, choice.file?.name, choice.file?.size, design]);

  useEffect(() => {
    if (!choiceReady(choice)) { setPreview(null); setPhase('idle'); return; }
    const id = ++request.current;
    setPhase('previewing');
    setError(null);
    // Another source may carry other scripts: allow them again.
    setAllowScripts(false);
    const { url, init } = previewRequest(choice, { design });
    fetch(url, init).then(async response => {
      const body = await response.json().catch(() => null) as StartPreview | null;
      if (id !== request.current) return;
      if (!response.ok || !body?.source) { setPreview(null); setError(startApiError(body, response.status, 'read', t)); setPhase('idle'); return; }
      setPreview(body);
      setPhase('ready');
    }).catch(() => {
      if (id !== request.current) return;
      setPreview(null);
      setError({ message: t('core.template.error.read'), details: [] });
      setPhase('idle');
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewKey]);

  const blockers = createBlockers({ name, choice, preview, scriptsAllowed: allowScripts }, t);
  const busy = phase === 'creating' || phase === 'previewing';

  async function create() {
    setPhase('creating');
    setError(null);
    try {
      const { url, init } = createRequest(choice, name, options, { demo, accessGroup: chosenAccessGroup() });
      const response = await fetch(url, init);
      const body = await response.json().catch(() => null) as CreatedSite | null;
      if (!response.ok || !body?.id) { setError(startApiError(body, response.status, 'create', t)); setPhase('ready'); return; }
      const notes = createdNotes(body, preview, t);
      if (!(body.started_from?.warnings.length)) { (navigate ?? ((target: string) => window.location.assign(target)))(body.url); }
      setCreated({ site: body, notes });
      setPhase('done');
    } catch {
      setError({ message: t('core.template.error.create'), details: [] });
      setPhase('ready');
    }
  }

  function choose(kind: StartKind) {
    setChoice({ kind });
    setFontLicence(false);
    setAllowScripts(false);
  }

  if (phase === 'done' && created) {
    return (
      <section className="card stack ns-card" aria-labelledby={`${domId}-title`}>
        <h2 id={`${domId}-title`}>{t('core.template.ready.title')}</h2>
        {created.notes.length > 0 && (
          <div className="ns-warnings" role="note" aria-label={t('core.template.ready.before')}>
            <strong>{t('core.template.ready.before')}</strong>
            <ul>{created.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>
          </div>
        )}
        <div><a className="btn" href={created.site.url}>{t('core.template.ready.open')}</a></div>
      </section>
    );
  }

  const signature = preview ? startSignature(preview, t) : null;
  return (
    <section className="card stack ns-card" aria-labelledby={`${domId}-title`}>
      <h2 id={`${domId}-title`}>{t('core.template.title')}</h2>
      <p className="muted text-sm" style={{ margin: 0 }}>
        {t('core.template.intro')}
      </p>
      <div className="field">
        <label htmlFor={`${domId}-name`}>{t('core.new_site.name')}</label>
        <input id={`${domId}-name`} value={name} required placeholder={t('core.new_site.name_placeholder')} onChange={event => setName(event.target.value)} />
      </div>

      <fieldset className="ns-fieldset">
        <legend>{t('core.template.start_from')}</legend>
        {kinds.map(kind => (
          <label key={kind.value} className="ns-radio">
            <input type="radio" name={`${domId}-kind`} value={kind.value} checked={choice.kind === kind.value} disabled={phase === 'creating'} onChange={() => choose(kind.value)} />
            <span><strong>{t(`core.template.kind.${kind.value}`)}</strong> <span className="muted text-sm">{t(`core.template.kind.${kind.value}_help`)}</span></span>
          </label>
        ))}
      </fieldset>

      {choice.kind === 'site' && (sites.length ? (
        <div className="field">
          <label htmlFor={`${domId}-site`}>{t('core.template.site_to_copy')}</label>
          <select id={`${domId}-site`} value={choice.siteId ?? ''} disabled={phase === 'creating'} onChange={event => setChoice({ kind: 'site', siteId: event.target.value || undefined })}>
            <option value="">{t('core.template.choose_site')}</option>
            {sites.filter(site => !site.demo).map(site => <option key={site.id} value={site.id}>{site.name} ({site.id})</option>)}
            {sites.some(site => site.demo) && (
              <optgroup label={t('core.dashboard.tabs.demos')}>
                {sites.filter(site => site.demo).map(site => <option key={site.id} value={site.id}>{site.name} ({site.id})</option>)}
              </optgroup>
            )}
          </select>
        </div>
      ) : <p className="muted text-sm" style={{ margin: 0 }}>{t('core.template.no_other_sites')}</p>)}

      {choice.kind === 'collection_entry' && (packages?.length ? (
        <div className="field">
          <label htmlFor={`${domId}-entry`}>{t('core.template.site_package')}</label>
          <select id={`${domId}-entry`} value={choice.entryId ?? ''} disabled={phase === 'creating'} onChange={event => setChoice({ kind: 'collection_entry', entryId: event.target.value || undefined })}>
            <option value="">{t('core.template.choose_package')}</option>
            {packages.map(entry => (
              <option key={entry.id} value={entry.id}>
                {entry.name}{entry.publisher ? ` — ${entry.publisher}${entry.verified ? ` ${t('core.template.verified')}` : ''}` : ''}{entry.pages !== undefined ? ` · ${t('core.template.pages', { count: entry.pages })}` : ''}
              </option>
            ))}
          </select>
        </div>
      ) : <p className="muted text-sm" style={{ margin: 0 }}>{richLabel(t('core.template.no_packages'))}</p>)}

      {choice.kind === 'package' && (
        <div className="ns-drop">
          <label htmlFor={`${domId}-file`} className="btn btn--secondary">{choice.file ? t('core.template.choose_another_file') : t('core.template.choose_file')}</label>
          <input id={`${domId}-file`} type="file" accept={ACCEPTED_PACKAGE_FILES} className="ns-sr" disabled={phase === 'creating'}
            onChange={event => setChoice({ kind: 'package', file: event.target.files?.[0] ?? null })} />
          <span className="muted text-sm">{choice.file ? `${choice.file.name} · ${formatBytes(choice.file.size)}` : t('core.template.file_hint')}</span>
        </div>
      )}

      {phase === 'previewing' && <div className="ns-progress" role="status"><progress aria-label={t('core.template.checking_label')} /><span className="text-sm">{t('core.template.checking')}</span></div>}

      {preview && (
        <div className={`stack ns-preview${phase === 'previewing' ? ' ns-stale' : ''}`}>
          {signature && (
            <div className={`ns-signature ns-signature--${signature.tone}`} role={signature.blocks ? 'alert' : 'note'} aria-label={t('core.template.signature')}>
              <strong>{signature.label}</strong> <span>{signature.blocks ? t('core.template.signature.blocked') : signature.text}</span>
            </div>
          )}
          <dl className="ns-facts">
            <dt>{preview.package ? t('core.template.fact.package') : t('core.template.fact.site')}</dt>
            <dd>{preview.package ? <>{preview.package.name} <span className="muted">{preview.package.version}</span></> : preview.source.name}</dd>
            {preview.package && <><dt>{t('core.template.fact.publisher')}</dt><dd>{startPublisher(preview, t)}</dd></>}
            {preview.package && <><dt>{t('core.template.fact.licence')}</dt><dd>{preview.package.licence ? (packageLinkUrl(preview.package.licence.url) ? <a href={preview.package.licence.url} target="_blank" rel="noopener noreferrer nofollow">{preview.package.licence.name}</a> : preview.package.licence.name) : <span className="muted">{t('core.template.fact.licence_missing')}</span>}</dd></>}
            {preview.language && <><dt>{t('core.template.fact.language')}</dt><dd>{preview.language}</dd></>}
            <dt>{t('core.template.fact.contains')}</dt>
            <dd>{startContents(preview, t)}{preview.counts.demo_media > 0 && <span className="muted"> · {t('core.template.demo_images', { count: preview.counts.demo_media })}</span>}</dd>
          </dl>
          {preview.warnings.length > 0 && (
            <div className="ns-warnings" role="note" aria-label={t('core.template.not_copied')}>
              <strong>{t('core.template.good_to_know')}</strong>
              <ul>{preview.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
            </div>
          )}
        </div>
      )}

      <fieldset className="ns-fieldset">
        <legend>{t('core.template.look')}</legend>
        {NEW_SITE_DESIGN_MODES.map(mode => (
          <label key={mode.value} className="ns-radio">
            <input type="radio" name={`${domId}-design`} value={mode.value} checked={design === mode.value} disabled={phase === 'creating'} onChange={() => setDesign(mode.value)} />
            <span><strong>{t(`core.template.look.${mode.value}`)}</strong> <span className="muted text-sm">{t(`core.template.look.${mode.value}_help`)}</span></span>
          </label>
        ))}
      </fieldset>

      {needsFontLicence && design === 'full' && (
        <label className="ns-check">
          <input type="checkbox" checked={fontLicence} onChange={event => setFontLicence(event.target.checked)} />
          <span>{t('core.template.font_licence', { fonts: preview!.needs.fonts.join(', ') })} <span className="muted text-sm">{t('core.template.font_licence_help')}</span></span>
        </label>
      )}

      {needsScripts && (
        <div className="stack">
          <p className="text-sm" style={{ margin: 0 }}>{richLabel(t('core.template.scripts.intro'))}</p>
          <ul className="text-sm">{startScriptLines(preview, t).map(line => <li key={line}>{line}</li>)}</ul>
          <label className="ns-check">
            <input type="checkbox" checked={allowScripts} onChange={event => setAllowScripts(event.target.checked)} />
            <span>{t('core.template.scripts.allow')} <span className="muted text-sm">{t('core.template.scripts.allow_help')}</span></span>
          </label>
        </div>
      )}

      <label className="ns-check">
        <input type="checkbox" checked={demo} disabled={phase === 'creating'} onChange={event => setDemo(event.target.checked)} />
        <span>{t('core.template.demo')} <span className="muted text-sm">{t('core.template.demo_help')}</span></span>
      </label>

      {error && (
        <div className="ns-error" role="alert">
          <p style={{ margin: 0 }}><strong>{error.message}</strong></p>
          {error.details.length > 0 && <ul>{error.details.slice(0, 20).map((detail, index) => <li key={index}>{detail}</li>)}</ul>}
        </div>
      )}
      {blockers.length > 0 && phase !== 'previewing' && <ul className="ns-blockers muted text-sm">{blockers.map(reason => <li key={reason}>{reason}</li>)}</ul>}
      <div>
        <button type="button" className="btn" disabled={busy || blockers.length > 0} onClick={() => void create()}>
          {phase === 'creating' ? t('core.template.creating') : t('core.template.create')}
        </button>
      </div>
      {phase === 'creating' && <p className="muted text-sm" role="status" style={{ margin: 0 }}>{t('core.template.copying')}</p>}
    </section>
  );
}
