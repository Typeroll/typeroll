// A demo site is an ordinary site with one optional marker. Absence must read
// as an ordinary site, so no existing site needs a migration, and a promoted
// demo (whose marker is cleared to null) must read the same way.

import { describe, expect, it } from 'vitest';
import { isDemoSite, parseSiteKind, siteKind, SITE_KINDS } from '../site-kind.js';

describe('siteKind', () => {
  it('treats a site without a kind as an ordinary site', () => {
    expect(siteKind(undefined)).toBe('site');
    expect(siteKind(null)).toBe('site');
    expect(siteKind({})).toBe('site');
    expect(isDemoSite({})).toBe(false);
  });

  it('treats a promoted demo, whose kind is cleared to null, as an ordinary site', () => {
    expect(siteKind({ kind: null })).toBe('site');
    expect(isDemoSite({ kind: null })).toBe(false);
  });

  it('reads a demo site', () => {
    expect(siteKind({ kind: 'demo' })).toBe('demo');
    expect(isDemoSite({ kind: 'demo' })).toBe(true);
  });

  it('does not read an unknown stored value as a demo', () => {
    expect(siteKind({ kind: 'Demo' } as never)).toBe('site');
  });
});

describe('parseSiteKind', () => {
  it('accepts exactly the documented kinds', () => {
    expect(SITE_KINDS).toEqual(['site', 'demo']);
    expect(parseSiteKind('demo')).toBe('demo');
    expect(parseSiteKind('site')).toBe('site');
    for (const value of ['', 'DEMO', 'demos', 'all', null, undefined, 1, true]) expect(parseSiteKind(value)).toBeNull();
  });
});
