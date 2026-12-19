/**
 * What the portal asks before a publication starts. Every Publish control
 * (the Publish menu, the Overview's deploy button and the notice after a
 * save) asks with these words, so the question always names where the site is
 * published and what happens. The dialog itself is lib/confirm-dialog.ts.
 */
import type { PublicationTargetsView } from './liveDomainConfirmation';
import type { ConfirmationText } from '../lib/confirm-dialog';

const hostOf = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');

/** What a publication of the saved site does, for its targets as the publishing check reported them. */
export function publicationConfirmation(publication: PublicationTargetsView | null | undefined): ConfirmationText {
  const keepWorking = 'Typeroll builds the site from its saved content, which takes a few minutes. You can keep working meanwhile; edits that are not saved are not included.';
  if (publication?.production && publication.live_domains.length) {
    const live = publication.live_domains.map(hostOf);
    const others = publication.targets.filter(target => !publication.live_domains.includes(target)).map(hostOf);
    return {
      title: `Publish to your live website ${live.join(', ')}?`,
      body: [
        `Visitors of ${live.join(' and ')} see the saved content as soon as the publication finishes.${others.length ? ` It also updates ${others.join(' and ')}.` : ''}`,
        keepWorking,
      ],
      confirmLabel: `Publish to ${live[0]}`,
      live: true,
    };
  }
  const address = publication?.targets[0] ? hostOf(publication.targets[0]) : null;
  if (address && /^preview-site-[a-f0-9]{16}\./.test(address)) {
    return {
      title: 'Build the static preview?',
      body: [
        `${address} will show this saved version. This build replaces the previous static preview at the same address.`,
        keepWorking,
      ],
      confirmLabel: 'Build static preview',
    };
  }
  return {
    title: 'Publish the site?',
    body: [
      address
        ? `The site is published at its test address ${address}. This is not a live website yet: only people who have the address see it.`
        : 'The site is published with its saved content.',
      keepWorking,
    ],
    confirmLabel: 'Publish',
  };
}

/** The question when the server reports edits that are not saved. */
export function unsavedConfirmation(unsaved: Array<{ kind: string; id: string }>): ConfirmationText {
  return {
    title: 'Publish without your unsaved edits?',
    body: ['These edits are not saved, so this publication leaves them out. They stay where they are; save them and publish again to include them.'],
    items: unsaved.map(target => `${target.kind}: ${target.id}`),
    confirmLabel: 'Publish saved content',
  };
}
