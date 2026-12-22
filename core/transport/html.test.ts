import { describe, expect, it } from 'vitest';
import { load, MAX_MARKUP_CHARS, MAX_MARKUP_DEPTH } from './html.js';

const TOO_DEEP = { kind: 'schema', message: expect.stringContaining('levels deep') as string };
const repeat = (unit: (index: number) => string, chars: number) => {
  const parts: string[] = [];
  for (let length = 0, index = 0; length < chars; index += 1) { const part = unit(index); parts.push(part); length += part.length; }
  return parts.join('');
};
const refusal = (markup: string, options?: Parameters<typeof load>[1]) => { try { load(markup, options); } catch (error) { return error; } return null; };

describe('bounded markup', () => {
  it('reads a page, a fragment and XML as cheerio does', () => {
    expect(load('<p>One<p>Two')('p').length).toBe(2);
    expect(load('<b>One</b>', null, false).html()).toBe('<b>One</b>');
    expect(load('<a><Scan>One</Scan></a>', { xml: true })('Scan').text()).toBe('One');
  });

  it('reads elements down to the limit, and refuses one more, in HTML and XML', () => {
    // html and body are the first two levels of a page.
    const page = (levels: number) => `${'<div>'.repeat(levels)}scan`;
    expect(load(page(MAX_MARKUP_DEPTH - 2))('div').last().text()).toBe('scan');
    expect(refusal(page(MAX_MARKUP_DEPTH - 1))).toMatchObject(TOO_DEEP);
    const xml = (levels: number) => `${'<n>'.repeat(levels)}scan${'</n>'.repeat(levels)}`;
    expect(load(xml(MAX_MARKUP_DEPTH), { xml: true })('n').last().text()).toBe('scan');
    expect(refusal(xml(MAX_MARKUP_DEPTH + 1), { xml: true })).toMatchObject(TOO_DEEP);
  });

  it.each([
    ['open blocks', () => '<div>'],
    ['open formatting tags, which every paragraph repeats', (index: number) => `<p><b a=${index}>`],
    ['formatting tags that cross blocks', (index: number) => `<b a=${index}><div></b>`],
    ['nested tables', () => '<table><tr><td>'],
    ['blocks whose end tags sit in comments', () => '<div><!--</div>-->'],
    ['templates', () => '<template>'],
    ['drawings', () => '<svg><g>'],
  ])('stops at %s', (_label, unit) => {
    const started = performance.now();
    expect(refusal(repeat(unit, 512 * 1024))).toMatchObject(TOO_DEEP);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it('counts depth, not elements: a long flat page and later fragments pass', () => {
    const $ = load(repeat((index) => `<tr><td>${index}</td></tr>`, 512 * 1024).replace(/^/, '<table>'));
    expect($('td').length).toBeGreaterThan(10_000);
    for (let index = 0; index < MAX_MARKUP_DEPTH + 10; index += 1) $('body').append(`<i>${index}</i>`);
    expect($('i').length).toBe(MAX_MARKUP_DEPTH + 10);
  });

  it('refuses a page longer than any adapter reads', () => {
    expect(refusal(' '.repeat(MAX_MARKUP_CHARS + 1))).toMatchObject({ kind: 'schema', message: expect.stringContaining('longer') as string });
  });
});
