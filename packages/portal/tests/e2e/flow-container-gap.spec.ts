// Render version 43: the space between blocks in a container with the layout Flow, measured in a browser.
import { expect, test, type Page } from '@playwright/test';
import { buildCoreBlockRegistry, collectBlockAssets, contentWellCss, defaultSiteSettings, FLOW_CONTAINER_GAP_RENDER_VERSION, renderBlocks, siteThemeCss, type Block } from '@typeroll/shared';

const registry = buildCoreBlockRegistry(), V43 = FLOW_CONTAINER_GAP_RENDER_VERSION;
const text = (id: string, more: Partial<Block> = {}): Block => ({ id, type: 'core/prose', data: { html: '<p>Text</p>' }, ...more });
const button = (id: string, more: Partial<Block> = {}): Block => ({ id, type: 'core/button', data: { label: id, href: '/x/' }, ...more });
const band = (id: string): Block => ({ id, type: 'core/section', data: { background: '#eeeeee' }, children: [text(`${id}-text`)] });

/** The empty pixels between the direct children of one container. */
async function gaps(page: Page, data: Record<string, unknown>, children: Block[], renderVersion = V43): Promise<number[]> {
  const blocks: Block[] = [{ id: 'box', type: 'core/container', data: { layout: 'flow', ...data }, children }];
  const css = [siteThemeCss(defaultSiteSettings, { renderVersion } as never), contentWellCss(renderVersion), collectBlockAssets(blocks, registry, { renderVersion }).css].join('\n');
  await page.setContent(`<!doctype html><style>*{box-sizing:border-box}body{margin:0}${css}</style><main class="page-content page-content--blocks">${renderBlocks(blocks, { registry, renderVersion })}</main>`);
  return page.locator('main > [data-block]').evaluate(box => {
    const rows = [...box.children].filter(item => !['STYLE', 'SCRIPT'].includes(item.tagName)).map(item => item.getBoundingClientRect());
    return rows.slice(1).map((row, index) => Math.round(row.top - rows[index]!.bottom));
  });
}

test('blocks in a flow container never touch, whether text or buttons', async ({ page }) => {
  const children = [text('t'), button('one'), button('two'), text('u')];
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await gaps(page, {}, children), String(width)).toEqual([12, 12, 12]);
    expect(await gaps(page, {}, children, V43 - 1), String(width)).toEqual([0, 0, 0]);
  }
});

test('the gap that is chosen applies, also none and pixels', async ({ page }) => {
  const children = [text('t'), button('one'), button('two')];
  for (const [data, gap] of [[{ gap: 'none' }, 0], [{ gap: 'sm' }, 8], [{ gap: 'lg' }, 32], [{ gap_px: 20 }, 20], [{ gap: 'lg', gap_px: 5 }, 5]] as const) {
    expect(await gaps(page, data, children), JSON.stringify(data)).toEqual([gap, gap]);
  }
});

test('a gap for one screen size applies there', async ({ page }) => {
  const children = [text('t'), button('one')], gap = { mobile: 'sm', desktop: 'xl' };
  await page.setViewportSize({ width: 1280, height: 800 });
  expect(await gaps(page, { gap }, children)).toEqual([48]);
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await gaps(page, { gap }, children)).toEqual([8]);
});

test('a container inside keeps its own gap, and the one around it applies outside', async ({ page }) => {
  const inside = () => page.locator('main > [data-block] > [data-block="semantic-container"]').evaluate(box => Math.round(box.children[1]!.getBoundingClientRect().top - box.children[0]!.getBoundingClientRect().bottom));
  const box = (data: Record<string, unknown>): Block => ({ id: 'inner', type: 'core/container', data: { layout: 'flow', width: 'normal', ...data }, children: [text('a'), button('b')] });
  for (const [outer, inner, expected] of [[{ gap: 'xl' }, {}, [48, 12]], [{}, { gap: 'none' }, [12, 0]], [{ gap_px: 30 }, { gap: 'lg' }, [30, 32]], [{ gap: 'none' }, { gap_px: 7 }, [0, 7]]] as const) {
    expect([...await gaps(page, outer, [text('t'), box(inner)]), await inside()], JSON.stringify([outer, inner])).toEqual(expected);
  }
});

test('bands still touch, authored spacing wins and an article keeps its own rhythm', async ({ page }) => {
  expect(await gaps(page, {}, [band('a'), band('b')])).toEqual([0]);
  expect(await gaps(page, { gap: 'md' }, [band('a'), band('b')])).toEqual([16]);
  expect(await gaps(page, {}, [text('t'), button('one', { style_overrides: { spacing_before: '40px' } })])).toEqual([40]);
  const article = [text('t'), button('one'), button('two')];
  expect(await gaps(page, { rhythm: 'article' }, article)).toEqual(await gaps(page, { rhythm: 'article' }, article, V43 - 1));
  // A flex container is unchanged.
  expect(await gaps(page, { layout: 'flex' }, article)).toEqual(await gaps(page, { layout: 'flex' }, article, V43 - 1));
});
