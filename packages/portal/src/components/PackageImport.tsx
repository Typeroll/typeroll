// Import a Typeroll package (.typeroll) into the site: choose or drop the
// file, see who made it, its signature and licence, what it would create,
// reuse or rename, pick how much of its look to take, then import. The
// logic lives in package-import-model.ts.

import { useId, useRef, useState } from 'react';
import { packageLinkUrl, type PackageDesignMode } from '@typeroll/shared';
import {
  ACCEPTED_PACKAGE_FILES, DESIGN_MODES,
  choosableEntries, countLines, designLines, fontLine, formatBytes, importBlockers, importOptions, onlyFromSelection, scriptLines,
  packageApiError, packageFileProblem, packageFormData, packageWords, planGroups, publisherLine, reportCounts, reportSections, signatureNotice,
  type ChoosableEntry, type ImportReport, type InspectResult, type PackageApiError,
} from './package-import-model';
import { clientTranslator, type Labels } from '../i18n/client';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };

interface Props {
  siteId: string;
  /** Write access: importing changes the site. */
  canEdit: boolean;
  /** An administrator or builder (design rights) may import the whole look. */
  isAdmin: boolean;
  /** Tests start from an inspected package. */
  initial?: { file: File; result: InspectResult };
  /** The component's words in the person's interface language; English when left out. */
  labels?: Labels;
}

type Phase = 'idle' | 'inspecting' | 'ready' | 'importing' | 'done';

/** The package kinds with a name of their own (site.packages.kind.*). */
const PACKAGE_KINDS: readonly string[] = ['collection', 'site', 'clipboard'];

export default function PackageImport({ siteId, canEdit, isAdmin, initial, labels }: Props) {
  const t = clientTranslator(english, labels);
  const pt = packageWords(labels);
  // The file ending is set as code inside the sentence.
  const [introBefore = '', introAfter = ''] = t('site.packages.import.intro').split('{file}');
  const api = `/api/sites/${encodeURIComponent(siteId)}/packages`;
  const domId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const inputRef = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const [file, setFile] = useState<File | null>(initial?.file ?? null);
  const [phase, setPhase] = useState<Phase>(initial ? 'ready' : 'idle');
  const [result, setResult] = useState<InspectResult | null>(initial?.result ?? null);
  const [entries, setEntries] = useState<ChoosableEntry[]>(() => initial ? choosableEntries(initial.result.plan) : []);
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(initial ? choosableEntries(initial.result.plan).map(entry => entry.key) : []));
  const [planOnly, setPlanOnly] = useState<string[] | undefined>(undefined);
  const [design, setDesign] = useState<PackageDesignMode>('content');
  const [includeFonts, setIncludeFonts] = useState(true);
  const [fontLicence, setFontLicence] = useState(false);
  const [allowScripts, setAllowScripts] = useState(false);
  const [error, setError] = useState<PackageApiError | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [showEntries, setShowEntries] = useState(false);

  if (!canEdit) {
    return <section className="card stack pk-card" aria-labelledby={`${domId}-title`}>
      <h2 id={`${domId}-title`}>{t('site.packages.import.title')}</h2>
      <p className="muted" style={{ margin: 0 }}>{t('site.packages.import.needs_write')}</p>
    </section>;
  }

  const only = onlyFromSelection(entries, chosen);
  const selectionChanged = JSON.stringify(only ?? null) !== JSON.stringify(planOnly ?? null);

  async function inspect(next: { file: File; design: PackageDesignMode; includeFonts: boolean; only?: string[]; fresh?: boolean }) {
    const id = ++request.current;
    setPhase('inspecting');
    setError(null);
    try {
      const response = await fetch(`${api}/inspect`, { method: 'POST', body: packageFormData(next.file, importOptions(next)) });
      const body = await response.json().catch(() => null) as InspectResult | null;
      if (id !== request.current) return;
      if (!response.ok || !body?.package || !body.plan) {
        setError(packageApiError(body, response.status, 'Reading the package', pt));
        setPhase(next.fresh ? 'idle' : 'ready');
        if (next.fresh) setResult(null);
        return;
      }
      setResult(body);
      setPlanOnly(next.only);
      if (next.fresh || !next.only) {
        // The full list of entries comes from a plan made without `only`.
        const all = choosableEntries(body.plan);
        setEntries(all);
        if (next.fresh) setChosen(new Set(all.map(entry => entry.key)));
      }
      setPhase('ready');
    } catch (caught) {
      if (id !== request.current) return;
      setError({ message: caught instanceof Error ? caught.message : t('site.packages.import.read_failed'), details: [] });
      setPhase(next.fresh ? 'idle' : 'ready');
    }
  }

  function choose(next: File | null) {
    setReport(null);
    setError(null);
    setFontLicence(false);
    setAllowScripts(false);
    setShowEntries(false);
    const problem = packageFileProblem(next, pt);
    if (problem || !next) { setFile(null); setResult(null); setPhase('idle'); setError({ message: problem ?? t('site.packages.import.choose_file_error'), details: [] }); return; }
    setFile(next);
    setResult(null);
    setDesign('content');
    void inspect({ file: next, design: 'content', includeFonts, fresh: true });
  }

  function changeMode(mode: PackageDesignMode) {
    if (!file || mode === design) return;
    setDesign(mode);
    setFontLicence(false);
    setAllowScripts(false);
    void inspect({ file, design: mode, includeFonts, only: planOnly });
  }

  function changeFonts(value: boolean) {
    if (!file) return;
    setIncludeFonts(value);
    setFontLicence(false);
    setAllowScripts(false);
    void inspect({ file, design, includeFonts: value, only: planOnly });
  }

  function toggleEntry(key: string, on: boolean) {
    setChosen(current => {
      const next = new Set(current);
      if (on) next.add(key); else next.delete(key);
      return next;
    });
  }

  async function runImport() {
    if (!file || !result) return;
    setPhase('importing');
    setError(null);
    try {
      const options = importOptions({ design, includeFonts, only, fontLicenceConfirmed: result.needs.font_licence && fontLicence, allowScripts: result.needs.scripts === true && allowScripts });
      const response = await fetch(`${api}/import`, { method: 'POST', body: packageFormData(file, options) });
      const body = await response.json().catch(() => null) as { report?: ImportReport } | null;
      if (!response.ok || !body?.report) { setError(packageApiError(body, response.status, 'The import', pt)); setPhase('ready'); return; }
      setReport(body.report);
      setPhase('done');
    } catch (caught) {
      setError({ message: caught instanceof Error ? caught.message : t('site.packages.import.failed'), details: [] });
      setPhase('ready');
    }
  }

  function reset() {
    request.current++;
    setFile(null); setResult(null); setReport(null); setError(null); setPhase('idle'); setEntries([]); setChosen(new Set()); setPlanOnly(undefined);
    if (inputRef.current) inputRef.current.value = '';
  }

  const busy = phase === 'inspecting' || phase === 'importing';
  const blockers = result ? importBlockers({ result, isAdmin, fontLicenceConfirmed: fontLicence, scriptsAllowed: allowScripts, only }, pt) : [];

  return (
    <section className="card stack pk-card" aria-labelledby={`${domId}-title`}>
      <h2 id={`${domId}-title`}>{t('site.packages.import.title')}</h2>
      <p className="muted pk-intro">
        {introBefore}<code>.typeroll</code>{introAfter}
      </p>

      {phase !== 'done' && (
        <div
          className={`pk-drop${dragOver ? ' pk-drop--over' : ''}`}
          onDragOver={event => { event.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={event => { event.preventDefault(); setDragOver(false); const dropped = event.dataTransfer.files?.[0]; if (dropped && !busy) choose(dropped); }}
        >
          <label htmlFor={`${domId}-file`} className="btn btn--secondary">{file ? t('site.packages.import.choose_another') : t('site.packages.import.choose_file')}</label>
          <input ref={inputRef} id={`${domId}-file`} type="file" accept={ACCEPTED_PACKAGE_FILES} className="pk-sr" disabled={busy}
            onChange={event => choose(event.target.files?.[0] ?? null)} />
          <span className="muted text-sm">{file ? `${file.name} · ${formatBytes(file.size)}` : t('site.packages.import.drop')}</span>
        </div>
      )}

      {phase === 'inspecting' && (
        <div className="pk-progress" role="status">
          <progress aria-label={t('site.packages.import.reading')} />
          <span className="text-sm">{result ? t('site.packages.import.updating_plan') : file ? t('site.packages.import.uploading', { name: `${file.name} (${formatBytes(file.size)})` }) : t('site.packages.import.uploading_generic')}</span>
        </div>
      )}
      {phase === 'importing' && (
        <div className="pk-progress" role="status">
          <progress aria-label={t('site.packages.import.importing_label')} />
          <span className="text-sm">{t('site.packages.import.importing', { name: result?.package.name ?? '' })}</span>
        </div>
      )}

      {error && (
        <div className="pk-error" role="alert">
          <p style={{ margin: 0 }}><strong>{error.message}</strong></p>
          {error.details.length > 0 && <ul>{error.details.slice(0, 50).map((detail, index) => <li key={index}>{detail}</li>)}</ul>}
          {error.details.length > 50 && <p className="text-sm" style={{ margin: 0 }}>{t('site.packages.import.more_details', { count: error.details.length - 50 })}</p>}
        </div>
      )}

      {result && phase !== 'done' && (
        <div className={`stack pk-inspected${phase === 'inspecting' ? ' pk-stale' : ''}`}>
          <PackageSummary result={result} labels={labels} />

          {result.warnings.length > 0 && (
            <div className="pk-warnings" role="note" aria-label={t('site.packages.warnings')}>
              <strong>{t('site.packages.import.before')}</strong>
              <ul>{result.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
            </div>
          )}

          <fieldset className="pk-fieldset">
            <legend>{t('site.packages.import.look_title')}</legend>
            {DESIGN_MODES.map(mode => {
              const disabled = busy || (mode.adminOnly && !isAdmin);
              return (
                <label key={mode.value} className={`pk-radio${disabled ? ' pk-radio--disabled' : ''}`}>
                  <input type="radio" name={`${domId}-design`} value={mode.value} checked={design === mode.value} disabled={disabled}
                    onChange={() => changeMode(mode.value)} />
                  <span><strong>{t(`site.packages.import.mode.${mode.value}`)}</strong><span className="muted text-sm"> {t(`site.packages.import.mode_help.${mode.value}`)}</span>
                    {mode.adminOnly && !isAdmin && <span className="muted text-sm pk-block">{t('site.packages.import.whole_look_note')}</span>}
                  </span>
                </label>
              );
            })}
            {design === 'full' && (
              <label className="pk-check">
                <input type="checkbox" checked={includeFonts} disabled={busy} onChange={event => changeFonts(event.target.checked)} />
                <span>{t('site.packages.import.include_fonts')} <span className="muted text-sm">{t('site.packages.import.include_fonts_help')}</span></span>
              </label>
            )}
          </fieldset>

          <PlanView result={result} labels={labels} />

          {entries.length > 1 && (
            <div className="stack pk-entries">
              <button type="button" className="btn btn--ghost btn--sm pk-toggle" aria-expanded={showEntries} onClick={() => setShowEntries(open => !open)}>
                {showEntries ? t('site.packages.import.hide_entries') : t('site.packages.import.choose_entries')} <span className="muted">({only ? t('site.packages.chosen_of', { chosen: only.length, total: entries.length }) : t('site.packages.import.entries_all', { total: entries.length })})</span>
              </button>
              {showEntries && <>
                <p className="muted text-sm" style={{ margin: 0 }}>{t('site.packages.import.entries_help')}</p>
                <div className="pk-row">
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => setChosen(new Set(entries.map(entry => entry.key)))}>{t('site.packages.import.choose_all')}</button>
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => setChosen(new Set())}>{t('site.packages.import.choose_none')}</button>
                </div>
                <ul className="pk-list">
                  {entries.map(entry => (
                    <li key={entry.key}>
                      <label className="pk-check">
                        <input type="checkbox" checked={chosen.has(entry.key)} onChange={event => toggleEntry(entry.key, event.target.checked)} />
                        <span>{entry.name} <span className="muted text-sm">{entry.section.replace(/_/g, ' ').replace('site field groups', 'site fields')}</span></span>
                      </label>
                    </li>
                  ))}
                </ul>
                {selectionChanged && file && (
                  <div><button type="button" className="btn btn--secondary btn--sm" disabled={busy || (only?.length === 0)}
                    onClick={() => void inspect({ file, design, includeFonts, only })}>{t('site.packages.import.update_plan')}</button></div>
                )}
              </>}
            </div>
          )}

          {result.needs.font_licence && (
            <label className="pk-check pk-licence">
              <input type="checkbox" checked={fontLicence} onChange={event => setFontLicence(event.target.checked)} />
              <span>{t('site.packages.import.font_licence')} <span className="muted text-sm">{t('site.packages.import.font_licence_help')}</span></span>
            </label>
          )}

          {result.needs.scripts && (
            <div className="stack pk-scripts">
              <p className="text-sm" style={{ margin: 0 }}><strong>{t('site.packages.import.scripts_title')}</strong> {t('site.packages.import.scripts_title_rest')}</p>
              <ul className="pk-list">{scriptLines(result.plan, pt).map(line => <li key={line} className="text-sm">{line}</li>)}</ul>
              <label className="pk-check pk-licence">
                <input type="checkbox" checked={allowScripts} onChange={event => setAllowScripts(event.target.checked)} />
                <span>{t('site.packages.import.scripts_allow')} <span className="muted text-sm">{t('site.packages.import.scripts_allow_help')}</span></span>
              </label>
            </div>
          )}

          {blockers.length > 0 && <ul className="pk-blockers">{blockers.map(reason => <li key={reason}>{reason}</li>)}</ul>}
          <div className="pk-row">
            <button type="button" className="btn" disabled={busy || blockers.length > 0 || selectionChanged} onClick={() => void runImport()}>
              {phase === 'importing' ? t('site.packages.import.importing_busy') : t('site.packages.import.button', { name: result.package.name })}
            </button>
            <button type="button" className="btn btn--ghost" disabled={phase === 'importing'} onClick={reset}>{t('site.common.cancel')}</button>
            {selectionChanged && <span className="muted text-sm">{t('site.packages.import.update_first')}</span>}
          </div>
        </div>
      )}

      {phase === 'done' && report && result && <ImportReportView siteId={siteId} report={report} result={result} onAnother={reset} labels={labels} />}
    </section>
  );
}

export function PackageSummary({ result, labels }: { result: InspectResult; labels?: Labels }) {
  const t = clientTranslator(english, labels);
  const pt = packageWords(labels);
  const pkg = result.package;
  const signature = signatureNotice(result.signature, pkg.author, pt);
  const counts = countLines(pkg.counts, pt);
  return (
    <div className="stack pk-summary">
      <div className="pk-summary__head">
        <h3>{pkg.name} <span className="muted pk-version">{pkg.version}</span></h3>
        <span className="pk-badge">{PACKAGE_KINDS.includes(pkg.kind) ? t(`site.packages.kind.${pkg.kind}`) : pkg.kind}</span>
      </div>
      {pkg.description && <p style={{ margin: 0 }}>{pkg.description}</p>}
      <div className={`pk-signature pk-signature--${signature.tone}`} role={signature.blocks ? 'alert' : 'note'} aria-label={t('site.packages.import.signature')}>
        <strong>{signature.label}</strong> <span>{signature.text}</span>
      </div>
      <dl className="pk-facts">
        <dt>{t('site.packages.import.publisher')}</dt>
        <dd>{publisherLine(result, pt)}{packageLinkUrl(pkg.author?.url) && <> · <a href={pkg.author.url} target="_blank" rel="noopener noreferrer nofollow">{pkg.author.url}</a></>}</dd>
        <dt>{t('site.packages.licence')}</dt>
        <dd>{pkg.licence ? (packageLinkUrl(pkg.licence.url) ? <a href={pkg.licence.url} target="_blank" rel="noopener noreferrer nofollow">{pkg.licence.name}</a> : pkg.licence.name) : <span className="muted">{t('site.packages.import.licence_missing')}</span>}</dd>
        {pkg.languages && pkg.languages.length > 0 && <><dt>{t('site.packages.import.sample_text')}</dt><dd>{pkg.languages.join(', ')}</dd></>}
        <dt>{t('site.packages.import.contains')}</dt>
        <dd>{counts.length ? counts.join(', ') : t('site.packages.import.nothing')}</dd>
      </dl>
    </div>
  );
}

export function PlanView({ result, labels }: { result: InspectResult; labels?: Labels }) {
  const t = clientTranslator(english, labels);
  const pt = packageWords(labels);
  // The Demo mark is set as a badge inside the sentence.
  const [mediaBefore = '', mediaAfter = ''] = t('site.packages.import.media_note').split('{demo}');
  const groups = planGroups(result.plan, pt);
  const design = designLines(result.plan.design, pt);
  const fonts = result.plan.fonts ?? [];
  const media = result.plan.media ?? [];
  return (
    <div className="stack pk-plan">
      <h3>{t('site.packages.import.plan_title')}</h3>
      {groups.length === 0 && <p className="muted" style={{ margin: 0 }}>{t('site.packages.import.plan_empty')}</p>}
      {groups.map(group => (
        <div key={group.section} className="pk-plan__group">
          <h4>{group.label} <span className="muted">({group.rows.length})</span></h4>
          <ul className="pk-plan__rows">
            {group.rows.map(row => (
              <li key={row.key} className={`pk-plan__row pk-plan__row--${row.action}`}>
                <span className="pk-plan__name">{row.name} <code>{row.id}</code></span>
                <span className="pk-action" title={row.detail}>{row.actionLabel}</span>
                {row.detail && row.action !== 'create' && <span className="muted text-sm pk-plan__detail">{row.detail}</span>}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {design.length > 0 && (
        <div className="pk-plan__group">
          <h4>{t('site.packages.import.design_settings')}</h4>
          <p className="text-sm" style={{ margin: 0 }}>{t('site.packages.import.design_replaces', { parts: design.join(', ').toLowerCase() })}</p>
        </div>
      )}
      {fonts.length > 0 && (
        <div className="pk-plan__group">
          <h4>{t('site.packages.import.font_files')} <span className="muted">({fonts.length})</span></h4>
          <p className="text-sm" style={{ margin: 0 }}>{fonts.map(fontLine).join(', ')}</p>
        </div>
      )}
      {media.length > 0 && (
        <div className="pk-plan__group">
          <h4>{t('site.packages.import.media')} <span className="muted">({media.length})</span></h4>
          <p className="text-sm" style={{ margin: 0 }}>{mediaBefore}<span className="pk-badge pk-badge--demo">{t('site.packages.demo')}</span>{mediaAfter}</p>
        </div>
      )}
    </div>
  );
}

export function ImportReportView({ siteId, report, result, onAnother, labels }: { siteId: string; report: ImportReport; result: InspectResult; onAnother?: () => void; labels?: Labels }) {
  const t = clientTranslator(english, labels);
  const pt = packageWords(labels);
  // The Demo mark and the link to the media library are set inside the sentence, in the order the language puts them.
  const replaceDemo = t('site.packages.import.replace_demo').split(/(\{demo\}|\{library\})/);
  const sections = reportSections(report, siteId, pt);
  return (
    <div className="stack pk-report" role="status">
      <p className="pk-done" style={{ margin: 0 }}><strong>{t('site.packages.import.done', { name: result.package.name, version: result.package.version })}</strong></p>
      {sections.length === 0 && <p className="muted" style={{ margin: 0 }}>{t('site.packages.import.nothing_new')}</p>}
      <ul className="pk-report__list">
        {sections.map(section => (
          <li key={section.section}>
            {section.href ? <a href={section.href}><strong>{section.label}</strong></a> : <strong>{section.label}</strong>}
            {' '}<span className="muted text-sm">{reportCounts(section, report, pt)}</span>
            {(section.created.length > 0 || section.renamed.length > 0) && (
              <ul className="pk-report__items">
                {[...section.created, ...section.renamed].slice(0, 30).map((item, index) => (
                  <li key={index}>{item.href ? <a href={item.href}>{item.label}</a> : item.label}</li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
      {(report.warnings ?? []).length > 0 && (
        <div className="pk-warnings" role="note" aria-label={t('site.packages.warnings')}><ul>{report.warnings!.map((warning, index) => <li key={index}>{warning}</li>)}</ul></div>
      )}
      {(result.plan.media ?? []).length > 0 && (
        <p className="text-sm" style={{ margin: 0 }}>
          {replaceDemo.map((part, index) => part === '{demo}' ? <span key={index} className="pk-badge pk-badge--demo">{t('site.packages.demo')}</span>
            : part === '{library}' ? <a key={index} href={`/app/sites/${encodeURIComponent(siteId)}/media`}>{t('site.packages.import.media_library')}</a>
            : part)}
        </p>
      )}
      {onAnother && <div><button type="button" className="btn btn--secondary" onClick={onAnother}>{t('site.packages.import.another')}</button></div>}
    </div>
  );
}
