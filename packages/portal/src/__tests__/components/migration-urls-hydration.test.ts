import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import MigrationUrls from '../../components/MigrationUrls';

const initial = {
  urls: [{ id: 'about', full_url: 'https://old.example/about/', found_at: '2026-01-01T00:00:00.000Z', path: '/about/', sources: ['sitemap'], status: 'unhandled' as const }],
  summary: { total: 1, migrated: 0, redirected: 0, excluded: 0, unhandled: 1, matched_draft: 0 },
};

describe('the migration URL list on the server', () => {
  // A browser reads a <style> element as raw text. Escaped CSS (`&gt;`, `&quot;`) is therefore both
  // broken CSS and a text the client render disagrees with, which fails hydration (React 425/423).
  it('writes its stylesheet unescaped, so the browser and the client render agree', () => {
    const html = renderToString(createElement(MigrationUrls, { siteId: 'site', initial }));
    const css = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? '';
    expect(css).toContain('.redirect-row > td');
    expect(css).toContain('[aria-invalid="true"]');
    expect(css).not.toMatch(/&(gt|lt|quot|amp|#x27);/);
  });
});
