import type { CarrierId } from '../generated/catalog.js';
import { landedAddress, type TrackingPageSnapshot } from './trackingLinkProbe.js';

/**
 * What one request for a help link found. A link is broken only when it is dead or sends the
 * reader to another site: `missing` (HTTP 404 or 410), `moved` (another site), `gone` (its host
 * no longer resolves) or `down` (no answer, or a server error). A bot wall proves nothing either
 * way, and any other answer from the carrier's own site is taken as the page.
 */
export type HelpPageVerdict = 'answers' | 'blocked' | 'missing' | 'moved' | 'gone' | 'down';

/** A request's outcome: the page it landed on, or the error that left it without one. */
export type HelpPageSnapshot = TrackingPageSnapshot | { error: string };

// The same walls the tracking links and search pages meet, in the words a challenge page uses.
// Andreani's firewall answers HTTP 500 with "The URL you requested has been blocked".
const CHALLENGE = /just a moment|un instant|access denied|attention required|verify you are human|confirm you are human|vérification de sécurité|complete the captcha|captcha required|checking your browser|enter the characters you see below|dass sie kein bot sind|请完成安全验证|robot challenge screen|the url you requested has been blocked/i;
// Bot managers that send a visitor to a check on an address of their own (Radware's
// validate.perfdrive.com, SiteGround's /.well-known/sgcaptcha/, Alibaba's punish page).
const CHALLENGE_ADDRESS = /captcha|perfdrive|\/punish\b|_____tmd_____|\/cdn-cgi\/challenge/i;
// SafeLine's firewall answers its browser check with HTTP 468.
const BLOCKED_STATUS = new Set([401, 403, 412, 429, 468]);
// Second levels under a two-letter country code that name no site on their own (co.uk, com.au, or.jp).
const SHARED_SECOND_LEVEL = /^(?:ac|biz|co|com|edu|go|gob|gouv|gov|info|ltd|mil|ne|net|or|org|plc)$/;
// A host with no address, as Node and Chromium name it. A resolver that did not answer is no proof.
const NO_ADDRESS = /\bENOTFOUND\b|net::ERR_NAME_NOT_RESOLVED/;
// Akamai resets the HTTP/2 stream of a client it takes for a bot (DHL, PostNL), while the same
// page answers other networks.
const STREAM_RESET = /\bERR_HTTP2_(?:STREAM|PROTOCOL)_ERROR\b/;

/** The site a host belongs to: its registered name, without the subdomains. */
export function siteOf(host: string): string {
  const labels = host.toLowerCase().replace(/\.$/, '').split('.');
  if (labels.length < 3 || /^\d+$/.test(labels.at(-1)!) || host.includes(':')) return labels.join('.');
  const shared = labels.at(-1)!.length === 2 && SHARED_SECOND_LEVEL.test(labels.at(-2)!);
  return labels.slice(shared ? -3 : -2).join('.');
}

/** Whether a request for `url` that landed on `landed` stayed on the carrier's site. */
export function sameSite(url: string, landed: string): boolean {
  try {
    return siteOf(new URL(url).hostname) === siteOf(new URL(landed).hostname);
  } catch {
    return false;
  }
}

/** What a request for the help link `url` found. */
export function helpPageVerdict(url: string, page: HelpPageSnapshot): HelpPageVerdict {
  if ('error' in page) return NO_ADDRESS.test(page.error) ? 'gone' : STREAM_RESET.test(page.error) ? 'blocked' : 'down';
  if (CHALLENGE.test(page.title + '\n' + page.text) || CHALLENGE_ADDRESS.test(page.url)) return 'blocked';
  if (!sameSite(url, page.url)) return 'moved';
  if (page.status === 404 || page.status === 410) return 'missing';
  if (page.status >= 500) return 'down';
  if (BLOCKED_STATUS.has(page.status)) return 'blocked';
  return 'answers';
}

/** Whether a verdict says the link is broken; a second request decides whether it really is. */
export function brokenHelpPage(verdict: HelpPageVerdict): boolean {
  return verdict === 'missing' || verdict === 'moved' || verdict === 'gone' || verdict === 'down';
}

function finding(page: HelpPageSnapshot): string {
  return 'error' in page ? page.error : `HTTP ${page.status} at ${landedAddress(page.url)}`;
}

/**
 * The failure a broken link reports, from the plain request's finding and the browser's. The
 * canary issue reads a reason that names no answer, a server error or an unresolved host as the
 * carrier down, and any other as a change that needs a look.
 */
export function helpPageFailure(verdict: HelpPageVerdict, plain: HelpPageSnapshot, browser: HelpPageSnapshot): string {
  const both = `plain request: ${finding(plain)}; browser: ${finding(browser)}`;
  if (verdict === 'moved') return `The help link leads to another site (${both})`;
  if (verdict === 'missing') return `The help page is missing (${both})`;
  if (verdict === 'gone') return `The help page's host no longer resolves (${both})`;
  if ('error' in browser) return `No answer from the help page (${both})`;
  return `The help page answered with HTTP ${browser.status} (${both})`;
}

/**
 * The error a failed request names, for a failure line: an error's name and message, then its
 * cause's code, which says how Node's fetch failed (ENOTFOUND, ECONNREFUSED, a certificate fault).
 */
export function requestError(error: unknown): string {
  const { name, message, cause } = (error ?? {}) as { name?: string; message?: string; cause?: { code?: string; message?: string } };
  const text = `${name ?? 'Error'}: ${String(message ?? 'failed').split('\n')[0]}`;
  const code = cause?.code ?? cause?.message;
  return code ? `${text} (${code})` : text;
}

/**
 * Help links the weekly check cannot judge, and why. Each was seen working in a regular browser.
 */
export const uncheckedHelpPages: Partial<Record<CarrierId, string>> = {};
