// The empty conversation's suggestions (lib/chat/suggestions.ts) name only pages the Site has.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PAGE_SUGGESTIONS, siteSuggestions } from '../../lib/chat/suggestions';

const page = (title: string, slug: string) => ({ title, slug });

describe('siteSuggestions', () => {
  it('names no page on a Site without pages', () => {
    const suggestions = siteSuggestions([]);
    expect(suggestions).toEqual(['Suggest a tagline for the site', 'Check the site for typos', 'Add a new page called Services', 'Make the headlines more punchy']);
    expect(suggestions.join(' ')).not.toMatch(/About|home/i);
  });

  it('never names an About page the Site does not have', () => {
    const suggestions = siteSuggestions([page('Start', 'home'), page('Contact us', 'contact')]);
    expect(suggestions.join(' ')).not.toContain('About');
    expect(suggestions).toContain('Fix the typos on the page “Contact us”');
    expect(suggestions).toContain('Update the homepage tagline');
    expect(suggestions).toContain('Make the headline on the home page more punchy');
  });

  it('names the home page only when there is one', () => {
    const suggestions = siteSuggestions([page('About', 'about')]);
    expect(suggestions).toContain('Fix the typos on the page “About”');
    expect(suggestions.join(' ')).not.toMatch(/home ?page/i);
  });

  it('does not offer a Services page the Site already has, and skips titles too long to quote', () => {
    expect(siteSuggestions([page('Services', 'what-we-do')])).toContain('Add a new page');
    expect(siteSuggestions([page('Our work', 'services')])).toContain('Add a new page');
    const long = siteSuggestions([page('x'.repeat(41), 'long'), page('  ', 'blank'), page('Team', 'team')]);
    expect(long).toContain('Fix the typos on the page “Team”');
    expect(siteSuggestions([page('x'.repeat(41), 'long')])).toContain('Check the site for typos');
  });

  it('gives four distinct suggestions', () => {
    for (const pages of [[], [page('Home', '')], [page('Home', 'index'), page('Services', 'services')]])
      expect(new Set(siteSuggestions(pages)).size).toBe(4);
  });
});

describe('the chat', () => {
  it('builds its suggestions from the Site\'s pages and holds no fixed page name', () => {
    const source = readFileSync(new URL('../../components/ChatInterface.tsx', import.meta.url), 'utf8');
    expect(source).toContain('siteSuggestions(pages, t)');
    expect(source).not.toContain('About page');
    expect(PAGE_SUGGESTIONS.join(' ')).not.toMatch(/About|home/i);
  });
});
