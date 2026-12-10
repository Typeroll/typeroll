import { describe, expect, it } from 'vitest';
import { markPlannedLinks, plannedLinkText, plannedLinksScript, withPlannedLinks, PLANNED_LINK_ATTRIBUTE } from '../planned-links';
import { UI_LANGUAGES } from '../ui-text';

const planned = (href: string) => href.startsWith('/nyheter') || href.startsWith('/matcher');

describe('markPlannedLinks', () => {
  it('marks only links the predicate accepts, keeping every other byte', () => {
    const html = '<nav><a href="/">Hem</a> <a class="btn" href="/nyheter/">Nyheter</a> <A HREF="/matcher/">Matcher</A> <a href="#top">Upp</a></nav>';
    const result = markPlannedLinks(html, planned);
    expect(result.count).toBe(2);
    expect(result.html).toBe('<nav><a href="/">Hem</a> <a data-tr-planned aria-haspopup="dialog" class="btn" href="/nyheter/">Nyheter</a> <A data-tr-planned aria-haspopup="dialog" HREF="/matcher/">Matcher</A> <a href="#top">Upp</a></nav>');
  });

  it('returns the same string when nothing is planned', () => {
    const html = '<p><a href="/om-oss/">Om oss</a></p>';
    const result = markPlannedLinks(html, planned);
    expect(result).toEqual({ html, count: 0 });
  });

  it('never touches scripts, styles, comments or links already marked', () => {
    const html = '<script>var x = \'<a href="/nyheter/">\';</script><style>a[href="/nyheter/"]{}</style><!-- <a href="/nyheter/"> --><a data-tr-planned href="/nyheter/">Nyheter</a><template><a href="/matcher/">Matcher</a></template>';
    const result = markPlannedLinks(html, planned);
    expect(result.count).toBe(1);
    expect(result.html).toContain('<script>var x = \'<a href="/nyheter/">\';</script>');
    expect(result.html).toContain('<!-- <a href="/nyheter/"> -->');
    expect(result.html).toContain('<template><a data-tr-planned aria-haspopup="dialog" href="/matcher/">');
  });

  it('passes the decoded href to the predicate', () => {
    const seen: string[] = [];
    markPlannedLinks('<a href="/s?a=1&amp;b=2">S</a>', href => { seen.push(href); return false; });
    expect(seen).toEqual(['/s?a=1&b=2']);
  });
});

describe('planned link runtime', () => {
  it('speaks the page language with an English fallback', () => {
    expect(plannedLinkText('sv-SE')).toEqual({ title: 'Den här sidan är inte byggd än', body: 'Den ingår i planen för webbplatsen och kommer senare.', close: 'Stäng' });
    expect(plannedLinkText('en').title).toBe("This page hasn't been built yet");
    expect(plannedLinkText('xx').title).toBe("This page hasn't been built yet");
    for (const language of UI_LANGUAGES) {
      const text = plannedLinkText(language);
      expect(text.title && text.body && text.close, language).toBeTruthy();
    }
  });

  it('ships one inline script with the wording and no raw markup', () => {
    const script = plannedLinksScript('sv');
    expect(script.startsWith('<script data-tr-planned-links>')).toBe(true);
    expect(script).toContain('Den här sidan är inte byggd än');
    expect(script).toContain(`a[${PLANNED_LINK_ATTRIBUTE}]`);
    expect(script.slice('<script data-tr-planned-links>'.length, -'</script>'.length)).not.toContain('<');
  });

  it('adds the runtime once, in the document language, only when a page has planned links', () => {
    const page = '<!doctype html><html lang="sv"><body><a href="/nyheter/">Nyheter</a></body></html>';
    const result = withPlannedLinks(page, planned);
    expect(result.count).toBe(1);
    expect(result.html).toMatch(/Stäng.*<\/script><\/body><\/html>$/s);
    expect(withPlannedLinks(result.html, planned).html).toBe(result.html);
    const ordinary = '<!doctype html><html lang="sv"><body><a href="/om-oss/">Om oss</a></body></html>';
    expect(withPlannedLinks(ordinary, planned).html).toBe(ordinary);
  });
});
