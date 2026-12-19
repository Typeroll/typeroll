// Which content types a person may change: all of them, or only chosen ones
// (lib/content-limit.ts). Used when inviting and when changing access.

export interface ContentTypeOption { id: string; label: string }

export const contentTypeLabels = (types: readonly string[], options: readonly ContentTypeOption[]): string =>
  types.map(type => options.find(option => option.id === type)?.label ?? type).join(', ');

interface ChecksProps {
  options: readonly ContentTypeOption[];
  value: readonly string[];
  onChange: (next: string[]) => void;
  idPrefix: string;
  legend: string;
  disabled?: boolean;
}

/** One checkbox per content type. */
export function ContentTypeChecks({ options, value, onChange, idPrefix, legend, disabled }: ChecksProps) {
  return (
    <fieldset className="content-type-choice" disabled={disabled} data-content-types>
      <legend className="text-sm">{legend}</legend>
      {options.map(option => (
        <label key={option.id} htmlFor={`${idPrefix}-type-${option.id}`}>
          <input id={`${idPrefix}-type-${option.id}`} type="checkbox" checked={value.includes(option.id)}
            onChange={event => onChange(event.target.checked ? [...value, option.id] : value.filter(item => item !== option.id))} />
          {option.label}
        </label>
      ))}
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
    </fieldset>
  );
}

/** All content (null) or only chosen types. */
export function ContentTypeChoice({ options, value, onChange, idPrefix, disabled }: {
  options: readonly ContentTypeOption[]; value: readonly string[] | null; onChange: (next: string[] | null) => void; idPrefix: string; disabled?: boolean;
}) {
  return (
    <>
      <fieldset className="content-type-choice" disabled={disabled}>
        <legend className="text-sm">May change</legend>
        <label htmlFor={`${idPrefix}-all`}>
          <input id={`${idPrefix}-all`} type="radio" name={`${idPrefix}-content`} checked={value === null} onChange={() => onChange(null)} />
          All content
        </label>
        <label htmlFor={`${idPrefix}-some`}>
          <input id={`${idPrefix}-some`} type="radio" name={`${idPrefix}-content`} checked={value !== null} onChange={() => onChange([])} />
          Only some content types
        </label>
        <style dangerouslySetInnerHTML={{ __html: CSS }} />
      </fieldset>
      {value !== null && <ContentTypeChecks options={options} value={value} onChange={onChange} idPrefix={idPrefix} legend="Content types" disabled={disabled} />}
    </>
  );
}

const CSS = `
.content-type-choice { display: grid; gap: .1rem; border: 0; margin-inline: 0; margin-bottom: 0; padding: 0; min-width: 0; }
.content-type-choice legend { padding: 0; margin-bottom: .25rem; font-weight: 600; }
.content-type-choice label { display: flex; gap: .5rem; align-items: center; min-height: 2rem; font-weight: 400; cursor: pointer; overflow-wrap: anywhere; }
.content-type-choice input { width: auto; margin: 0; flex-shrink: 0; }
@media (pointer: coarse) { .content-type-choice label { min-height: 44px; } }
`;
