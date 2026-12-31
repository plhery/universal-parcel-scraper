/**
 * Mailing tools' click redirects. A shipping email's "Track your parcel" button often opens the mailing tool's own
 * address, which counts the click and redirects to the carrier's or the shop platform's page: Emarsys' `nrd.php`,
 * SendGrid's `ls/click` and `ss/c`, Mailchimp's `list-manage.com/track/click`, Klaviyo's `klclick`, Salesforce
 * Marketing Cloud's `?qs=` on its `click.` hosts and `exct.net`, Amazon SES' `awstrack.me` and `/CL0/`, Shopify's `/_t/c/`,
 * Attentive's `/e/c/` on its `attentivemail.com` hosts, SparkPost's `/f/a/` on the sender's host, as Narvar's `cta.narvar.com`, the `/lnk/` links of DHL eCommerce's notification emails, on `secure.dhlecommerce.nl`, and parcelLab's click
 * counter, `parcel-api.versand-status.de/click/<id>/forward`.
 * Such a link is taken only with its words, and only when they read like tracking or like viewing the order and
 * nothing in it reads like unsubscribing. Its redirects are followed with no cookie and no body read, up to the first address that is no
 * mailing tool's: that page is never loaded. A redirect to an address that reads like unsubscribing or managing mail,
 * as Salesforce's subscription centre, ends there without requesting it. Amazon SES, the `/lnk/` links, Omnisend's `/ae/c/` on the sender's
 * host and parcelLab's counter write the address into the link, which is read with no request; a shop platform's page so written is that platform's link, words or not.
 * A carrier's short link that writes its parcel's code, as Airmee's `airm.ee`, is read the same way (shortLinks.ts).
 * One that redirects to the parcel's page, as Budbee's or Zara's delivery link, is followed like a click redirect, words or not.
 */
import { pathCarriedAddress } from '../detection/carriedAddress.js';
import { parcelLabClickDestination } from './parcellab.js';
import { redirectingShortLink, shortLinkDestination } from './shortLinks.js';
import type { ShopLinkFailure, ShopLinkResolveOptions, ShopTrackingLink } from './types.js';

/** The requests one link's redirects take: a branded address may hand over to the tool's own, which redirects. */
const MOST_HOPS = 4;

const under = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

// SparkPost's click link, on whatever host the sender gave it: three tokens in URL-safe base64 whose padding is `~`,
// the first of sixteen bytes and the second of five, `/f/a/<22>~~/<7>~/<the address, encrypted>`.
const SPARKPOST_CLICK = /^\/f\/a\/[\w-]{22}(?:~|%7E){2}\/[\w-]{7}(?:~|%7E)\/[\w-]/i;

/** Whether an address is a mailing tool's click redirect, by its host and path alone. */
function clickRedirect(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  const path = url.pathname;
  return /\/u\/nrd\.php$/i.test(path) // Emarsys
    || (/^\/ls\/click\/?$/i.test(path) && url.searchParams.has('upn')) || /^\/ss\/c\/./i.test(path) // SendGrid, Klaviyo
    || (under(host, 'list-manage.com') && /^\/track\/click\/?$/i.test(path)) // Mailchimp
    || /(?:^|\.)klclick\d*\.com$/.test(host) // Klaviyo
    || ((/^(?:click|cl)\./.test(host) || under(host, 'exct.net')) && url.searchParams.has('qs')) // Salesforce Marketing Cloud
    || carriedDestination(url) !== undefined // Amazon SES, Omnisend
    || /^\/_t\/c\/./.test(path) // Shopify
    || (under(host, 'attentivemail.com') && /^\/e\/c\/./.test(path)) // Attentive
    || SPARKPOST_CLICK.test(path) // SparkPost, Narvar
    || redirectingShortLink(url); // Budbee, Zara
}

// A `/lnk/` link ends with its address in URL-safe base64, which starts `aHR0` for "http":
// `secure.dhlecommerce.nl/lnk/<token>/1/<token>/aHR0cHM6Ly9teS5kaGxlY29tbWVyY2UubmwvZ28tdHJhY2stdHJhY2U_…`.
// So does Omnisend's, after five ids of 24 hexadecimal digits or a UUID: `/ae/c/<id>/<id>/<id>/<id>/<id>/aHR0…?sig=…`.
// Its alphabet isn't known to be the URL-safe one, so a `/` or `+` in its address is read too, escaped or not.
const BASE64_CARRIED = /^\/(?:lnk\/[\w-]+\/\d+\/[\w-]+\/(aHR0[\w-]+)|ae\/c(?:\/(?:[\da-f]{24}|[\da-f-]{36})){5}\/(aHR0(?:[\w+/-]|%2[BbFf])+?))(?:=|%3[Dd])*\/?$/;

/**
 * The address a link writes into itself: Amazon SES' `…awstrack.me/L0/<the address, escaped>/1/…`, or `/CL0/…` on the sender's host, a `/lnk/`
 * link's or Omnisend's, in base64 as its last segment, parcelLab's counter's, in its `to`, and the parcel page of a carrier's short
 * link, as Airmee's.
 */
export function carriedDestination(url: URL): URL | undefined {
  try {
    const escaped = pathCarriedAddress(url);
    const written = escaped ? undefined : BASE64_CARRIED.exec(url.pathname);
    const encoded = written && decodeURIComponent((written[1] ?? written[2])!);
    if (!escaped && !encoded) return parcelLabClickDestination(url) ?? shortLinkDestination(url);
    const address = escaped
      ?? new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(encoded!.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0)));
    const destination = new URL(address);
    return destination.protocol === 'https:' || destination.protocol === 'http:' ? destination : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Words that say a link tracks a parcel, in the languages of the shops' emails: tracking, where it is and its status,
 * or the parcel itself. German joins its words ("Sendungsverfolgung", "Lieferstatus"). Words for following, which also
 * follow a shop on social networks ("Suivez-nous", "Volg ons"), and free shipping's ("Envío gratis") are left out:
 * every link of such an email goes through the same redirect.
 */
const TRACKING_WORDS = new RegExp([
  String.raw`(?<!\p{L})(?:track(?:ing|ed)?|trace|suivi|suivre (?:mon|ma|mes|votre|vos|le|la|les)|rastre\p{L}*|seguim\p{L}*|acompanh\p{L}*|tracci\p{L}*|spår(?:a|ning)|wo ist|where(?:'s| is)|o[uù] (?:est|en est))(?!\p{L})`,
  String.raw`tracking|verfolg|status|statut|estado|stato`,
  String.raw`colis|parcel|package|shipment|paket|pakke|sendung|pakket|zending|pacco|paquete|encomenda|przesyłk|z[aá]silk`,
].join('|'), 'iu');

const VIEW = String.raw`view|see|check|open|voir|consulter|afficher|ansehen|anzeigen|einsehen|visuali[sz]z?\p{L}*|vedi|ver|consultar|bekijk\p{L}*|bekijken|zobacz|wyświetl|visa|se|vis|посмотреть|просмотреть|переглянути`;
const ORDER = String.raw`order|commande|bestellung|ordine|pedido|encomenda|bestelling|zamówienie|beställning|ordre|bestilling|заказ|замовлення`;

/**
 * Words that say a link opens the order's page, which a Shopify shop's order emails link ("View your order",
 * "Visualizza il tuo ordine", "Bestelling bekijken"): a verb of seeing and the order, two words apart at most, in
 * either order. The page names the order's parcels once the shop ships it.
 */
const ORDER_WORDS = new RegExp([
  String.raw`(?<!\p{L})(?:${VIEW})(?:\s+\p{L}+['’]?){0,2}\s*(?:${ORDER})(?!\p{L})`,
  String.raw`(?<!\p{L})(?:${ORDER})(?:\s+\p{L}+){0,2}\s+(?:${VIEW})(?!\p{L})`,
  String.raw`查看订单|查看訂單|注文(?:を|の)?(?:表示|確認)`,
].join('|'), 'iu');

/**
 * Words of unsubscribing or managing mail, in the link's words or in any address its redirects reach: such an address
 * is never requested. Salesforce names its pages `unsub_center.aspx`, `subscription_center.aspx` and `profile_center.aspx`.
 */
const UNSUBSCRIBE_WORDS = /unsub|subscri|abonn|opt[\s_-]?out|abmeld|abbestell|d[ée]sinscri|disiscri|baja|uitschrijv|afmeld|wypis|odhl[aá]s|newsletter|preferen|präferenz|einstellung|profile[\s_-]?cent(?:er|re)/i;

/** Whether an address, decoded, reads like unsubscribing or managing mail. */
function unsubscribing(url: URL): boolean {
  let address = url.href;
  try {
    address = decodeURIComponent(address);
  } catch {
    // Read as written.
  }
  return UNSUBSCRIBE_WORDS.test(address);
}

/** A carrier's or shop's own link that redirects to the parcel's page, asked over https without what it may carry beside its code. */
export function carrierShortLink(url: URL): ShopTrackingLink | undefined {
  return redirectingShortLink(url) ? { platform: 'redirect', url: `https://${url.hostname.toLowerCase()}${url.pathname}` } : undefined;
}

/** A mailing tool's click redirect whose words read like tracking or like viewing the order. */
export function redirectLink(url: URL, words: string): ShopTrackingLink | undefined {
  const said = words.replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!(TRACKING_WORDS.test(said) || ORDER_WORDS.test(said)) || UNSUBSCRIBE_WORDS.test(said) || !clickRedirect(url) || unsubscribing(url)) return undefined;
  return { platform: 'redirect', url: url.href };
}

/** The address a click redirect leads to, never loaded, or why it led nowhere. */
export async function followRedirectLink(link: ShopTrackingLink, options: ShopLinkResolveOptions = {}): Promise<{ destination: URL } | { reason: ShopLinkFailure }> {
  const fetcher = options.fetcher ?? fetch;
  const deadline = Date.now() + (options.timeoutMs ?? 10_000);
  const signal = () => AbortSignal.any([AbortSignal.timeout(Math.max(1, deadline - Date.now())), ...(options.signal ? [options.signal] : [])]);
  const headers = { Accept: 'text/html', ...(options.userAgent ? { 'User-Agent': options.userAgent } : {}) };
  let url = new URL(link.url);
  try {
    for (let hops = 0; clickRedirect(url); hops++) {
      // Budbee refuses its short link when a shop's mail added its own `utm_source`.
      const short = carrierShortLink(url);
      if (short) url = new URL(short.url);
      // A link worded like tracking can still redirect to unsubscribing: each address on the way is read again.
      if (unsubscribing(url)) return { reason: 'unsupported' };
      const carried = carriedDestination(url);
      if (carried) {
        url = carried;
        continue;
      }
      if (hops >= MOST_HOPS) return { reason: 'unsupported' };
      const response = await fetcher(url.href, {
        headers, signal: signal(), redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer',
      });
      await response.body?.cancel().catch(() => undefined);
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        url = new URL(location, url);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return { reason: 'unsupported' };
        continue;
      }
      // A browser's fetch hides where a redirect leads.
      if (response.type === 'opaqueredirect') return { reason: 'unsupported' };
      if (response.status === 404 || response.status === 410) return { reason: 'not_found' };
      if (response.status === 401 || response.status === 403) return { reason: 'refused' };
      if (response.status === 429) return { reason: 'rate_limited' };
      // A page in place of a redirect, as a script that redirects, is not read.
      return { reason: response.ok ? 'unsupported' : 'unavailable' };
    }
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return { reason: 'unavailable' };
  }
  return { destination: url };
}
