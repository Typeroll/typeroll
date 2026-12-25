import { describe, expect, it } from 'vitest';
import {
  SPAM_FLAG_SCORE, SPAM_SIGNAL_POINTS, cleanHiddenAnswer, contentSpamSignals, honeypotFieldName, honeypotFilled, markupSignal, markupSignals, rawAnswerError, scoreSubmission,
} from '../form-spam.js';
import type { FormField } from '../types.js';

const fields: FormField[] = [
  { name: 'name', type: 'text', label: 'Name' },
  { name: 'email', type: 'email', label: 'Email' },
  { name: 'phone', type: 'tel', label: 'Phone' },
  { name: 'message', type: 'textarea', label: 'Message' },
] as FormField[];

describe('raw values', () => {
  it('refuses line breaks and control characters in one-line fields, which no browser input sends', () => {
    expect(rawAnswerError({ type: 'email' }, 'a@b.se\r\nBcc: c@d.se')).toBe('invalid_email');
    expect(rawAnswerError({ type: 'text' }, 'Ada\n')).toBe('pattern');
    expect(rawAnswerError({ type: 'tel' }, '070\t123')).toBe('pattern');
    expect(rawAnswerError({ type: 'text' }, ['ok', 'bad\u0000'])).toBe('pattern');
    expect(rawAnswerError({ type: 'text' }, 'Åsa Öberg – “quoted”')).toBeNull();
    expect(rawAnswerError({ type: 'email' }, '  a@b.se ')).toBeNull();
  });

  it('allows tabs and line breaks in a multi-line answer only, and leaves hidden fields to cleaning', () => {
    expect(rawAnswerError({ type: 'textarea' }, 'Hej\r\n\tVänliga hälsningar')).toBeNull();
    expect(rawAnswerError({ type: 'textarea' }, 'Hej\u0007')).toBe('pattern');
    expect(rawAnswerError({ type: 'hidden' }, 'x\ny')).toBeNull();
    expect(cleanHiddenAnswer('news\r\nletter\u0000')).toBe('newsletter');
    expect(cleanHiddenAnswer(['a\n', 1])).toEqual(['a', 1]);
    expect(cleanHiddenAnswer(5)).toBe(5);
  });
});

describe('honeypot', () => {
  it('picks a plausible name that is not one of the form’s fields', () => {
    expect(honeypotFieldName(['name', 'email'])).toBe('website');
    expect(honeypotFieldName(['website'])).toBe('homepage');
    expect(honeypotFieldName(['website', 'homepage', 'url2'])).toBe('_hp');
  });

  it('counts a filled honeypot, but not a real field with the same name', () => {
    expect(honeypotFilled({ website: 'http://spam.test' }, ['name'])).toBe(true);
    expect(honeypotFilled({ website: 'https://my.site' }, ['name', 'website'])).toBe(false);
    expect(honeypotFilled({ _hp: 'x' }, ['name'])).toBe(true);
    expect(honeypotFilled({ website: '  ' }, ['name'])).toBe(false);
  });
});

describe('scoring', () => {
  const score = (data: Record<string, unknown>, extra: Partial<Parameters<typeof scoreSubmission>[0]> = {}) =>
    scoreSubmission({ fields, data, siteLanguage: 'sv', ...extra });

  it('delivers ordinary enquiries, also with one link or a price question with details', () => {
    for (const message of [
      'Hej! Vi vill ha en offert på flytt av 3 rum och kök den 12 maj. Se https://example.se/planritning',
      'Vad är priset för en städning av 80 kvm?',
      'Hej, jag undrar över era priser för ett företagsevent med 40 personer.',
      'Can you send me your prices?',
    ]) {
      const verdict = score({ name: 'Ada Lovelace', email: 'ada@example.se', message });
      expect(verdict.flagged, message).toBe(false);
    }
  });

  it('flags the recurring templates and link spam with the reasons', () => {
    const price = score({ name: 'RobertGow', email: 'x@y.ru', message: 'Hallo, ich wollte Ihren Preis wissen.' }, { protocol: ['unscripted_post'] });
    expect(price).toMatchObject({ flagged: true, reasons: expect.arrayContaining(['unscripted_post', 'price_template']) });
    // Links alone stay in the inbox; links posted without the page's runtime do not.
    const linkMessage = { name: 'Bob', email: 'b@c.de', message: 'Visit http://a.test and http://b.test and www.c-test.com today' };
    expect(score(linkMessage)).toMatchObject({ flagged: false, reasons: ['links'] });
    expect(score(linkMessage, { protocol: ['unscripted_post'] }).flagged).toBe(true);
    const markup = score({ name: 'Bob', email: 'b@c.de', message: '<a href="http://a.test">cheap</a>' });
    expect(markup.reasons).toContain('link_markup');
    expect(markup.flagged).toBe(true);
    const crypto = score({ name: 'Bob', email: 'b@c.de', message: 'Claim your prize: bitcoin airdrop now' });
    expect(crypto.flagged).toBe(true);
    const nameLink = score({ name: 'http://spam.test', email: 'b@c.de', message: 'hi' });
    expect(nameLink.reasons).toContain('link_in_field');
  });

  it('notices text in another script than the site’s, but not on a site in that script', () => {
    const message = 'Здравствуйте, хотел узнать вашу цену на продвижение сайта';
    expect(contentSpamSignals(fields, { name: 'Иван', message }, 'sv')).toContain('script_mismatch');
    expect(contentSpamSignals(fields, { name: 'Иван', message }, 'ru')).not.toContain('script_mismatch');
  });

  it('flags on protocol signals alone, also with the content filter off', () => {
    for (const reason of ['honeypot', 'no_ticket', 'turnstile_missing'] as const) {
      const verdict = score({ name: 'Ada', email: 'ada@example.se', message: 'Hej' }, { protocol: [reason], contentFilter: false });
      expect(verdict.score).toBeGreaterThanOrEqual(SPAM_FLAG_SCORE);
      expect(verdict.reasons).toEqual([reason]);
    }
    const off = score({ name: 'Bob', email: 'b@c.de', message: 'bitcoin casino http://a.test http://b.test http://c.test' }, { contentFilter: false });
    expect(off).toEqual({ score: 0, reasons: [], flagged: false });
    // A post without the runtime is a weak signal only.
    expect(score({ name: 'Ada', email: 'ada@example.se', message: 'Hej, ring mig gärna.' }, { protocol: ['unscripted_post'] }).flagged).toBe(false);
  });
});

describe('markup in submitted values', () => {
  const score = (data: Record<string, unknown>, extra: Partial<Parameters<typeof scoreSubmission>[0]> = {}) =>
    scoreSubmission({ fields, data, siteLanguage: 'en', ...extra });

  // Script vectors: flagged on their own, whatever the content filter says.
  const SCRIPT = [
    '<script>alert(1)</script>',
    '<SCRIPT SRC=//x.test/a.js></SCRIPT>',
    '<ScRiPt >alert(1)</sCrIpT>',
    '"><script src=https://x.test/c></script>',
    '</script><script>alert(1)',
    '<scr\u0000ipt>alert(1)</scr\u0000ipt>',
    '<script\n>alert(1)</script\n>',
    '&lt;script&gt;alert(1)&lt;/script&gt;',
    '&LT;script&GT;alert(1)',
    '&#60;script&#62;alert(1)',
    '&#x3c;script&#x3e;alert(1)',
    '&#x0003C;script>alert(1)',
    '&amp;lt;script&amp;gt;alert(1)',
    '%3Cscript%3Ealert(1)%3C/script%3E',
    '%3cscript%3ealert(1)',
    '%253Cscript%253Ealert(1)',
    '\\u003cscript\\u003ealert(1)',
    '\\x3cscript\\x3ealert(1)',
    '<svg onload=alert(1)>',
    '<svg/onload=alert(1)>',
    '<img src=x onerror=alert(1)>',
    '<img src=x onerror=alert(1)',
    '<IMG SRC="x" ONERROR="alert(1)">',
    '<body onload=alert(1)>',
    '<details open ontoggle=alert(1)>',
    '<xss onmouseover="alert(1)">hover</xss>',
    '<a href="javascript:alert(1)">x</a>',
    '" onmouseover="alert(1)',
    "' onfocus='alert(1)' autofocus='",
    'javascript:alert(1)',
    'JaVaScRiPt:alert(document.cookie)',
    'java\tscript:alert(1)',
    'java&#x09;script:alert(1)',
    'javascript&colon;alert(1)',
    'javascript%3Aalert(1)',
    'vbscript:msgbox(1)',
    'data:text/html,<h1>x</h1>',
    'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
    '<iframe src="https://x.test"></iframe>',
    '<object data="x.swf">',
    '<embed src=x>',
    '<meta http-equiv="refresh" content="0;url=https://x.test">',
    '<base href="https://x.test/">',
    // An address counts where a browser follows it; whitespace may follow the colon there.
    '<a href="javascript: alert(1)">x</a>',
    '<a href="javascript:\nalert(1)">x</a>',
    'href=javascript:alert(1)',
    "x' src='vbscript:msgbox(1)",
    'background:url(javascript:alert(1))',
    'style="background:url( \'javascript:alert(1)\' )"',
    'javascript:void(0)',
    'javascript://%0aalert(1)',
    ' javascript:window.location=1',
    '<object data=x>',
    '<frame src=x>',
    // A quoted attribute value may hold > without ending the tag.
    '<video a=">" src=x onloadstart=alert(1)>',
    '<audio a=">" oncanplay=alert(1)>',
    "<video a='>' src=x onloadstart=alert(1)>",
    '<a title="x"onmouseover=alert(1)>',
    '<img alt=don\'t src=x onerror=alert(1)>',
    '<a title="<img src=x onerror=alert(1)>">',
    // A form feed is whitespace inside a tag.
    '<img src=x\fonerror=alert(1)>',
    '<svg\fonload=alert(1)>',
    // Any handler name after a quote that closes an attribute.
    '" oncontextmenu=alert(1) x="',
    '" onauxclick="alert(1)',
    "' oncopy=alert`1` '",
    '" onpaste=x y="',
    '" ondrag=alert(1) "',
    '" oninvalid=alert(1) "',
    '" onselect=alert(1) "',
    '" onplay=alert(1) "',
    '" onsearch=alert(1) "',
    '" onfocus=location=name autofocus="',
  ];

  // What template-injection scanners send; the content filter's, like plain HTML.
  const PROBES = [
    '{{7*7}}',
    '${{7*7}}',
    '{{ 7 * 7 }}',
    "{{7*'7'}}",
    '<%= 7*7 %>',
    "{{constructor.constructor('alert(1)')()}}",
  ];

  // Script-shaped words in ordinary writing: never script markup, and not spam on their own.
  const NOT_SCRIPT = [
    'Skills: HTML:5, JavaScript:4, CSS:3',
    'JavaScript:4, HTML:5',
    'Stack: TypeScript/JavaScript:React',
    'My link shows javascript:void(0) when I hover',
    'https://www.google.com/search?q=javascript%3Avoid(0)+error',
    'https://example.com/?next=javascript:alert(1)&x=1',
    'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=',
    'The file is data:image/svg+xml;base64,PHN2Zz4= in the CSS',
    'Re: <object> of the contract',
    'the <frame> size',
    '<base> price',
    '<meta>',
    '<embed>',
    '<iframe>',
    'x = ${7*7}',
    '${7*7}',
    'Pris: #{2*500} kr',
    'He said "onload=1 is wrong"',
    "don't know why 'onload=' fails",
    'Setting "online=true" did not help',
    'The <p> tag is broken on my site',
    'Can you fix the <div> on our homepage?',
    'Please call <time>',
    'Dear <title> <name>',
    'see <link>',
    'Contact <HR> please',
    'Var <var> finns ni?',
    'en <del> av',
    'Line one<br>line two<br/>line three',
  ];

  // Plain HTML: tag-shaped, flagged by the content filter.
  const HTML = [
    '<b>bold</b>',
    '<p>Hello</p>',
    'Hello<br>world</p>',
    '<b>buy</b>',
    '<a href=https://x.test>',
    '<img src=x>',
    '<div class="x">text</div>',
    '<a href="https://x.test">cheap</a>',
    '<a href=https://x.test',
    '<h1>Title</h1>',
    '<img src="https://x.test/p.png">',
    '<!-- a comment -->',
    '<!DOCTYPE html>',
    '<!doctype html><html>',
    '<![CDATA[ x ]]>',
    '<?xml version="1.0"?>',
    '<?php echo 1; ?>',
    'text </div> text',
    '<STRONG>Buy</STRONG>',
    '<style>body{display:none}</style>',
    '<form action="https://x.test">',
  ];

  // Ordinary writing that only looks like markup from a distance.
  const PROSE = [
    'a < b and c > d',
    'a<b and c>d',
    'if a<b and c=d then x>y',
    'a<b>c',
    'x<3',
    '<3',
    '</3',
    'I love you <3 <3 <3',
    'I love <-- arrows -->',
    '<-- see above',
    'left <- and right ->',
    '=> and <=',
    '5 > 3',
    '3 < 5',
    '1 < 2 > 0',
    'Anna <anna@example.com>',
    'Write to <a@example.com> or <b@example.se>',
    'Anna Andersson <anna.andersson@example.com>, Bo <bo@example.se>',
    '<<quoted>>',
    '<<title>>',
    'He said << this >> and left',
    '« quoted »',
    'x < y, y > z, so x << z',
    'Temperature <5°C and >30°C',
    'Budget: <10 000 kr',
    'Under <b there is nothing',
    'List<String> and Map<K, V>',
    'Promise<data> resolves',
    'Vec<u8>',
    'Fill in <your name> here',
    'Dear <first name>,',
    '<sarcasm>great</sarcasm>',
    'JavaScript: The Good Parts',
    'I work with javascript: mostly React',
    'We use Java, script: bash',
    'The data: text is missing',
    'meta data: text/plain attachments',
    'Price is 50% off, 3Cs of marketing',
    'Discount 100%3 times',
    '{{name}}',
    'Use {{email}} in the template',
    '${amount} per month',
    'The total is {{ 7 }} items',
    'Tom & Jerry &amp; friends',
    'R&D > marketing',
    'Is 2 &lt; 3 in HTML?',
    'online = good, offline = bad',
    'My "online" shop',
    'onward = forward',
    'Call me on monday = best',
    'Hej! Vi vill ha en offert på flytt av 3 rum och kök den 12 maj.',
    'Kan ni ringa mig på 070-123 45 67 efter kl. 17?',
  ];

  it('flags script vectors on their own, also with the content filter off', () => {
    for (const message of SCRIPT) {
      for (const contentFilter of [true, false]) {
        const verdict = score({ name: 'Ada', email: 'ada@example.se', message }, { contentFilter });
        expect(verdict.reasons, `${JSON.stringify(message)} filter ${contentFilter}`).toContain('script_markup');
        expect(verdict.flagged, JSON.stringify(message)).toBe(true);
      }
    }
    expect(SPAM_SIGNAL_POINTS.script_markup).toBeGreaterThanOrEqual(SPAM_FLAG_SCORE);
  });

  it('flags plain HTML on its own with the content filter, and leaves it to a site that turned the filter off', () => {
    for (const message of HTML) {
      const verdict = score({ name: 'Ada', email: 'ada@example.se', message });
      expect(verdict.reasons, JSON.stringify(message)).toContain('html_markup');
      expect(verdict.reasons, JSON.stringify(message)).not.toContain('script_markup');
      expect(verdict.flagged, JSON.stringify(message)).toBe(true);
      expect(score({ name: 'Ada', email: 'ada@example.se', message }, { contentFilter: false }), JSON.stringify(message))
        .toEqual({ score: 0, reasons: [], flagged: false });
    }
    expect(SPAM_SIGNAL_POINTS.html_markup).toBeGreaterThanOrEqual(SPAM_FLAG_SCORE);
  });

  it('flags template-injection probes with the content filter only', () => {
    for (const message of PROBES) {
      const verdict = score({ name: 'Ada', email: 'ada@example.se', message });
      expect(verdict.reasons, JSON.stringify(message)).toEqual(['template_probe']);
      expect(verdict.flagged, JSON.stringify(message)).toBe(true);
      expect(score({ name: 'Ada', email: 'ada@example.se', message }, { contentFilter: false }), JSON.stringify(message))
        .toEqual({ score: 0, reasons: [], flagged: false });
    }
    expect(markupSignals(['<b>x</b>', '{{7*7}}'])).toEqual(['html_markup', 'template_probe']);
  });

  it('reads script-shaped words in prose as text: never script markup, and not spam on their own', () => {
    for (const message of NOT_SCRIPT) {
      for (const data of [
        { name: 'Ada', email: 'ada@example.se', message },
        // The same as a whole value of its own, such as a hidden referrer.
        { name: 'Ada', email: 'ada@example.se', message: 'Hej', referrer: message },
      ]) {
        for (const contentFilter of [true, false]) {
          const verdict = score(data, { contentFilter });
          expect(verdict.reasons, `${JSON.stringify(message)} filter ${contentFilter}`).not.toContain('script_markup');
          expect(verdict.reasons, JSON.stringify(message)).not.toContain('html_markup');
          expect(verdict.reasons, JSON.stringify(message)).not.toContain('template_probe');
          expect(verdict.flagged, JSON.stringify(message)).toBe(false);
        }
      }
    }
  });

  it('gives a bare tag name a weak signal that needs company', () => {
    for (const message of ['The <p> tag is broken on my site', 'Can you fix the <div> on our homepage?', 'Please call <time>', 'Dear <title> <name>', 'see <link>', 'Contact <HR> please', 'Var <var> finns ni?', 'en <del> av', '<br/>', '<object>', '<iframe>']) {
      expect(score({ name: 'Ada', email: 'ada@example.se', message }), JSON.stringify(message)).toEqual({ score: 3, reasons: ['html_tag'], flagged: false });
      expect(score({ name: 'Ada', email: 'ada@example.se', message }, { contentFilter: false }).reasons).toEqual([]);
    }
    expect(SPAM_SIGNAL_POINTS.html_tag).toBeLessThan(SPAM_FLAG_SCORE);
    // A closing tag, an attribute or a comment anywhere in the submission makes it HTML.
    expect(markupSignals(['<p>', 'x</p>'])).toEqual(['html_markup']);
    expect(markupSignals(['<p>one<p>two'])).toEqual(['html_tag']);
    expect(markupSignals(['<p>one', '<!-- x -->'])).toEqual(['html_markup']);
    // With another signal it flags.
    expect(score({ name: 'Ada', email: 'ada@example.se', message: '<p> bitcoin' })).toMatchObject({ flagged: true, reasons: ['html_tag', 'spam_terms'] });
  });

  it('does not fire on ordinary prose, maths, arrows or addresses in angle brackets', () => {
    for (const message of PROSE) {
      expect(markupSignal([message]), JSON.stringify(message)).toBeNull();
      const verdict = score({ name: 'Ada', email: 'ada@example.se', message });
      expect(verdict.reasons, JSON.stringify(message)).not.toContain('script_markup');
      expect(verdict.reasons, JSON.stringify(message)).not.toContain('html_markup');
    }
  });

  it('reads every submitted value, whatever the field type', () => {
    const all: FormField[] = [
      ...fields,
      { name: 'source', type: 'hidden', label: 'Source' },
      { name: 'site', type: 'url', label: 'Website' },
      { name: 'topics', type: 'checkbox', label: 'Topics', options: ['a', 'b'] },
    ] as FormField[];
    const base = { name: 'Ada', email: 'ada@example.se', message: 'Hej' };
    for (const data of [
      { ...base, name: '<script>alert(1)</script>' },
      { ...base, phone: '<img src=x onerror=alert(1)>' },
      { ...base, source: '"><script src=//x.test></script>' },
      { ...base, site: 'javascript:alert(1)' },
      { ...base, topics: ['a', '<svg onload=alert(1)>'] },
      // A key the form does not declare is read too.
      { ...base, extra: '<script>1</script>' },
    ]) {
      const verdict = scoreSubmission({ fields: all, data, siteLanguage: 'en', contentFilter: false });
      expect(verdict, JSON.stringify(data)).toMatchObject({ flagged: true, reasons: ['script_markup'] });
    }
    expect(scoreSubmission({ fields: all, data: { ...base, name: '<b>Ada</b>' }, siteLanguage: 'en' }).reasons).toEqual(['html_markup']);
    // Values that are not text are not read.
    expect(scoreSubmission({ fields: all, data: { ...base, count: 3, ok: true, nested: { a: '<script>' } }, siteLanguage: 'en' }).flagged).toBe(false);
  });

  it('names the stronger signal once when a value holds both', () => {
    expect(markupSignal(['<b>hi</b> <script>alert(1)</script>'])).toBe('script_markup');
    expect(markupSignal(['<b>hi</b>', 'plain'])).toBe('html_markup');
    expect(markupSignal(['plain', ''])).toBeNull();
    // Link markup keeps its own reason beside the new one.
    expect(score({ name: 'Bob', email: 'b@c.de', message: '<a href="http://a.test">cheap</a>' }).reasons)
      .toEqual(expect.arrayContaining(['link_markup', 'html_markup']));
  });

  it('stays fast on long input without a closing bracket', () => {
    const started = Date.now();
    expect(markupSignal(['<a '.repeat(20_000)])).toBeNull();
    expect(markupSignal([`<img ${'x '.repeat(30_000)}`])).toBeNull();
    expect(markupSignal(['&'.repeat(60_000)])).toBeNull();
    // 100 kB of tags whose quoted values never end, quotes that chain, and attribute starts without an address.
    expect(markupSignal([`<a '"`.repeat(20_000)])).toBeNull();
    expect(markupSignal(['<a "x"'.repeat(17_000)])).toBeNull();
    expect(markupSignal([`<a b=">" `.repeat(11_000)])).toBe('html_markup');
    expect(markupSignal([`" on`.repeat(25_000)])).toBeNull();
    expect(markupSignal([` a=' url( java`.repeat(8_000)])).toBeNull();
    expect(markupSignal([`<video a=">" `.repeat(8_000) + 'onloadstart=alert(1)>'])).toBe('script_markup');
    expect(Date.now() - started).toBeLessThan(1500);
  });
});
