import type { PageActionTarget } from '../components/PageActions';
import type { ContentPageRow } from './content-pages';

/** What the page actions (address, date, duplicate, delete) need to know about a page. */
export const pageActionTarget = (page: ContentPageRow): PageActionTarget => ({
  id: page.id, title: page.title, status: page.status, address: page.path || null, source: page.address_source, pattern: page.address_pattern,
  slug: page.slug, path: page.explicit_path, route_template: page.route_template, content_type_label: page.content_type_label, date_published: page.date_published,
  content_mode: page.content_mode,
  visibility: page.visibility && { state: page.visibility.state, live_on_save: page.visibility.live_on_save, earlier_version_visible: page.visibility.earlier_version_visible, record: page.visibility.record },
});
