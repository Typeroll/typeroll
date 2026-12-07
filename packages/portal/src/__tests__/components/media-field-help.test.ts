// A media address field (a video file, a sound) prints its help once, under its label.

import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildCoreBlockRegistry } from '@typeroll/shared';
import FieldInput from '../../components/FieldInput';

const registry = buildCoreBlockRegistry();
const field = (type: string, name: string) => registry.get(type)!.schema!.find(item => item.name === name)!;
const render = (type: string, name: string) => renderToStaticMarkup(createElement(FieldInput, { siteId: 'site-1', field: field(type, name), value: '', onChange: () => {} }));

describe('a media address field', () => {
  it('shows the Video block\'s help text once', () => {
    const html = render('core/video', 'video_url');
    expect(html.split('A YouTube or Vimeo address, or a video file from the media library.')).toHaveLength(2);
    expect(html.match(/id="[^"]*-help"/g)).toHaveLength(1);
  });

  it('labels the Video block\'s sources by name and keeps their stored values', () => {
    const html = render('core/video', 'source');
    expect(html).toContain('<option value="youtube">YouTube</option>');
    expect(html).toContain('<option value="vimeo">Vimeo</option>');
    expect(html).toContain('<option value="url">Video file</option>');
  });

  it('offers Upload for an Audio block\'s file', () => {
    const html = render('core/audio', 'src');
    expect(html).toContain('Choose audio');
    expect(html).toContain('aria-label="Upload audio"');
  });
});
