/**
 * What the portal asks before a publication starts. Every Publish control
 * (the Publish menu, the Overview's deploy button and the notice after a
 * save) asks with these words, so the question always names where the site is
 * published and what happens. The dialog itself is lib/confirm-dialog.ts.
 */
import type { PublicationTargetsView } from './liveDomainConfirmation';
import type { ConfirmationText } from '../lib/confirm-dialog';
import { ENGLISH, type CoreT } from './publishing-text';

/** Cancel in the reader's language; the dialog's own English word without one. */
const cancelIn = (t: CoreT): { cancelLabel?: string } => (t === ENGLISH ? {} : { cancelLabel: t('core.common.cancel') });

const hostOf = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');

/** What a publication of the saved site does, for its targets as the publishing check reported them. */
export function publicationConfirmation(publication: PublicationTargetsView | null | undefined, t: CoreT = ENGLISH): ConfirmationText {
  const keepWorking = t('core.publish.keep_working');
  const and = ` ${t('core.publish.and')} `;
  if (publication?.production && publication.live_domains.length) {
    const live = publication.live_domains.map(hostOf);
    const others = publication.targets.filter(target => !publication.live_domains.includes(target)).map(hostOf);
    return {
      title: t('core.publish.live.title', { domains: live.join(', ') }),
      body: [
        others.length ? t('core.publish.live.body_also', { domains: live.join(and), others: others.join(and) }) : t('core.publish.live.body', { domains: live.join(and) }),
        keepWorking,
      ],
      confirmLabel: t('core.publish.live.confirm', { domain: live[0]! }),
      live: true,
      ...cancelIn(t),
    };
  }
  const address = publication?.targets[0] ? hostOf(publication.targets[0]) : null;
  if (address && /^preview-site-[a-f0-9]{16}\./.test(address)) {
    return {
      title: t('core.publish.preview.title'),
      body: [t('core.publish.preview.body', { address }), keepWorking],
      confirmLabel: t('core.publish.preview.confirm'),
      ...cancelIn(t),
    };
  }
  return {
    title: t('core.publish.test.title'),
    body: [address ? t('core.publish.test.body_address', { address }) : t('core.publish.test.body'), keepWorking],
    confirmLabel: t('core.publish.test.confirm'),
    ...cancelIn(t),
  };
}

/** The question when the server reports edits that are not saved. */
export function unsavedConfirmation(unsaved: Array<{ kind: string; id: string }>, t: CoreT = ENGLISH): ConfirmationText {
  return {
    title: t('core.publish.unsaved.title'),
    body: [t('core.publish.unsaved.body')],
    items: unsaved.map(target => `${target.kind}: ${target.id}`),
    confirmLabel: t('core.publish.unsaved.confirm'),
    ...cancelIn(t),
  };
}
