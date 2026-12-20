// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { editableHtml } from '../../components/RichTextInput';
import { excerptHelp } from '../../components/BlockPageEditor';
import { cleanPasted, liftFromQuote, pastedPlainText } from '../../lib/rich-text-dom';

describe('pasted text', () => {
  const look = 'style="color: rgb(58, 71, 98); background-color: rgb(255, 255, 255); font-family: Arial; font-size: 19px;"';
  it('keeps headings, links, bold, lists and quotes, and nothing of the look', () => {
    expect(cleanPasted(`<h2 class="x" id="y" ${look}>Title</h2><p class="lead" ${look}><strong ${look}>Intro</strong> <u>with</u> <a href="https://example.com/a" target="_blank" ${look}>link</a>.</p><ul class="z"><li ${look}><p>One</p></li><li>Two<ul><li>Inner</li></ul></li></ul><ol start="3"><li>Three</li></ol><blockquote class="b" ${look}><p>”Quoted”</p></blockquote>`))
      .toBe('<h2>Title</h2><p><strong>Intro</strong> with <a href="https://example.com/a">link</a>.</p><ul><li>One</li><li>Two<ul><li>Inner</li></ul></li></ul><ol start="3"><li>Three</li></ol><blockquote><p>”Quoted”</p></blockquote>');
  });
  it('makes paragraphs of boxes and of empty lines, and drops pictures, code and forms', () => {
    expect(cleanPasted(`<style>p{}</style><div><div>One<br>line</div><div><br></div><div>Two<img src="x.png"></div></div><span ${look}>Three</span><br><br><span>Four</span><br><button>Share</button><figure><img src="a"><figcaption>Photo</figcaption></figure>`))
      .toBe('<p>One<br>line</p><p>Two</p><p>Three</p><p>Four</p><p>Photo</p>');
  });
  it('fits copied heading levels to the ones a text can have, without bold of their own', () => {
    expect(cleanPasted('<h1><b>A</b></h1><h3><span style="font-weight:700">B</span></h3><h6>C</h6><p role="heading" aria-level="1">D</p><h2><br></h2>')).toBe('<h2>A</h2><h3>B</h3><h4>C</h4><h2>D</h2>');
  });
  it('lets a few copied words join the sentence they are pasted into', () => {
    expect(cleanPasted(`<html><body>\n<!--StartFragment--><span ${look}>a few <b>words</b> </span><!--EndFragment-->\n</body></html>`)).toBe('a few <strong>words</strong> ');
  });
  it('reads Google Docs, whose outer bold is not bold and whose bold is a style', () => {
    expect(cleanPasted('<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><h2 dir="ltr"><span style="font-size:16pt;font-weight:400;">Rubrik</span></h2><p dir="ltr"><span style="font-weight:400;">Vanlig </span><span style="font-weight:700;">fet</span><span style="font-weight:400;font-style:italic"> kursiv</span><a href="https://example.com/" style="text-decoration:none"><span style="color:#1155cc;text-decoration:underline">länk</span></a></p><br><ul><li dir="ltr"><p role="presentation"><span>Ett</span></p></li><ul><li><p><span>Inre</span></p></li></ul><li><p><span>Två</span></p></li></ul></b><br class="Apple-interchange-newline">'))
      .toBe('<h2>Rubrik</h2><p>Vanlig <strong>fet</strong> <em>kursiv</em><a href="https://example.com/">länk</a></p><ul><li>Ett<ul><li>Inre</li></ul></li><li>Två</li></ul>');
  });
  it('reads Word, whose lists are paragraphs with drawn bullets', () => {
    const item = (level: number, mark: string, text: string) => `<p class=MsoListParagraph style='text-indent:-18.0pt;mso-list:l0 level${level} lfo1'><![if !supportLists]><span style='font-family:Symbol'><span style='mso-list:Ignore'>${mark}<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp; </span></span></span><![endif]>${text}<o:p></o:p></p>`;
    expect(cleanPasted(`<html xmlns:o="x"><head><style>p.MsoNormal{margin:0}</style></head><body lang=SV><!--StartFragment--><h1>Rubrik<o:p></o:p></h1><p class=MsoNormal>Text<br>\nmed <b style='mso-bidi-font-weight:normal'>fet\nstil</b>.<o:p></o:p></p><p class=MsoNormal><o:p>&nbsp;</o:p></p>${item(1, '·', 'Ett')}${item(2, 'o', 'Inre')}${item(1, '·', 'Två')}<p class=MsoNormal>Mellan</p>${item(1, '1.', 'Först')}${item(1, '2.', 'Sedan')}<!--EndFragment--></body></html>`))
      .toBe('<h2>Rubrik</h2><p>Text<br>med <strong>fet stil</strong>.</p><ul><li>Ett<ul><li>Inre</li></ul></li><li>Två</li></ul><p>Mellan</p><ol><li>Först</li><li>Sedan</li></ol>');
  });
  it('joins lists that were split into one per item, and typed bullets', () => {
    expect(cleanPasted('<ul><li>A</li></ul><ul><li>B</li></ul><p>x</p><ol><li>1</li></ol><ol start="2"><li>2</li></ol>')).toBe('<ul><li>A</li><li>B</li></ul><p>x</p><ol><li>1</li><li>2</li></ol>');
    expect(cleanPasted('<p>• <b>A</b></p><p>• B</p><p>– ”Not a bullet”</p>')).toBe('<ul><li><strong>A</strong></li><li>B</li></ul><p>– ”Not a bullet”</p>');
  });
  it('keeps hard spaces that mean something, and raised and lowered characters', () => {
    expect(cleanPasted('<p>10&nbsp;000 m<sup>2</sup>&nbsp;<b>CO<sub>2</sub></b></p>')).toBe('<p>10&nbsp;000 m<sup>2</sup> <strong>CO<sub>2</sub></strong></p>');
  });
  it('leaves out addresses that do not work or are unsafe, but not their text', () => {
    expect(cleanPasted('<p><a href="javascript:alert(1)">a</a><a href="file:///x">b</a><a href="//x.y">c</a><a href="mailto:a@b.se">d</a></p>')).toBe('<p>abc<a href="mailto:a@b.se">d</a></p>');
  });
  it('keeps the text of a table and the Site\'s own paragraph styles', () => {
    expect(cleanPasted('<table><tbody><tr><td>A</td><td><p>B</p></td></tr></tbody></table>')).toBe('<p>A</p><p>B</p>');
    expect(cleanPasted('<p class="s-lead s-other x">A</p>', ['s-lead'])).toBe('<p class="s-lead">A</p>');
  });
  it('gives the same result a second time', () => {
    const once = cleanPasted('<h2>T</h2><p>A <b>b</b><br>c</p><ul><li>One<ul><li>Two</li></ul></li></ul><blockquote>Q</blockquote>');
    expect(once).toBe('<h2>T</h2><p>A <strong>b</strong><br>c</p><ul><li>One<ul><li>Two</li></ul></li></ul><blockquote><p>Q</p></blockquote>');
    expect(cleanPasted(once)).toBe(once);
  });
  it('makes paragraphs and bullet lists of plain text, and leaves dashes alone', () => {
    expect(pastedPlainText('One\nline\n\n• A\n• B\n\n- Said <him>')).toBe('<p>One<br>line</p><ul><li>A</li><li>B</li></ul><p>- Said &lt;him&gt;</p>');
  });
  it('does not change stored text, only what is pasted', () => {
    expect(editableHtml('<p><span style="color: red;">Red</span></p>')).toContain('color: red');
  });
});

describe('leaving a quote', () => {
  it('keeps what stands after the paragraph quoted', () => {
    const root = document.createElement('div');
    root.innerHTML = '<blockquote><p>a</p><p>b</p><p>c</p></blockquote>';
    liftFromQuote(root.querySelectorAll('p')[1]!);
    expect(root.innerHTML).toBe('<blockquote><p>a</p></blockquote><p>b</p><blockquote><p>c</p></blockquote>');
  });
});

describe('excerpt help', () => {
  it('says whether the page itself shows the excerpt', () => {
    expect(excerptHelp({ blocks: [{ id: 'a', type: 'core/section', data: {}, children: [{ id: 'b', type: 'template/page_excerpt', data: {} }] }] })).toContain('shows it on the page too');
    expect(excerptHelp({ blocks: [{ id: 'a', type: 'core/text', data: { text: '{{page.excerpt}}' } }] })).toContain('shows it on the page too');
    expect(excerptHelp({ blocks: [{ id: 'a', type: 'template/page_title', data: {} }] })).toContain('not shown on the page itself');
    expect(excerptHelp(null)).toContain('not shown on the page itself');
  });
});
