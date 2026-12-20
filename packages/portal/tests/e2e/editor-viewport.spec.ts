import { test, expect, devices, type Page } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, e2eStore, PORTAL_ORIGIN } from './helpers/store';

// On a tablet the editor is exactly one viewport tall: only its panels scroll.
// A field low in the Settings panel that gets focus (as iOS does when the
// keyboard opens) must scroll that panel, never the window, so the header
// and the panel tabs stay on screen.
test.use({ hasTouch: true });

async function layout(page: Page) {
  return page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
    scrollY: window.scrollY,
    mainScroll: document.querySelector('.app-main--bare')!.scrollTop,
    editorScroll: document.querySelector('.block-editor')!.scrollTop,
    bodyScroll: document.querySelector('.block-editor__body')!.scrollTop,
    topbar: Math.round(document.querySelector('.block-editor__topbar')!.getBoundingClientRect().top),
    tabs: document.querySelector('.block-editor__mobile-nav')!.getBoundingClientRect().top,
  }));
}

test('the block editor stays one viewport tall on an iPad in portrait when a low field gets focus', async ({ page }, info) => {
  const typeId = `viewport-posts-${info.project.name}`;
  const id = `viewport-post-${info.project.name}`;
  const typeFile = `${DEFAULT_MAIN}/content_types/${typeId}`;
  const pageFile = `${DEFAULT_MAIN}/pages/${id}`;
  const details = Array.from({ length: 10 }, (_, index) => ({ name: `detail_${index}`, type: 'text', label: `Detail ${index}` }));
  await e2eStore.set(typeFile, { id: typeId, name: typeId, label_singular: 'Post', label_plural: 'Posts', route_template: `/${typeId}/{slug}`,
    fields: [{ name: 'cover', type: 'image', label: 'Cover image' }, ...details, { name: 'customer', type: 'text', label: 'Customer' }] });
  await e2eStore.set(pageFile, { id, title: 'Viewport post', slug: id, status: 'draft', content_type: typeId, content_mode: 'blocks',
    blocks: [{ id: 'heading', type: 'core/heading', data: { text: 'Viewport heading', level: 'h2' } }] });
  try {
    await page.setViewportSize({ width: 834, height: 1194 });
    await gotoReady(page, `/app/sites/default/pages/${id}`);
    await page.getByRole('button', { name: 'Page settings', exact: true }).click();
    const customer = page.getByLabel('Customer', { exact: true });
    await expect(customer).toBeAttached();

    let state = await layout(page);
    expect(state.scrollHeight).toBeLessThanOrEqual(state.innerHeight);

    await customer.focus();
    await customer.evaluate(element => element.scrollIntoView({ block: 'end' }));
    await customer.fill('Norrsken Energi');
    await expect(customer).toBeInViewport();
    state = await layout(page);
    expect(state).toMatchObject({ scrollY: 0, mainScroll: 0, editorScroll: 0, bodyScroll: 0, topbar: 0 });
    expect(state.scrollHeight).toBeLessThanOrEqual(state.innerHeight);
    expect(state.tabs).toBeGreaterThan(0);
    await expect(page.locator('.block-editor__exit')).toBeInViewport();
    await expect(page.getByRole('navigation', { name: 'Editor panels' })).toBeInViewport();

    // The window itself does not scroll either.
    await page.evaluate(() => window.scrollTo(0, 600));
    expect((await layout(page)).scrollY).toBe(0);
    await page.screenshot({ path: info.outputPath('ipad-portrait-settings.png') });
  } finally {
    await e2eStore.delete(pageFile);
    await e2eStore.delete(typeFile);
  }
});

// The header, footer and page-template editor uses the same one-panel layout
// on a tablet: full-width Structure with readable names, a real preview of
// the header on a page, and the inspector as its own panel.
test('the header editor shows one panel at a time with a preview on an iPad in portrait', async ({ page }, info) => {
  const headerFile = `${DEFAULT_MAIN}/partials/header`;
  const original = await e2eStore.get(headerFile);
  const named = (id: string, name: string, type: string, data: Record<string, unknown>, children?: unknown[]) => ({ id, name, type, data, ...(children ? { children } : {}) });
  await e2eStore.set(headerFile, { name: 'Main header', kind: 'header', content_mode: 'blocks', status: 'published', blocks: [
    named('hdr-section', 'Header section', 'core/section', {}, [
      named('hdr-container', 'Header container', 'core/container', {}, [
        named('hdr-title', 'Site name heading', 'core/heading', { text: 'Viewport Studio header', level: 'h2' }),
        named('hdr-nav', 'Navigation for desktop', 'core/navigation', { links: [{ label: 'Home', href: '/' }] }),
      ]),
    ]),
  ] });
  try {
    await page.setViewportSize({ width: 834, height: 1194 });
    await gotoReady(page, '/app/sites/default/partials/header');
    await page.screenshot({ path: info.outputPath('ipad-portrait-header-open.png') });

    const panels = page.getByRole('navigation', { name: 'Editor panels' });
    await expect(panels).toBeVisible();
    // The save model is stated where the person edits.
    await expect(page.getByText('Saves as you edit', { exact: false }).first()).toBeVisible();

    // Structure fills the width, so every name is readable in full.
    await panels.getByRole('button', { name: 'Blocks', exact: true }).click();
    await page.getByRole('button', { name: 'Structure', exact: true }).click();
    const names = page.locator('.block-editor__tree-row .block-editor__block-name');
    await expect(names).toHaveCount(4);
    for (const name of ['Header section', 'Header container', 'Site name heading', 'Navigation for desktop']) {
      const row = page.getByRole('button', { name: `Edit ${name}`, exact: true });
      await expect(row).toBeVisible();
      expect(await row.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    }
    await expect(page.locator('#block-editor-preview')).toBeHidden();

    // The preview shows the header on a page of the site.
    await panels.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.locator('#block-editor-blocks')).toBeHidden();
    const preview = page.frameLocator('iframe[title="Header preview"]');
    await expect(preview.getByRole('heading', { name: 'Viewport Studio header' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('ipad-portrait-header-preview.png') });

    // Selecting a block opens it in the inspector panel.
    await panels.getByRole('button', { name: 'Blocks', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Site name heading', exact: true }).click();
    await panels.getByRole('button', { name: 'Edit block', exact: true }).click();
    await expect(page.getByLabel('Heading text')).toBeVisible();
    await page.getByLabel('Heading text').fill('Viewport Studio edited');
    await page.getByLabel('Heading text').press('Tab');
    await expect.poll(async () => (await e2eStore.read(headerFile)).blocks[0].children[0].children[0].data.text).toBe('Viewport Studio edited');
    await panels.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(preview.getByRole('heading', { name: 'Viewport Studio edited' })).toBeVisible();

    // Each save keeps the version before it; History restores one.
    await page.getByRole('button', { name: 'History', exact: true }).click();
    await expect(panels.getByRole('button', { name: 'History', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('region', { name: 'History' }).getByRole('button', { name: 'Restore' }).first()).toBeVisible();

    // Still one viewport tall: only the panels scroll.
    const state = await page.evaluate(() => ({ scrollHeight: document.documentElement.scrollHeight, innerHeight: window.innerHeight }));
    expect(state.scrollHeight).toBeLessThanOrEqual(state.innerHeight);
    await page.screenshot({ path: info.outputPath('ipad-portrait-header-edited.png') });
  } finally {
    if (original) await e2eStore.set(headerFile, original);
    else await e2eStore.delete(headerFile);
  }
});

// Touch screens have no double-click (a double-tap zooms) and often no click
// on plain text: a tap in the canvas selects the block, keeps the canvas in
// view with a bar that opens the block's fields, and a second tap on the
// selected block's text edits it in place.
test('a tap in the canvas selects a block and a second tap edits its text on an iPad in portrait', async ({ page }, info) => {
  const id = `touch-canvas-${info.project.name}`;
  const pageFile = `${DEFAULT_MAIN}/pages/${id}`;
  await e2eStore.set(pageFile, { id, title: 'Touch canvas', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'blocks', blocks: [
    { id: 'touch-heading', type: 'core/heading', data: { text: 'Tap this heading', level: 'h2' } },
    { id: 'touch-text', type: 'core/prose', data: { content: '<p>Plain paragraph</p>' } },
  ] });
  const workingCopy = async () => JSON.stringify((await (await page.request.get(`/api/sites/default/working-copy/page/${id}`)).json()).working_copy ?? null);
  try {
    await page.setViewportSize({ width: 834, height: 1194 });
    await gotoReady(page, `/app/sites/default/pages/${id}`);
    const panels = page.getByRole('navigation', { name: 'Editor panels' });
    await panels.getByRole('button', { name: 'Preview', exact: true }).tap();
    const preview = page.frameLocator('iframe[title="Preview"]');
    const heading = preview.locator('[data-edit="touch-heading:text"]');
    await expect(heading).toHaveText('Tap this heading');

    await heading.tap();
    const bar = page.getByRole('group', { name: 'Selected block' });
    await expect(bar).toContainText('Tap this heading');
    await expect(preview.locator('[data-block-id="touch-heading"]')).toHaveAttribute('data-tr-editor-highlight', 'selected');
    // The canvas stays in view; the bar opens the block's fields.
    await expect(panels.getByRole('button', { name: 'Preview', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.screenshot({ path: info.outputPath('ipad-portrait-tap-selected.png') });

    await heading.tap();
    await expect(heading).toHaveAttribute('contenteditable', /.+/);
    await heading.fill('Edited with a tap');
    await heading.press('Enter');
    await expect.poll(workingCopy).toContain('Edited with a tap');

    await bar.getByRole('button', { name: 'Edit block', exact: true }).tap();
    await expect(page.getByLabel('Heading text', { exact: true })).toHaveValue('Edited with a tap');
  } finally {
    await page.request.delete(`/api/sites/default/working-copy/page/${id}`, { headers: { Origin: PORTAL_ORIGIN } });
    await e2eStore.deleteTree(pageFile);
  }
});

// The same on iOS-like devices (WebKit with the device's viewport, touch and
// mobile metrics). Playwright cannot swipe; a touch that moves or scrolls is
// covered by the bridge's unit test.
for (const name of ['iPad Pro 11', 'iPhone 13'] as const) {
  test.describe(`on an ${name}`, () => {
    const { defaultBrowserType: _browser, ...device } = devices[name];
    test.use(device);
    test.skip(({ browserName }) => browserName !== 'webkit', 'iOS device emulation runs in WebKit');

    test(`a tap selects a block and a second tap edits it (${name})`, async ({ page }, info) => {
      const id = `touch-device-${name.replace(/\W+/g, '-').toLowerCase()}`;
      const pageFile = `${DEFAULT_MAIN}/pages/${id}`;
      await e2eStore.set(pageFile, { id, title: 'Touch device', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'blocks', blocks: [
        { id: 'dev-heading', type: 'core/heading', data: { text: 'Device heading', level: 'h2' } },
        ...Array.from({ length: 12 }, (_, index) => ({ id: `dev-text-${index}`, type: 'core/prose', data: { content: `<p>Paragraph ${index} with enough words to fill a line or two on a small screen.</p>` } })),
      ] });
      const workingCopy = async () => JSON.stringify((await (await page.request.get(`/api/sites/default/working-copy/page/${id}`)).json()).working_copy ?? null);
      try {
        await gotoReady(page, `/app/sites/default/pages/${id}`);
        await page.getByRole('navigation', { name: 'Editor panels' }).getByRole('button', { name: 'Preview', exact: true }).tap();
        const preview = page.frameLocator('iframe[title="Preview"]');
        const heading = preview.locator('[data-edit="dev-heading:text"]');
        await expect(heading).toHaveText('Device heading');

        const bar = page.getByRole('group', { name: 'Selected block' });

        await heading.tap();
        await expect(bar).toContainText('Device heading');
        await heading.tap();
        await expect(heading).toHaveAttribute('contenteditable', /.+/);
        await heading.fill('Device heading edited');
        await heading.press('Enter');
        await expect.poll(workingCopy).toContain('Device heading edited');
        await page.screenshot({ path: info.outputPath('device-tap-edit.png') });
      } finally {
        await page.request.delete(`/api/sites/default/working-copy/page/${id}`, { headers: { Origin: PORTAL_ORIGIN } });
        await e2eStore.deleteTree(pageFile);
      }
    });
  });
}

// iPad landscape gets three panes. The Structure names use the row's width
// (the row actions show on the selected or hovered row), and the canvas takes
// taps the same way.
test('the Structure tree shows full names and the canvas takes taps on an iPad in landscape', async ({ page }, info) => {
  const id = `touch-landscape-${info.project.name}`;
  const pageFile = `${DEFAULT_MAIN}/pages/${id}`;
  const names = ['Before and after', 'Two columns', 'Key figures', 'Studio Norrsken'];
  await e2eStore.set(pageFile, { id, title: 'Touch landscape', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'blocks', blocks: [
    ...names.map((name, index) => ({ id: `land-${index}`, name, type: 'core/heading', data: { text: `${name} heading`, level: 'h2' } })),
  ] });
  try {
    await page.setViewportSize({ width: 1194, height: 834 });
    await gotoReady(page, `/app/sites/default/pages/${id}`);
    await page.getByRole('button', { name: 'Structure', exact: true }).click();
    for (const name of names) {
      const row = page.getByRole('button', { name: `Edit ${name}`, exact: true });
      await expect(row).toBeVisible();
      expect(await row.evaluate(element => element.scrollWidth <= element.clientWidth + 1), name).toBe(true);
    }
    await page.screenshot({ path: info.outputPath('ipad-landscape-tree.png') });

    const preview = page.frameLocator('iframe[title="Preview"]');
    const heading = preview.locator('[data-edit="land-3:text"]');
    await heading.tap();
    await expect(page.locator('.block-editor__tree-row[data-selected]')).toContainText('Studio Norrsken');
    await expect(page.getByLabel('Heading text', { exact: true })).toHaveValue('Studio Norrsken heading');
    await heading.tap();
    await expect(heading).toHaveAttribute('contenteditable', /.+/);
    await heading.press('Escape');
    await expect(heading).not.toHaveAttribute('contenteditable', /.+/);
  } finally {
    await e2eStore.deleteTree(pageFile);
  }
});

// I005: from 1024 px (iPad landscape) the canvas and the inspector sit side
// by side, so an edit shows while the fields stay open, and Save is in the
// top bar. Portrait keeps one panel at a time with the selection bar.
test('the canvas and the inspector sit side by side from 1024 px on an iPad', async ({ page }, info) => {
  const id = `ipad-panes-${info.project.name}`;
  const pageFile = `${DEFAULT_MAIN}/pages/${id}`;
  await e2eStore.set(pageFile, { id, title: 'iPad panes', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'blocks', blocks: [
    { id: 'pane-heading', name: 'Pane heading', type: 'core/heading', data: { text: 'Side by side', level: 'h2' } },
  ] });
  try {
    await page.setViewportSize({ width: 1024, height: 768 });
    await gotoReady(page, `/app/sites/default/pages/${id}`);
    await expect(page.getByRole('navigation', { name: 'Editor panels' })).toBeHidden();
    const preview = page.frameLocator('iframe[title="Preview"]');
    const heading = preview.locator('[data-edit="pane-heading:text"]');
    await heading.tap();
    const field = page.getByLabel('Heading text', { exact: true });
    await expect(field).toHaveValue('Side by side');
    const canvas = (await page.locator('.block-editor__preview').boundingBox())!;
    const fields = (await page.locator('.block-editor__fields').boundingBox())!;
    expect(canvas.width).toBeGreaterThan(400);
    expect(canvas.x + canvas.width).toBeLessThanOrEqual(fields.x + 1);
    await expect(page.getByRole('group', { name: 'Selected block' })).toBeHidden();
    await field.fill('Edited beside the canvas');
    await field.press('Tab');
    await expect(heading).toHaveText('Edited beside the canvas');
    const save = page.getByRole('button', { name: 'Save changes', exact: true });
    await expect(save).toBeInViewport();
    await save.tap();
    await expect(page.getByRole('button', { name: 'Saved', exact: true })).toBeDisabled();
    await expect.poll(async () => (await e2eStore.read(pageFile)).blocks[0].data.text).toBe('Edited beside the canvas');
    await page.screenshot({ path: info.outputPath('ipad-1024-panes.png') });

    // Just below, one panel at a time with the selection bar, as in portrait.
    await page.setViewportSize({ width: 1000, height: 768 });
    await expect(page.getByRole('navigation', { name: 'Editor panels' })).toBeVisible();
  } finally {
    await page.request.delete(`/api/sites/default/working-copy/page/${id}`, { headers: { Origin: PORTAL_ORIGIN } });
    await e2eStore.deleteTree(pageFile);
  }
});

// P036: on a phone the Publish sheet takes the full height of the screen, in
// portrait and in landscape, and scrolls inside.
for (const [width, height] of [[390, 664], [734, 343]] as const) {
  test(`the Publish sheet uses the full height of a phone at ${width}x${height}`, async ({ page }, info) => {
    const id = `publish-sheet-${width}-${info.project.name}`;
    const pageFile = `${DEFAULT_MAIN}/pages/${id}`;
    await e2eStore.set(pageFile, { id, title: 'Publish sheet', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'blocks', blocks: [
      { id: 'sheet-heading', type: 'core/heading', data: { text: 'Sheet heading', level: 'h2' } },
    ] });
    try {
      await page.setViewportSize({ width, height });
      await gotoReady(page, `/app/sites/default/pages/${id}`);
      await page.getByRole('button', { name: 'Publish', exact: true }).click();
      const sheet = page.locator('.pmenu__panel');
      await expect(sheet).toBeVisible();
      const box = (await sheet.boundingBox())!;
      expect(Math.round(box.y)).toBe(0);
      expect(Math.round(box.y + box.height)).toBe(height);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
      // Everything in it can be reached by scrolling inside the sheet, never the page.
      const status = sheet.getByRole('combobox', { name: 'Publishing status' });
      await status.scrollIntoViewIfNeeded();
      await expect(status).toBeInViewport();
      await expect(sheet.getByText('Live site', { exact: true })).toBeAttached();
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      await page.screenshot({ path: info.outputPath(`publish-sheet-${width}x${height}.png`) });
      await page.getByRole('button', { name: 'Close publishing menu', exact: true }).click();
      await expect(sheet).toBeHidden();
    } finally {
      await e2eStore.deleteTree(pageFile);
    }
  });
}

// P010: on a phone, the browser scrolling a control into view (as it does
// after the file chooser) must not scroll the document under the editor.
test('the block editor stays one viewport tall on a phone when a control is scrolled into view', async ({ page }, info) => {
  const id = `phone-viewport-${info.project.name}`;
  const pageFile = `${DEFAULT_MAIN}/pages/${id}`;
  await e2eStore.set(pageFile, { id, title: 'Phone viewport', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'blocks', blocks: [
    { id: 'phone-image', name: 'Hero picture', type: 'core/image', data: { src: '', alt: '' } },
  ] });
  try {
    await page.setViewportSize({ width: 390, height: 664 });
    await gotoReady(page, `/app/sites/default/pages/${id}`);
    const panels = page.getByRole('navigation', { name: 'Editor panels' });
    await panels.getByRole('button', { name: 'Content', exact: true }).click();
    await page.getByRole('button', { name: 'Structure', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Hero picture', exact: true }).click();
    const controls = page.locator('.block-editor__fields input, .block-editor__fields button');
    await expect(controls.last()).toBeAttached();
    await controls.last().evaluate(element => element.scrollIntoView({ block: 'end' }));
    await page.evaluate(() => window.scrollTo(0, 800));
    const state = await layout(page);
    expect(state).toMatchObject({ scrollY: 0, mainScroll: 0, editorScroll: 0, topbar: 0 });
    expect(state.scrollHeight).toBeLessThanOrEqual(state.innerHeight);
    await expect(page.locator('.block-editor__exit')).toBeInViewport();
  } finally {
    await e2eStore.deleteTree(pageFile);
  }
});

// Inspector controls are 44 px touch targets on iOS-like devices. WebKit
// draws a native select at a fixed height whatever its min-height, so this
// runs in WebKit, also on an iPad in landscape where the inspector sits
// beside the canvas. The rich text toolbar is one row of named icon buttons.
for (const name of ['iPad Pro 11 landscape', 'iPhone 13'] as const) {
  test.describe(`inspector on an ${name}`, () => {
    const { defaultBrowserType: _browser, ...device } = devices[name];
    test.use(device);
    test.skip(({ browserName }) => browserName !== 'webkit', 'iOS device emulation runs in WebKit');

    test(`inspector selects, checkboxes and buttons are touch-sized (${name})`, async ({ page }, info) => {
      const id = `touch-inspector-${name.replace(/\W+/g, '-').toLowerCase()}`;
      const pageFile = `${DEFAULT_MAIN}/pages/${id}`;
      await e2eStore.set(pageFile, { id, title: 'Touch inspector', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'blocks', blocks: [
        { id: 'touch-hero', name: 'Touch hero', type: 'core/hero', data: { heading: 'Touch hero', subheading: '<p>Hero text</p>' } },
        { id: 'touch-button', name: 'Touch button', type: 'core/button', data: { label: 'Read more', href: '/about/' } },
      ] });
      const box = async (locator: ReturnType<typeof page.locator>) => { await expect(locator).toBeVisible({ timeout: 10_000 }); return (await locator.boundingBox())!; };
      const openBlock = async (blockName: string) => {
        const panels = page.getByRole('navigation', { name: 'Editor panels' });
        if (await panels.isVisible()) await panels.getByRole('button', { name: 'Content', exact: true }).tap();
        const structure = page.getByRole('button', { name: 'Structure', exact: true });
        if (await structure.isVisible() && await structure.getAttribute('aria-pressed') !== 'true') await structure.tap();
        await page.getByRole('button', { name: `Edit ${blockName}`, exact: true }).tap();
        if (await panels.isVisible()) await panels.getByRole('button', { name: 'Edit block', exact: true }).tap();
        await page.locator('.block-editor__fields details').evaluateAll(details => details.forEach(element => { (element as HTMLDetailsElement).open = true; }));
      };
      try {
        await gotoReady(page, `/app/sites/default/pages/${id}`);
        await openBlock('Touch hero');
        const fields = page.locator('.block-editor__fields');
        for (const label of ['Layout', 'Height']) {
          const select = fields.getByRole('combobox', { name: label, exact: true });
          expect((await box(select)).height, label).toBeGreaterThanOrEqual(44);
        }
        // Options name their values in words.
        await expect(fields.getByRole('combobox', { name: 'Height', exact: true }).locator('option')).toHaveText(['Content', 'Half the screen', 'Full screen']);

        const toolbar = fields.getByRole('toolbar', { name: 'Text formatting' }).first();
        const tops = new Set<number>();
        for (const action of ['Bold', 'Italic', 'Bulleted list', 'Numbered list', 'Link']) {
          const button = toolbar.getByRole('button', { name: action, exact: true });
          const size = await box(button);
          expect(size.height, action).toBeGreaterThanOrEqual(44);
          expect(size.width, action).toBeGreaterThanOrEqual(44);
          tops.add(Math.round(size.y));
        }
        expect(tops.size, 'the format buttons share one row').toBe(1);
        // Remove link sits in the link panel, with the address.
        await toolbar.getByRole('button', { name: 'Link', exact: true }).tap();
        await expect(fields.getByRole('button', { name: 'Remove link', exact: true })).toBeVisible();
        await expect(fields.getByRole('textbox', { name: 'Link URL', exact: true })).toHaveCSS('font-size', '16px');
        await fields.getByRole('button', { name: 'Cancel', exact: true }).tap();
        // 16 px text, so iOS does not zoom in when the field gets focus.
        await expect(fields.getByRole('textbox', { name: 'Subheading', exact: true })).toHaveCSS('font-size', '16px');
        await page.screenshot({ path: info.outputPath('touch-inspector-hero.png') });

        await openBlock('Touch button');
        expect((await box(fields.getByRole('combobox', { name: 'Size', exact: true }))).height).toBeGreaterThanOrEqual(44);
        const newTab = fields.getByRole('checkbox', { name: 'Open in new tab', exact: true });
        expect((await box(newTab)).height).toBeGreaterThanOrEqual(20);
        expect((await box(fields.locator('label', { has: page.getByRole('checkbox', { name: 'Open in new tab', exact: true }) }))).height).toBeGreaterThanOrEqual(44);
        await expect(fields.getByRole('textbox', { name: 'Link to', exact: true })).toHaveValue('/about/');
        await page.screenshot({ path: info.outputPath('touch-inspector-button.png') });
      } finally {
        await page.request.delete(`/api/sites/default/working-copy/page/${id}`, { headers: { Origin: PORTAL_ORIGIN } });
        await e2eStore.deleteTree(pageFile);
      }
    });
  });
}
