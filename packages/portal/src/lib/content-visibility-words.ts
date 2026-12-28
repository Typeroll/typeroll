// A page's row in the content lists (Site overview, Pages) in the person's
// interface language. The same decisions as visibilityLabel() in ./visibility,
// which keeps the English words for the API, MCP and the other screens.
import type { Translator } from '../i18n';
import { visibilityLabel, type Visibility } from './visibility';

type Row = (Pick<Visibility, 'state' | 'earlier_version_visible'> & { scheduled?: Visibility['scheduled'] }) | null;

const STATUS = { draft: 'content.publish.status.draft', review: 'content.publish.status.review', unlisted: 'content.publish.status.unlisted', published: 'content.publish.status.published' } as const;

export function visibilityRowWords(visibility: Row, status: string, t: Translator, time?: (iso: string) => string): ReturnType<typeof visibilityLabel> {
  const { tone } = visibilityLabel(visibility, status, time);
  const label = status in STATUS ? t(STATUS[status as keyof typeof STATUS]) : status;
  const saved = status === 'published' ? t('content.pages.visibility.saved') : label;
  if (!visibility) return { label: saved, note: null, tone };
  switch (visibility.state) {
    case 'visible': return { label, note: null, tone };
    case 'waiting': return {
      label: status === 'unlisted' ? label : visibility.earlier_version_visible ? t('content.pages.visibility.earlier_version') : visibility.earlier_version_visible === false ? t('content.pages.visibility.not_visible_yet') : t('content.pages.visibility.saved'),
      note: t('content.pages.visibility.waits'), tone,
    };
    case 'updating': return { label: saved, note: t('content.pages.visibility.updating'), tone };
    case 'failed': return { label: t('content.pages.visibility.not_shown'), note: t('content.pages.visibility.not_updated'), tone };
    case 'not_listed': return { label: saved, note: t('content.pages.visibility.not_listed'), tone };
    case 'leaving': return { label, note: t('content.pages.visibility.leaving'), tone };
    case 'scheduled': return { label: t('content.common.scheduled'), note: visibility.scheduled && time ? t('content.pages.visibility.becomes_visible', { time: time(visibility.scheduled.at) }) : t('content.pages.visibility.becomes_visible_set'), tone };
    default: return { label: saved, note: null, tone };
  }
}
