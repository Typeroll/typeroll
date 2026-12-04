// @vitest-environment happy-dom
// AI connections: ChatGPT cannot be prefilled, so its link copies the MCP
// address and opens ChatGPT Plugins in a new tab, with the steps beside it.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { mcpClientLinks } from '@typeroll/shared';
import McpConnectLinks from '../../components/McpConnectLinks';

const endpoint = 'https://app.typeroll.com/api/mcp';
let root: Root | undefined;

afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = ''; vi.restoreAllMocks(); });

describe('McpConnectLinks', () => {
  it('copies the address and opens ChatGPT Plugins from Add to ChatGPT', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    await act(async () => root!.render(createElement(McpConnectLinks, { endpoint, links: mcpClientLinks(endpoint) })));

    const link = [...container.querySelectorAll('a')].find(a => a.textContent?.startsWith('Add to ChatGPT'))!;
    expect(link.getAttribute('href')).toBe('https://chatgpt.com/plugins');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    const steps = container.querySelector(`#${link.getAttribute('aria-describedby')}`)!;
    expect(steps.textContent).toContain('Add custom MCP server');
    expect(steps.textContent).toContain('OAuth');

    link.addEventListener('click', event => event.preventDefault());
    await act(async () => { link.click(); });
    expect(writeText).toHaveBeenCalledWith(endpoint);
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Address copied.');
  });
});
