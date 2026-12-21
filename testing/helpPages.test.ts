import { describe, expect, it } from 'vitest';
import { CARRIERS } from '../core/catalog/index.js';
import { carrierDown } from '../scripts/canary-issue.mjs';
import { brokenHelpPage, helpPageFailure, helpPageVerdict, requestError, sameSite, siteOf, uncheckedHelpPages } from './helpPages.js';

const page = (status: number, url: string, title = 'Contact us', text = 'Write to our customer service') => ({ status, url, title, text });

describe('carrier help pages', () => {
  it('reads a host\'s site without its subdomains, keeping a country\'s shared second level', () => {
    expect(siteOf('www.dpd.de')).toBe('dpd.de');
    expect(siteOf('blog.anteraja.id')).toBe('anteraja.id');
    expect(siteOf('www.royalmail.co.uk')).toBe('royalmail.co.uk');
    expect(siteOf('help.auspost.com.au')).toBe('auspost.com.au');
    expect(siteOf('212.35.69.84')).toBe('212.35.69.84');
    expect(sameSite('http://www.example.com/contact', 'https://support.example.com/hc/en-us')).toBe(true);
    // Roadrunner's old contact host forwards to its new site.
    expect(sameSite('https://www.shiproadrunnerfreight.com/contact/', 'https://www.roadrunnerltl.com/contact/')).toBe(false);
  });

  it('counts only a dead page or one on another site as broken', () => {
    const url = 'https://www.example.com/contact';
    expect(helpPageVerdict(url, page(200, 'https://example.com/contact-us'))).toBe('answers');
    // A page that answers with an odd status, or sends the reader home, is still the carrier's site.
    expect(helpPageVerdict(url, page(405, url))).toBe('answers');
    expect(helpPageVerdict(url, page(200, 'https://www.example.com/'))).toBe('answers');
    expect(helpPageVerdict(url, page(404, url))).toBe('missing');
    expect(helpPageVerdict(url, page(410, url))).toBe('missing');
    expect(helpPageVerdict(url, page(503, url))).toBe('down');
    expect(helpPageVerdict(url, page(200, 'https://www.other.example/contact/'))).toBe('moved');
    expect(helpPageVerdict(url, { error: 'TypeError: fetch failed (ENOTFOUND)' })).toBe('gone');
    expect(helpPageVerdict(url, { error: 'Error: page.goto: net::ERR_NAME_NOT_RESOLVED at https://www.example.com/contact' })).toBe('gone');
    // A resolver that did not answer says nothing about the name.
    expect(helpPageVerdict(url, { error: 'TypeError: fetch failed (EAI_AGAIN)' })).toBe('down');
    expect(helpPageVerdict(url, { error: 'TimeoutError: The operation was aborted due to timeout' })).toBe('down');
    expect(['answers', 'blocked'].map(verdict => brokenHelpPage(verdict as never))).toEqual([false, false]);
    expect(['missing', 'moved', 'gone', 'down'].every(verdict => brokenHelpPage(verdict as never))).toBe(true);
  });

  it('leaves a bot wall unverified, on the carrier\'s site or on a check of its own', () => {
    const url = 'https://www.example.com/contact';
    expect(helpPageVerdict(url, page(403, url, '', ''))).toBe('blocked');
    expect(helpPageVerdict(url, page(429, url))).toBe('blocked');
    expect(helpPageVerdict(url, page(403, url, 'Just a moment...', 'Enable JavaScript and cookies to continue'))).toBe('blocked');
    expect(helpPageVerdict(url, page(200, 'https://validate.perfdrive.com/?ssa=1', 'Radware Page', ''))).toBe('blocked');
    expect(helpPageVerdict(url, page(202, 'https://www.example.com/.well-known/sgcaptcha/?r=%2Fcontact', '', ''))).toBe('blocked');
    expect(helpPageVerdict(url, page(500, url, 'The URL you requested has been blocked', ''))).toBe('blocked');
    expect(helpPageVerdict(url, { error: 'TypeError: fetch failed (ERR_HTTP2_STREAM_ERROR)' })).toBe('blocked');
    expect(helpPageVerdict(url, { error: 'Error: page.goto: net::ERR_HTTP2_PROTOCOL_ERROR at https://www.example.com/contact' })).toBe('blocked');
  });

  it('words a failure so the canary issue tells a carrier down from a link that changed', () => {
    const url = 'https://www.example.com/contact';
    const refused = { error: 'TypeError: fetch failed (ECONNREFUSED)' };
    const timedOut = { error: 'TimeoutError: page.goto: Timeout 25000ms exceeded.' };
    const unresolved = { error: 'Error: page.goto: net::ERR_NAME_NOT_RESOLVED at https://www.example.com/contact' };
    expect(carrierDown(helpPageFailure('down', refused, timedOut))).toBe(true);
    expect(carrierDown(helpPageFailure('down', page(502, url), page(502, url)))).toBe(true);
    expect(carrierDown(helpPageFailure('gone', { error: 'TypeError: fetch failed (ENOTFOUND)' }, unresolved))).toBe(true);
    const moved = page(200, 'https://www.other.example/contact?session=secret#top');
    const message = helpPageFailure('moved', moved, moved);
    expect(carrierDown(message)).toBe(false);
    // An address's query or fragment can carry a token, and failure lines are published.
    expect(message).toBe('The help link leads to another site (plain request: HTTP 200 at https://www.other.example/contact; browser: HTTP 200 at https://www.other.example/contact)');
    expect(carrierDown(helpPageFailure('missing', page(404, url), page(404, url)))).toBe(false);
  });

  it('names a failed request by its error and the cause Node gives', () => {
    const cause = Object.assign(new Error('getaddrinfo ENOTFOUND www.example.com'), { code: 'ENOTFOUND' });
    expect(requestError(new TypeError('fetch failed', { cause }))).toBe('TypeError: fetch failed (ENOTFOUND)');
    expect(requestError(Object.assign(new Error('page.goto: Timeout 25000ms exceeded.\nCall log:\n  - navigating'), { name: 'TimeoutError' })))
      .toBe('TimeoutError: page.goto: Timeout 25000ms exceeded.');
  });

  it('lists only carriers that link a help page among those the check cannot judge', () => {
    for (const [id, reason] of Object.entries(uncheckedHelpPages)) {
      expect(CARRIERS[id as keyof typeof CARRIERS]?.helpUrl, id).toBeDefined();
      expect(reason, id).toMatch(/\S/);
    }
  });
});
