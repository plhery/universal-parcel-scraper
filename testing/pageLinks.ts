import type { CarrierId } from '../generated/catalog.js';
import { helpPageVerdict, sameSite, type HelpPageSnapshot, type HelpPageVerdict } from './helpPages.js';

/**
 * What a reader finds behind a carrier link: the page, or one of the ways it fails them. Besides a help page's
 * verdicts, `home` is the site's front page in place of the one linked, `lost` a tracking page without the number the
 * link carried, and `language` a page in another language than the link asked for.
 */
export type PageLinkVerdict = HelpPageVerdict | 'home' | 'lost' | 'language';

export interface PageLink {
  url: string;
  /** The number the page should have received, for a link that carries one. */
  number?: string;
  /** The language the link asks for. */
  locale?: string;
  /** The address the link's English page ends on, for a tracker that stands on the front page or another site. */
  tracker?: RegExp;
  /** How the tracker says it holds no such parcel, where it answers so under a missing page's status. */
  absence?: { status: 404 | 410; marker: RegExp };
}

/** Links whose language only a parcel the carrier knows can show, and why. */
export const uncheckedPageLanguages: Partial<Record<CarrierId, string>> = {
  'gls-fr': "GLS France's page sends a number it does not know to the group's English one.",
};

/** What the browser saw, besides the page: the language its markup declares and whether the page took the number up. */
export interface PageLinkSight { htmlLang?: string; numberTaken?: boolean }

// Checks the help pages do not meet: Alibaba's slider and Cloudflare's full-page check.
const CHALLENGE = /slide to verify|drag the slider|performing security verification|verif(?:y|ies) you are not a bot/i;
const HOME = /^\/?(?:[a-z]{2}(?:[-_][a-z]{2})?\/?)?(?:(?:home|index)(?:\.\w+)?\/?)?$/i;

const words = (list: string) => new RegExp(`(?<!\\p{L})(?:${list})(?!\\p{L})`, 'giu');
/** Everyday words that name a page's language, none shared by two of these languages. */
const LANGUAGE_WORDS: Readonly<Record<string, RegExp>> = {
  en: words('the|your|and|you|with|parcel|shipment'),
  de: words('und|der|die|das|ihre?|ihrer|für|mit|sendung|sendungsnummer|paket'),
  fr: words('votre|vos|et|les|des|pour|avec|vous|colis|suivi'),
  it: words('il|della|per|tuo|tua|tuoi|spedizione|spedizioni|cerca|di'),
  es: words('el|los|tu|su|y|envío|envíos|seguimiento|número|buscar'),
  pt: words('os|sua|seu|você|não|encomenda|objeto|rastreio|pesquisar|em'),
  pl: words('nie|jest|na|się|przesyłki|przesyłka|przesyłkę|paczki|numer|śledzenie'),
};

/** The language a page's words name, or null when they name none clearly. */
export function languageOf(text: string): string | null {
  const counts = Object.entries(LANGUAGE_WORDS).map(([locale, pattern]) => ({ locale, count: text.match(pattern)?.length ?? 0 }))
    .sort((left, right) => right.count - left.count);
  return counts[0]!.count >= 3 && counts[0]!.count > counts[1]!.count ? counts[0]!.locale : null;
}

/** Whether a link to a page of its own landed on its site's front page. */
export function landedHome(url: string, landed: string): boolean {
  const [from, to] = [new URL(url), new URL(landed)];
  return sameSite(url, landed) && !HOME.test(from.pathname) && HOME.test(to.pathname) && to.search.length <= 1 && to.hash.length <= 2;
}

/** What a reader who opened `link` found. */
export function pageLinkVerdict(link: PageLink, page: HelpPageSnapshot, sight: PageLinkSight = {}): PageLinkVerdict {
  const absent = !('error' in page) && link.absence?.status === page.status && link.absence.marker.test(page.text);
  const verdict = helpPageVerdict(link.url, absent ? { ...page, status: 200 } : page);
  if ('error' in page || verdict === 'blocked') return verdict;
  if (CHALLENGE.test(`${page.title}\n${page.text.slice(0, 2000)}`)) return 'blocked';
  const english = page.url.replace(/^(https?:\/\/[^/]+)\/[a-z]{2}(?=[/?#]|$)/i, '$1/en');
  const isTracker = link.tracker?.test(page.url) || link.tracker?.test(english);
  if (verdict === 'moved' && (isTracker || (link.number && page.url.includes(link.number)))) {
    return pageLinkVerdict({ ...link, url: page.url }, page, sight);
  }
  if (verdict !== 'answers') return verdict;
  if (!isTracker && landedHome(link.url, page.url)) return 'home';
  if (link.number && !sight.numberTaken && !page.text.replace(/[\s-]/g, '').toUpperCase().includes(link.number.toUpperCase())) return 'lost';
  if (link.locale && !sight.htmlLang?.toLowerCase().startsWith(link.locale)) {
    const read = languageOf(page.text);
    if (read && read !== link.locale) return 'language';
  }
  return verdict;
}
