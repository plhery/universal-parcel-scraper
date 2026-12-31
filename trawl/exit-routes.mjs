import { createHash } from 'node:crypto';
import { keptFiles } from './kept-files.mjs';

// Sites whose pages leave through a proxy of their own. Cloudflare's check weighs the address a page is opened from:
// a site that turns the service's own address away can let another one through with the same browser and steps.
// `TRAWL_EXIT_ROUTES` names the proxies and, for each site's host, the ones its pages take, best first:
//   {"exits": {"one": "http://host:port", "two": "http://host:port"}, "hosts": {"tracking.example.com": ["one", "two"]}}
// A request that names a proxy or a session keeps its own.

/**
 * How long an exit rests for a site that turned it away, and for one that left it without an answer several times in a
 * row. Each rest without an answer since the last one is twice as long, so the exit a site lets through ends up asked first.
 */
const REFUSED_MS = 10 * 60_000, SILENT_MS = 30 * 60_000, SILENT_READS = 3, LONGEST_MS = 6 * 3600_000;
/** A second exit is only worth trying in the same read with this much of its time left. */
const RETRY_MS = 15_000;
/** An error this early, with nothing read, is the exit's unless the browser itself closed: the helpers put their own words over the browser's. */
const EARLY_MS = 5_000;
const OUTCOMES = new Set(['refused', 'unreachable']);
const HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const reportRead = fields => console.warn(JSON.stringify({ level: 'warn', event: 'exit.read', ...fields }));

const identity = url => createHash('sha256').update(url).digest('hex');
const refuse = message => { throw new Error(`TRAWL_EXIT_ROUTES: ${message}`); };
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);

/** The configured routes: each host's exits in order. A mistake stops the start, and its message never holds a proxy's address. */
export function parseExitRoutes(value) {
  if (!value?.trim()) return new Map();
  let config;
  try { config = JSON.parse(value); } catch { refuse('not valid JSON'); }
  if (!isObject(config) || !isObject(config.exits) || !isObject(config.hosts)) refuse('needs "exits" and "hosts"');
  const exits = new Map();
  for (const [name, address] of Object.entries(config.exits)) {
    if (!/^[a-z0-9-]{1,30}$/.test(name)) refuse('an exit\'s name holds lower-case letters, digits and hyphens');
    let url;
    try { url = new URL(address); } catch { refuse(`exit "${name}" is not a URL`); }
    if (!['http:', 'https:', 'socks5:'].includes(url.protocol) || !url.hostname) refuse(`exit "${name}" is not a proxy`);
    exits.set(name, { name, url: address.trim(), id: identity(address.trim()) });
  }
  return new Map(Object.entries(config.hosts).map(([host, names]) => {
    if (!HOST.test(host)) refuse('a host is a lower-case name');
    if (!Array.isArray(names) || !names.length || new Set(names).size !== names.length) refuse(`host "${host}" needs a list of exits`);
    return [host, names.map(name => exits.get(name) ?? refuse(`host "${host}" names an unknown exit`))];
  }));
}

/** What a read through an exit came to. `expects` says whether the caller waits for a reply of the page. */
export function exitOutcome(result, expects) {
  const reason = result.reason ?? '';
  if (result.status === 'blocked' || /^challenge-persisted/.test(reason)) return 'refused';
  if (result.status === 'error' && /^proxy-|proxy connection failed|NS_ERROR_[A-Z_]*PROXY|ERR_(?:PROXY|TUNNEL)_CONNECTION/i.test(reason)) return 'unreachable';
  const replies = result.capturedResponses ?? [];
  if (result.status === 'error' && !replies.length && !(result.statusCode > 0) && result.durationMs < EARLY_MS
    && !/closed|cancel|abort/i.test(reason)) return 'unreachable';
  const turnedAway = status => status === 403 || status === 429;
  // Amazon's robot check is a page with a 503, and comes and goes by address. A reply's own 503 is the site's outage.
  if (replies.length ? replies.every(reply => turnedAway(reply.status)) : turnedAway(result.statusCode) || result.statusCode === 503) return 'refused';
  if (result.status !== 'success') return 'unanswered';
  return (expects ? replies.length : replies.length || result.html || result.body?.length) ? 'answered' : 'unanswered';
}

/**
 * One site's exits, as the proxy pool the orchestrator asks: the first that is not resting, or the one whose
 * rest ends first. Every other site's reads stay out of it: an address one site refuses still serves another.
 */
class SiteExits {
  constructor(host, exits, { now, report }) {
    Object.assign(this, { host, now, report, exits: exits.map(exit => ({ ...exit, restsUntil: 0, restedAt: 0, silent: 0, rests: 0 })) });
  }
  get size() { return this.exits.length; }
  find(url) { return this.exits.find(exit => exit.url === url); }
  hasAvailable() { return this.exits.some(exit => exit.restsUntil <= this.now()); }
  next() {
    return (this.exits.find(exit => exit.restsUntil <= this.now())
      ?? this.exits.reduce((first, exit) => exit.restsUntil < first.restsUntil ? exit : first)).url;
  }
  /** The exit a stored session was made through, unless it rests: the session then gives way to a fresh page elsewhere. */
  resolve(id) { return this.exits.find(exit => exit.id === id && exit.restsUntil <= this.now())?.url; }
  /** The orchestrator's word for an exit it moves on from: most of them rest already, by the outcome noted. */
  markBad(url) {
    const exit = this.find(url);
    if (exit && exit.restsUntil <= this.now()) this.rest(exit, REFUSED_MS);
  }
  /** Reads that ran side by side count as one: a rest that began during this read is not made longer by it. */
  rest(exit, ms, took = 0) {
    const now = this.now();
    if (now - took < exit.restedAt) return;
    Object.assign(exit, { restedAt: now, restsUntil: now + Math.min(ms * 2 ** exit.rests, LONGEST_MS), silent: 0, rests: exit.rests + 1 });
  }
  /** Whether another exit should take over this read. */
  retries(result, expects, remaining) {
    return remaining >= RETRY_MS && OUTCOMES.has(exitOutcome(result, expects));
  }
  /** Notes a read's outcome, and says it in one line that names the exit, never its address. */
  note(url, result, expects) {
    const exit = this.find(url);
    if (!exit) return;
    const outcome = exitOutcome(result, expects);
    if (OUTCOMES.has(outcome)) this.rest(exit, REFUSED_MS, result.durationMs);
    else if (outcome === 'answered') Object.assign(exit, { restsUntil: 0, silent: 0, rests: 0 });
    else if (++exit.silent >= SILENT_READS) this.rest(exit, SILENT_MS, result.durationMs);
    const status = result.capturedResponses?.at(-1)?.status ?? result.statusCode;
    this.report({ host: this.host, exit: exit.name, tier: result.tier, outcome, durationMs: result.durationMs,
      status: Number.isInteger(status) && status > 0 ? status : undefined });
  }
}

/** The static files of routed pages: a proxy is paid by the byte, and every read opens an empty browser context. */
const STATIC = /^https:\/\/(?!challenges\.cloudflare\.com\/)(?![^/]+\/cdn-cgi\/)[^?#]+\.(?:m?js|css|woff2?|ttf|png|jpe?g|gif|webp|svg|ico)(?:[?#]|$)/i;

export function exitRoutes(value, { now = Date.now, report = reportRead,
  files = keptFiles({ match: STATIC, maxFiles: 2500, maxBytes: 3_000_000, maxTotal: 200_000_000 }) } = {}) {
  const sites = new Map([...parseExitRoutes(value)].map(([host, exits]) => [host, new SiteExits(host, exits, { now, report })]));
  const urls = new Set([...sites.values()].flatMap(site => site.exits.map(exit => exit.url)));
  return {
    /** The exits of a request's site, or undefined when its pages leave from the service's own address. */
    forRequest: (request, host) => request.proxy || request.sessionId ? undefined : sites.get(host),
    /** The proxy again when it is one of these exits. A helper that opens its own context then takes it as well. */
    owned: url => urls.has(url) ? url : undefined,
    files,
  };
}

const proxyOption = address => {
  const url = new URL(address);
  return { server: `${url.protocol}//${url.host}`, ...(url.username || url.password
    ? { username: decodeURIComponent(url.username), password: decodeURIComponent(url.password) } : {}) };
};
const over = (target, name, value) => new Proxy(target, { get(source, key) {
  if (key === name) return value;
  const found = Reflect.get(source, key, source);
  return typeof found === 'function' ? found.bind(source) : found;
} });

/** The browser handle a carrier's helper opens its context with: through the exit when there is one. */
export function throughExit(handle, exit) {
  if (!exit) return handle;
  const { browser } = handle;
  return over(handle, 'browser', over(browser, 'newContext',
    options => browser.newContext({ ...options, proxy: options?.proxy ?? proxyOption(exit) })));
}

const PATCHES = [
  // The site's exits stand in for the service's proxy pool in this one request.
  ['  const domain = extractDomain(req.url)\n  const explicitProxy = req.proxy\n',
    '$&  const exits = siteExits.forRequest(req, domain)\n  if (exits) deps = { ...deps, proxyPool: exits }\n'
    + '  const expectsReply = Boolean(req.captureResponses?.length)\n'],
  // A session made from the service's own address is no use where that address is turned away.
  ['    if (explicitProxy && entry.proxyId !== proxyId) return { missed: false }\n', '$&    if (exits && !entry.proxyId) return { missed: false }\n'],
  // That session opens in a browser: sent over plain HTTP first, a refusal would cost seconds and say nothing of the exit.
  ['    (session?.proxyId ? replayProxy !== undefined : !explicitProxy && !deps.proxyPool) &&\n', '    !exits &&\n$&'],
  ['      emit(crossed2 ? crossedTiming(t2, crossed2) : t2)\n', '      if (sessionProxy) exits?.note(sessionProxy, t2, expectsReply)\n$&'],
  ['        const pool = deps.proxyPool\n        if (t3.status !== "blocked" || callerProxy',
    '        if (proxy3) exits?.note(proxy3, t3, expectsReply)\n        const pool = deps.proxyPool\n'
    + '        if (!(exits ? exits.retries(t3, expectsReply, budget.remaining()) : t3.status === "blocked") || callerProxy'],
];

/** Patches the orchestrator, and stops when the code it changes has moved. */
export function routeExits(source) {
  return 'import { siteExits } from "./utils/exit-routes.mjs"\n' + PATCHES.reduce((text, [needle, change]) => {
    if (text.split(needle).length !== 2) throw new Error('TRAWL orchestrator changed: review the exit routes');
    return text.replace(needle, change);
  }, source);
}

export const siteExits = exitRoutes(process.env.TRAWL_EXIT_ROUTES);
