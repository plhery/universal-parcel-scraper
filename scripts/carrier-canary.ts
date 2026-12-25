import { constants } from 'node:crypto';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';
import catalog from '../data/catalog.json' with { type: 'json' };
const contract = { 'x-carriers': catalog };
import { writeCanaryReport } from './canary-report.mjs';
import { plainHttpFrontDoors } from './plain-http-front-doors.mjs';
import type { CarrierId } from '../generated/catalog.js';

/**
 * Automatic carriers whose front door the probe skips, and why: each was seen
 * answering networks other than the runner's, its carrier no longer runs a
 * site or refuses automated clients, or it sends a certificate only its adapter
 * trusts. The probe lists them in its summary instead of probing them.
 */
export const unreachableFrontDoors: Partial<Record<CarrierId, string>> = {
  'aaa-cooper': 'www.aaacooper.com drops connections from outside the Americas and from the runner\'s network; other networks in the United States get its home page',
  'algerie-poste': 'www.ems.dz answers only Algerian networks',
  'asyad-express': 'www.asyadexpress.om answers only Omani networks',
  azerpost: 'www.azerpost.az does not answer connections from data centres in the United States or Europe; a home network gets its tracking page',
  'cargo-expreso': 'cargoexpreso.com does not answer connections from European and American networks; the Internet Archive reaches it',
  'citymail-pk': 'CityMail\'s tracker warns clients it takes for scripts of legal action, so nothing automated opens its site',
  'correos-cuba': 'www.correos.cu answers only Cuban networks',
  cupost: 'www.cupost.co.kr does not answer connections from European and American networks; the Internet Archive reaches it',
  'dekun-logistics': 'www.dekuncn.com answers networks outside mainland China with its CDN\'s block page (HTTP 403); Chinese networks get its home page',
  'dpd-by': 'mydpd.dpd.by does not answer connections from the United States; European networks get its tracking page',
  'dpd-ru': 'mydpd.dpd.kz does not answer connections from the United States; European networks get its tracking page',
  'fiege-netherlands': 'websped-netherlands.fiege.com answers the United States with a firewall\'s block page (HTTP 500); European networks get its home page',
  'first-delivery-tn': 'www.firstdeliverygroup.com answers only Tunisian networks',
  flyking: 'www.flyking.in answers only Indian networks; others get HTTP 403',
  'iran-post': 'tracking.post.ir answers only Iranian networks',
  'jet-logistic': 'jetlogistic.kz, on rika.kz\'s server, lets Node\'s connections from the runner\'s network time out; a browser there and French, German and American networks get its home page',
  jcex: 'track.jcex.com\'s CDN refuses connections from Europe, the Americas and most of Asia',
  'jordan-post': 'Jordan Post\'s tracking servers, 212.35.69.84 and .85, answer only Jordanian networks',
  'kerry-tj': 'www.kerrytj.com answers only Taiwanese networks',
  'kyrgyz-post': 'post.kg answers only Kyrgyz networks',
  'la-poste-tunisienne': 'www.poste.tn answers only Tunisian networks',
  'kuayuan-express': 'kuayuanexpress.com.cn still sends a certificate that has expired, which its adapter trusts by its fingerprint and the probe does not',
  ltexp: 'www.ltexp.com.cn still sends a certificate that has expired, which its adapter trusts by its fingerprint and the probe does not',
  newpackets: 'newpackets.com still sends a certificate that has expired, which its adapter trusts by its fingerprint and the probe does not',
  'makati-express': 'makati-express.com answers no network, and Philippine Customs has revoked the company\'s registration',
  pakettipiste: 'pakettipisteseuranta.r2web.fi does not answer connections from the United States; European networks get its tracking page',
  'pavan-courier': 'pavancourierservice.com refuses connections from the United States and France; Indian and German networks get its tracking page',
  'pink-post': 'trackawb.izzygo.ro does not answer connections from the United States; European networks get its tracking page',
  'quick-fort': 'www.quick-fort.com still sends a certificate that has expired, which its adapter trusts by its fingerprint and the probe does not',
  'rika-express': 'rika.kz lets Node\'s connections from the runner\'s network time out; a browser there and French, German and American networks get its tracking page',
  saee: 'www.saee.sa and its sister sites answer HTTP 503 on every network, and Saee\'s apps have left the stores',
  slgtrax: 'sonic.pk drops connections from the runner\'s network and some others; European and other American networks get its tracking page',
  suhu: 'www.suhusupplychain.com still sends a certificate that has expired, which its adapter trusts by its fingerprint and the probe does not',
  't-cat': 'www.t-cat.com.tw answers only Taiwanese networks',
  tdn: 'www.tdn.es answers the United States with HTTP 503; Spanish and German networks get its tracking page',
  topest: 'www.topestexpress.com\'s CDN answers with its own certificate instead of TOPEST\'s, and HTTP 418 over plain HTTP, on European and American networks; the server behind it has no tracker',
  'tpl-rider': 'track.withrider.com answers no network, and withrider.com shows a domain host\'s placeholder page',
  'walkers-transport': 'tracking.walkers-transport.co.uk does not answer connections from the United States; British and German networks get its tracker',
  'wise-express': 'www.shwise.cn does not answer connections from the United States; Chinese and German networks get its home page',
};

function unreachableReason(carrierId: string): string | undefined {
  return (unreachableFrontDoors as Record<string, string | undefined>)[carrierId];
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_ATTEMPTS = 2;
const MAX_CONCURRENCY = 6;
const DEFAULT_RECHECKS = 2;
// Longer than the one-minute DNS answers of the CDNs seen rotating their edges.
const DEFAULT_RECHECK_PAUSE_MS = 70_000;
const ERROR_NAMES = new Set([
  'Error', 'TypeError', 'AggregateError', 'AbortError', 'TimeoutError',
  'ConnectTimeoutError', 'HeadersTimeoutError', 'BodyTimeoutError', 'SocketError',
]);
const PROBE_HEADERS = {
  // A browser's. CTL Group's server answers an Accept that names JSON with a 500.
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  // A browser names a language. WanbExpress answers Node's default `*` with a 500.
  'Accept-Language': 'en',
  // The front door is the page a reader's browser opens. Some servers
  // reset every request from a "Mozilla/5.0 (compatible; …)" client.
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36',
};
// The server sends its own certificate and leaves the rest of the chain to the
// client. A browser fetches the missing certificate; Node does not.
const INCOMPLETE_CHAIN = 'UNABLE_TO_VERIFY_LEAF_SIGNATURE';
// The server predates secure renegotiation. A browser still connects; OpenSSL 3 refuses.
const LEGACY_RENEGOTIATION = 'ERR_SSL_UNSAFE_LEGACY_RENEGOTIATION_DISABLED';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface CanaryTarget {
  carrierId: string;
  displayName: string;
  url: string;
}

/** A front door's answer: its status, and for a page sent with a success status what makes it no front door. */
export interface CanaryReply {
  status: number;
  fault?: string;
}

export interface CanaryResult {
  target: CanaryTarget;
  status: number | null;
  fault?: string;
  error?: string;
}

interface CanaryError {
  name: string;
  code?: string;
  syscall?: string;
  address?: string;
  port?: number;
  cause?: CanaryError;
  errors?: CanaryError[];
  truncated?: boolean;
}

interface CanaryAttempt {
  attempt: number;
  maxAttempts: number;
  timeoutMs: number;
  durationMs: number;
  status: number | null;
  fault?: string;
  error?: CanaryError;
}

function canaryErrorDetails(error: unknown, seen = new Set<object>()): CanaryError {
  if (!isRecord(error)) return { name: typeof error };
  if (seen.has(error) || seen.size >= 8) return { name: 'Error', truncated: true };
  seen.add(error);
  const details: CanaryError = {
    name: typeof error.name === 'string' && ERROR_NAMES.has(error.name) ? error.name : 'Error',
  };
  // Copy only bounded diagnostic fields. Messages, stacks and arbitrary properties
  // can contain full URLs, credentials or response content.
  if (typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)) {
    details.code = error.code;
  }
  if (typeof error.syscall === 'string' && /^[a-z][a-z0-9]{0,31}$/.test(error.syscall)) {
    details.syscall = error.syscall;
  }
  if (typeof error.address === 'string' && isIP(error.address)) details.address = error.address;
  if (typeof error.port === 'number' && Number.isInteger(error.port) && error.port > 0 && error.port <= 65535) {
    details.port = error.port;
  }
  if (error.cause !== undefined) details.cause = canaryErrorDetails(error.cause, seen);
  // Node may wrap the connection failures for several resolved IPs in AggregateError.
  if (Array.isArray(error.errors)) {
    details.errors = error.errors.slice(0, 8).map((item) => canaryErrorDetails(item, seen));
    if (error.errors.length > 8) details.truncated = true;
  }
  return details;
}

export function canaryHealthy(result: CanaryResult): boolean {
  // A challenge or redirect still proves the front door answers. A missing
  // page means the canary URL, and usually the lookup behind it, has moved.
  return result.status !== null && result.status < 500 && result.status !== 404 && result.status !== 410 && !result.fault;
}

// The start of a page: its title and first words, without holding a whole front page.
const PAGE_START_BYTES = 32_768;
const ERROR_PHRASE = String.raw`(?:page |file or directory )?not found|gone|(?:internal )?server error|bad gateway`
  + String.raw`|service (?:temporarily )?unavailable|gateway time-?out|invalid path|web server is down`;
// A status and its phrase, after no more than a site's or a server's name: "500 Invalid Path", "HTTP Status 404 – Not
// Found". Without the status, the phrase is the whole title: a tracker's "Shipment not found" is no error page.
const ERROR_PAGE = new RegExp(
  String.raw`^.{0,60}?\b((?:404|410|5\d\d)(?:\.\d{1,2})?[\s\p{P}]{1,5}(?:${ERROR_PHRASE}))\b|^(${ERROR_PHRASE})[\s\p{P}]*$`, 'iu',
);
// The title of a page that took over a lapsed domain: a gossip, betting or domain sale page.
const TAKEN_OVER = /吃瓜|博彩|彩票|棋牌|娱乐城|\b(?:casino|betting)\b|\bdomain (?:name )?(?:is |may be )?for sale\b/iu;
// A lapsed domain or site: the registrar's empty page, whose script opens its parking page, and the host's notice.
const PARKED_PAGE = /\blocation(?:\.href)?\s*=\s*["']\/lander\b/i;
const PARKED_REDIRECT = /^https?:\/\/wanwang\.aliyun\.com\/hosting\/expire\b/i;
const PARKED = 'a parked domain\'s page';

/**
 * What makes a page sent with a success status no front door: a server's own error page, as a gateway sends once the
 * service behind it is gone, or another site on a domain the carrier no longer holds. Read from its title and first words,
 * and a parked domain from the script that opens its parking page.
 */
export function pageFault(html: string): string | undefined {
  const words = (text: string) => text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const title = words(/<title[^>]*>([^<]{0,300})/i.exec(html)?.[1] ?? '');
  const text = words(html.replace(/<(script|style|title|noscript)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')).slice(0, 200);
  for (const start of [title, text]) {
    const match = ERROR_PAGE.exec(start);
    if (match) return `an error page: ${match[1] ?? match[2]}`;
  }
  if (PARKED_PAGE.test(html)) return PARKED;
  return TAKEN_OVER.test(title) ? 'another site\'s page' : undefined;
}

/** The start of a reply's body, or what came of it before it broke off. */
async function pageStart(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let text = '';
  try {
    for (let size = 0; size < PAGE_START_BYTES;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      text += decoder.decode(value, { stream: true });
    }
    await reader.cancel();
  } catch {
    // The status and what arrived are enough.
  }
  return text.slice(0, PAGE_START_BYTES);
}

/**
 * Automatic carriers with no live official page (`noOfficialPage`), which the probe skips: there is no page to
 * open, and the universal providers track them.
 */
export function noOfficialPageCarriers(definitions: unknown = contract['x-carriers']): string[] {
  if (!isRecord(definitions)) throw new TypeError('Carrier definitions must be an object');
  return Object.entries(definitions).filter(([, value]) => isRecord(value) && isRecord(value.tracking)
    && value.tracking.mode === 'automatic' && value.canaryUrl === undefined && value.noOfficialPage !== undefined)
    .map(([carrierId]) => carrierId);
}

export function automaticCanaryTargets(
  definitions: unknown = contract['x-carriers'],
): CanaryTarget[] {
  if (!isRecord(definitions)) throw new TypeError('Carrier definitions must be an object');
  const targets: CanaryTarget[] = [];
  for (const [carrierId, value] of Object.entries(definitions)) {
    if (!isRecord(value) || !isRecord(value.tracking) || value.tracking.mode !== 'automatic') {
      continue;
    }
    if (value.canaryUrl === undefined && Object.hasOwn(plainHttpFrontDoors, carrierId)) continue;
    if (value.canaryUrl === undefined && value.noOfficialPage !== undefined) continue;
    if (typeof value.displayName !== 'string' || typeof value.canaryUrl !== 'string') {
      throw new TypeError(`Automatic carrier ${carrierId} has no canary metadata`);
    }
    let url: URL;
    try {
      url = new URL(value.canaryUrl);
    } catch (error) {
      throw new TypeError(`Automatic carrier ${carrierId} has an unsafe canary URL`, { cause: error });
    }
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.search || url.hash) {
      throw new TypeError(`Automatic carrier ${carrierId} has an unsafe canary URL`);
    }
    targets.push({ carrierId, displayName: value.displayName, url: url.toString() });
  }
  return targets;
}

/**
 * A reply a browser reads and Node refuses: an incomplete certificate chain, a
 * server without secure renegotiation or a malformed header.
 */
function refusedByNodeOnly(error: unknown): boolean {
  const cause = isRecord(error) ? error.cause : undefined;
  return isRecord(cause) && (cause.code === INCOMPLETE_CHAIN || cause.code === LEGACY_RENEGOTIATION
    || cause.name === 'HTTPParserError');
}

/**
 * Reads the status of a front door whose reply only Node refuses. The probe
 * sends no secret and reads no body, so it can skip the chain check, accept a
 * server without secure renegotiation and parse headers loosely; any other
 * certificate fault still fails.
 */
function requestLenientCanaryStatus(url: string, timeoutMs: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const lookup = request(url, {
      headers: PROBE_HEADERS,
      rejectUnauthorized: false,
      secureOptions: constants.SSL_OP_LEGACY_SERVER_CONNECT,
      insecureHTTPParser: true,
      signal: AbortSignal.timeout(timeoutMs),
    }, (response) => {
      // Node sets the verification error's code here, not an Error.
      const fault: unknown = (response.socket as { authorizationError?: unknown }).authorizationError;
      const status = response.statusCode;
      response.destroy();
      if (status === undefined || (fault && fault !== INCOMPLETE_CHAIN)) {
        reject(Object.assign(new Error('Unreadable front door'), { code: fault }));
      } else {
        resolve(status);
      }
    });
    lookup.on('error', reject);
    lookup.end();
  });
}

export async function requestCanaryReply(url: string, timeoutMs: number): Promise<CanaryReply> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: PROBE_HEADERS,
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (!refusedByNodeOnly(error)) throw error;
    return { status: await requestLenientCanaryStatus(url, timeoutMs) };
  }
  if (response.ok) {
    const fault = pageFault(await pageStart(response));
    return { status: response.status, ...(fault ? { fault } : {}) };
  }
  try {
    await response.body?.cancel();
  } catch {
    // The HTTP status is sufficient even if the probe body cannot be cancelled.
  }
  if (PARKED_REDIRECT.test(response.headers.get('location') ?? '')) return { status: response.status, fault: PARKED };
  return { status: response.status };
}

export async function probeCanaryTarget(
  target: CanaryTarget,
  options: {
    timeoutMs?: number;
    attempts?: number;
    fetchReply?: (url: string, timeoutMs: number) => Promise<CanaryReply>;
    onAttempt?: (target: CanaryTarget, result: CanaryAttempt) => void;
  } = {},
): Promise<CanaryResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const attempts = options.attempts ?? DEFAULT_ATTEMPTS;
  const fetchReply = options.fetchReply ?? requestCanaryReply;
  if (!Number.isInteger(attempts) || attempts < 1) throw new TypeError('Canary attempts must be positive');
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError('Canary timeout must be positive');
  let status: number | null = null;
  let fault: string | undefined;
  let error: string | undefined;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const started = performance.now();
    let errorDetails: CanaryError | undefined;
    try {
      ({ status, fault } = await fetchReply(target.url, timeoutMs));
      error = undefined;
    } catch (caught) {
      status = null;
      fault = undefined;
      errorDetails = canaryErrorDetails(caught);
      error = errorDetails.name;
    }
    options.onAttempt?.(target, {
      attempt: attempt + 1,
      maxAttempts: attempts,
      timeoutMs,
      durationMs: Math.round(performance.now() - started),
      status,
      ...(fault ? { fault } : {}),
      ...(errorDetails ? { error: errorDetails } : {}),
    });
    if (status !== null && status < 500 && !fault) break;
  }
  return { target, status, ...(fault ? { fault } : {}), ...(error ? { error } : {}) };
}

export async function runCanaries(
  targets: CanaryTarget[],
  options: Parameters<typeof probeCanaryTarget>[1] = {},
): Promise<CanaryResult[]> {
  const results = new Array<CanaryResult>(targets.length);
  let cursor = 0;
  const runWorker = async () => {
    while (cursor < targets.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await probeCanaryTarget(targets[index]!, options);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(MAX_CONCURRENCY, targets.length) }, runWorker),
  );
  return results;
}

/**
 * Probes each target that got no HTTP answer again after a pause, for up to
 * `rechecks` rounds. A front door on rotating DNS can hand out an edge this
 * network cannot reach (YTO's CDN does), and an immediate retry meets the
 * same address.
 */
export async function recheckUnanswered(
  results: CanaryResult[],
  options: NonNullable<Parameters<typeof probeCanaryTarget>[1]> & { rechecks?: number; pauseMs?: number } = {},
): Promise<CanaryResult[]> {
  const { rechecks = DEFAULT_RECHECKS, pauseMs = DEFAULT_RECHECK_PAUSE_MS, ...probe } = options;
  let current = results;
  for (let round = 0; round < rechecks; round += 1) {
    const unanswered = current.filter((result) => result.status === null).map((result) => result.target);
    if (!unanswered.length) break;
    await new Promise((resolve) => { setTimeout(resolve, pauseMs); });
    const rechecked = await runCanaries(unanswered, { ...probe, attempts: 1 });
    current = current.map((result) => rechecked.find((again) => again.target === result.target) ?? result);
  }
  return current;
}

function optionValue(argv: string[], name: string, fallback: number): number {
  const index = argv.indexOf(name);
  if (index < 0) return fallback;
  const value = Number(argv[index + 1]);
  if (!Number.isFinite(value) || value <= 0) throw new TypeError(`${name} must be positive`);
  return value;
}

export async function carrierCanaryMain(argv = process.argv.slice(2)): Promise<number> {
  const timeoutMs = optionValue(argv, '--timeout', DEFAULT_TIMEOUT_MS / 1_000) * 1_000;
  const attempts = optionValue(argv, '--attempts', DEFAULT_ATTEMPTS);
  const pauseMs = optionValue(argv, '--recheck-pause', DEFAULT_RECHECK_PAUSE_MS / 1_000) * 1_000;
  console.log(`CANARY ${JSON.stringify({
    node: process.version,
    undici: process.versions.undici,
    platform: process.platform,
    arch: process.arch,
    timeoutMs,
    attempts,
    concurrency: MAX_CONCURRENCY,
  })}`);
  // Many carriers share a front door (every universal one uses the same
  // provider page), so each URL is probed once and reported for all of them.
  // A front door this network cannot reach, or one without HTTPS, is listed, not probed. A carrier with no live
  // official page has none.
  const targets = automaticCanaryTargets();
  const unreachable = targets.filter((target) => unreachableReason(target.carrierId));
  const probed = targets.filter((target) => !unreachableReason(target.carrierId));
  const carriersByUrl = new Map<string, string[]>();
  for (const target of probed) carriersByUrl.set(target.url, [...carriersByUrl.get(target.url) ?? [], target.carrierId]);
  const options = {
    timeoutMs,
    attempts,
    onAttempt: (target: CanaryTarget, result: CanaryAttempt) => {
      console.log(`ATTEMPT ${target.carrierId} ${new URL(target.url).hostname} ${JSON.stringify(result)}`);
    },
  };
  const results = await recheckUnanswered(
    await runCanaries(probed.filter((target) => carriersByUrl.get(target.url)![0] === target.carrierId), options),
    { ...options, pauseMs },
  );
  const rows: { result: 'failed' | 'unverified'; check: string; reason: string }[] = [];
  for (const result of results) {
    const carriers = carriersByUrl.get(result.target.url)!.join(',');
    const hostname = new URL(result.target.url).hostname;
    const outcome = result.status !== null ? `HTTP ${result.status}${result.fault ? `, ${result.fault}` : ''}` : result.error ?? 'unreachable';
    console.log(`${canaryHealthy(result) ? 'PASS' : 'FAIL'} ${carriers} ${hostname} ${outcome}`);
    if (!canaryHealthy(result)) rows.push({ result: 'failed', check: `${carriers} (${hostname})`, reason: outcome });
  }
  const healthy = results.length - rows.length;
  for (const target of unreachable) {
    const hostname = new URL(target.url).hostname;
    const reason = `Not probed: ${unreachableReason(target.carrierId)!}`;
    console.log(`SKIP ${target.carrierId} ${hostname} ${reason}`);
    rows.push({ result: 'unverified', check: `${target.carrierId} (${hostname})`, reason });
  }
  const plainHttp = Object.entries(plainHttpFrontDoors);
  for (const [carrierId, reason] of plainHttp) {
    console.log(`SKIP ${carrierId} no HTTPS: ${reason}`);
    rows.push({ result: 'unverified', check: carrierId, reason: `Not probed: ${reason}` });
  }
  // Carriers with no live official page are counted, not listed: nothing about them can change here.
  const noPage = noOfficialPageCarriers().length;
  console.log(`SKIP ${noPage} carriers with no live official page`);
  const totals = `${healthy}/${results.length} canary URLs reachable for ${probed.length} automatic carriers; `
    + `${unreachable.length} not probed from this network; ${plainHttp.length} without HTTPS; ${noPage} with no live official page`;
  console.log(totals);
  writeCanaryReport({ title: 'Public carrier reachability', totals, rows });
  return healthy === results.length ? 0 : 1;
}

const executable = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (import.meta.url === executable) {
  process.exitCode = await carrierCanaryMain();
}
