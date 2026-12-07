// @vitest-environment happy-dom
// The template and global block editor's preview keeps the page on screen
// while a save reloads it: the next revision loads in a hidden frame and is
// swapped in once loaded, so the preview never goes blank (F057, like F007 in
// the page editor). Rendered offline: the frames' src is never fetched.

import { afterEach, describe, expect, it } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import EditorPreviewFrame, { previewFrameLoaded, requestPreviewRevision, type PreviewFrames } from '../../components/EditorPreviewFrame';

describe('preview frames', () => {
  const loaded: PreviewFrames = { shown: 0, pending: null, shownLoaded: true };

  it('replaces a frame that has not loaded yet', () => {
    expect(requestPreviewRevision({ shown: 0, pending: null, shownLoaded: false }, 1)).toEqual({ shown: 1, pending: null, shownLoaded: false });
  });

  it('loads a new revision behind the frame on screen and swaps it in once loaded', () => {
    const pending = requestPreviewRevision(loaded, 1);
    expect(pending).toEqual({ shown: 0, pending: 1, shownLoaded: true });
    expect(previewFrameLoaded(pending, 0)).toBe(pending);
    expect(previewFrameLoaded(pending, 1)).toEqual({ shown: 1, pending: null, shownLoaded: true });
  });

  it('lets the newest revision replace one still loading', () => {
    const newer = requestPreviewRevision(requestPreviewRevision(loaded, 1), 2);
    expect(newer).toEqual({ shown: 0, pending: 2, shownLoaded: true });
    expect(previewFrameLoaded(newer, 1)).toBe(newer);
  });
});

describe('EditorPreviewFrame', () => {
  let root: Root | undefined;
  afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = '';
  });

  it('keeps the loaded frame on screen while the next one loads', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    const render = (revision: number) => act(async () => {
      root!.render(createElement(EditorPreviewFrame, { previewUrl: '/preview/home', title: 'Template preview', activeBp: 'desktop', revision }));
    });
    await render(0);
    const first = container.querySelector('iframe')!;
    await act(async () => { first.dispatchEvent(new Event('load')); });
    expect(container.querySelector('.block-editor__canvas-status')).toBeNull();

    await render(1);
    const frames = [...container.querySelectorAll('iframe')];
    expect(frames).toHaveLength(2);
    expect(frames[0]).toBe(first);
    expect(frames[1]!.dataset.pending).toBe('true');
    expect(frames[1]!.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('.block-editor__canvas-status')?.textContent).toBe('Updating preview…');

    await act(async () => { frames[1]!.dispatchEvent(new Event('load')); });
    const after = [...container.querySelectorAll('iframe')];
    expect(after).toEqual([frames[1]]);
    expect(after[0]!.dataset.pending).toBeUndefined();
    expect(after[0]!.title).toBe('Template preview');
    expect(container.querySelector('.block-editor__canvas-status')).toBeNull();
  });
});
