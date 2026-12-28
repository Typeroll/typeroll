// The access group between the Organization and the Site in the sidebar (components/AccessGroupSwitcher.tsx).
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import AccessGroupSwitcher, { accessGroupHref } from '../../components/AccessGroupSwitcher';

const words = { singular: 'workspace', plural: 'workspaces' };
const render = (groups: Array<{ id: string; name: string }>, currentId: string) =>
  renderToStaticMarkup(createElement(AccessGroupSwitcher, { orgId: 'acme', groups, currentId, words }));
const source = (path: string) => fs.readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');

describe('the access group switcher', () => {
  it('shows the level with one group too, with nothing to open', () => {
    const html = render([{ id: 'f3b0c0de', name: 'Acme' }], 'f3b0c0de');
    expect(html).toContain('>Workspace</span>');
    expect(html).toContain('data-access-group-current="true">Acme</span>');
    expect(html).not.toContain('<button');
  });

  it('opens a menu with more than one group, under the provider’s word', () => {
    const html = render([{ id: 'main', name: 'Acme' }, { id: 'client', name: 'Client' }], 'client');
    expect(html).toContain('<button type="button" class="organization-switcher__trigger" aria-haspopup="true" aria-expanded="false">');
    expect(html).toContain('data-access-group-current="true">Client</span>');
  });

  it('links each choice to the portal’s own switch address', () => {
    expect(accessGroupHref('acme', 'client a')).toBe('/app/switch?organization_id=acme&group_id=client%20a');
  });

  it('replaces the Organization choice, so the menu has two choices at most', () => {
    const layout = source('layouts/AppLayout.astro');
    expect(layout).toContain('{!siteOnly && !accessGroup && <OrganizationSwitcher');
    expect(layout).toContain('{!siteOnly && accessGroup && <AccessGroupSwitcher');
  });

  it('sits where the Organization choice was, before the Site, and the site lists follow it', () => {
    const layout = source('layouts/AppLayout.astro');
    const organization = layout.indexOf('<OrganizationSwitcher');
    const group = layout.indexOf('<AccessGroupSwitcher');
    const site = layout.indexOf('<SiteSwitcher');
    expect(organization).toBeGreaterThan(-1);
    expect(group).toBeGreaterThan(organization);
    expect(site).toBeGreaterThan(group);
    expect(layout).toContain('sitesInCurrentGroup(ownedSites, accessGroup)');
    expect(source('pages/app/index.astro')).toContain('sitesInCurrentGroup(allSites, accessGroup)');
  });

  it('is preselected on the New site page, which always says where the Site is created', () => {
    const page = source('pages/app/sites/new.astro');
    expect(page).toContain('creationGroups.find(group => group.id === standingGroup)');
    expect(page).toContain('{creationGroups.length > 0 && <div class="card stack ns-access-group"');
    expect(page).not.toContain('(default)');
  });
});
