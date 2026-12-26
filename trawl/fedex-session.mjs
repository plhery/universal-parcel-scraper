// Keep a verified FedEx browser context on its original pooled browser. Moving
// its cookies to another context/browser did not preserve API acceptance.
const PAGE = 'https://www.fedex.com/fedextrack/';
const API = 'https://api.fedex.com/track/v2/shipments';
const MAX_BODY = 2_000_000;
const MAX_REPLIES = 20;

// The browser tier succeeds even when its captured tracking API returns 403.
// Its ordinary failure log cannot describe these refusals. Keep this separate
// from the reply, and log only fixed labels, counts and elapsed times. Phase
// offsets count from the lookup's start; a phase that was not reached is null.
const reportRefusal = fields => console.warn(JSON.stringify({ level: 'warn', event: 'fedex.api-refusal', ...fields }));
const reportSessionEnd = fields => console.warn(JSON.stringify({ level: 'warn', event: 'fedex.session-end', ...fields }));
const reportHold = fields => console.warn(JSON.stringify({ level: 'warn', event: 'fedex.browser-hold', ...fields }));
// A context opened for a lookup, and the first lookup the edge accepts in it, with that
// lookup's phase offsets: what passing the edge's check costs on a new context.
const reportSession = fields => console.warn(JSON.stringify({ level: 'warn', event: 'fedex.session', ...fields }));

// TRAWL replaces a browser after BROWSER_RECYCLE_AFTER_CONTEXTS new contexts, which
// ends the verified FedEx session it holds; a new session is usually refused. While
// that session keeps working, its browser is held past the count, within these
// limits counted from the moment the pool first asked to replace it: the lookups the
// browser serves (FedEx's own and other carriers' new contexts) and the hold's age.
export const FEDEX_HOLD_MAX_LOOKUPS = 120;
export const FEDEX_HOLD_MAX_AGE_MS = 60 * 60_000;
// The container's working set as a share of its memory limit, as TRAWL's pool reads
// them from the cgroup, above which a browser is not held. Firefox's per-browser
// memory has no cheap reading; without a readable limit, no browser is held.
export const FEDEX_HOLD_MAX_MEMORY_SHARE = 0.7;
// TRAWL's pool replaces a browser that ends a lease while the working set is above 85% of the limit. A replacement
// starts beside the browser it replaces and adds to that memory, so the next lease to end met the same reading and its
// browser went too: every verified session was lost within seconds. The last browser with one stays, up to this share.
export const FEDEX_SPARE_MAX_MEMORY_SHARE = 0.95;

function memoryShare(memoryUsage) {
  let memory;
  try { memory = memoryUsage?.(); } catch { return null; }
  const used = memory?.workingSetBytes ?? memory?.currentBytes, limit = memory?.limitBytes;
  return Number.isFinite(used) && used >= 0 && Number.isFinite(limit) && limit > 0 ? used / limit : null;
}

// The edge accepted the call for this number and FedEx answered that it holds no
// tracking. The session is as cleared as after a tracked reply, so it is kept.
const ACCEPTED_WITHOUT_TRACKING = new Set(['no_tracking', 'empty_result']);

const slot = id => Number.isSafeInteger(id) && id >= 0 && id < 1024 ? id : undefined;

// Classify an unverified reply without retaining its content or identifying its parcel.
function discardedReply(entries, number) {
  const last = entries.at(-1);
  if (!last || last.status === 0) return 'request_failed';
  if ([401, 403].includes(last.status)) return 'api_denied';
  if (last.status !== 200) return 'api_error';
  if (last.truncated || last.error || !last.body) return 'unreadable';
  try {
    const output = JSON.parse(last.body)?.output;
    const packages = output?.packages;
    if (!Array.isArray(packages)) return 'unreadable';
    const matches = packages.filter(item => item?.trackingNbr === number);
    if (packages.length && matches.length !== 1) return 'identity';
    const errors = [...(Array.isArray(output.errorList) ? output.errorList : []),
      ...(Array.isArray(matches[0]?.errorList) ? matches[0].errorList : [])];
    const codes = errors.map(error => String(error?.code ?? error?.errorCode ?? '').slice(0, 80)).join(' ');
    if (/AUTHORIZ|AUTHENTICAT/i.test(codes)) return 'verification_required';
    if (/TRACKINGNUMBER|NOTFOUND|NO TRACKING/i.test(codes)) return 'no_tracking';
    if (!packages.length) return 'empty_result';
    return 'missing_status';
  } catch { return 'unreadable'; }
}

export function fedexSessionNumber(url, capture = {}) {
  let page;
  try { page = new URL(url); } catch { return null; }
  if (page.origin !== 'https://www.fedex.com'
    || !['/fedextrack/', '/wtrk/track/'].includes(page.pathname)
    || capture.captureResponses?.length !== 1 || capture.captureResponses[0] !== API) return null;
  const numbers = page.searchParams.getAll('trknbr');
  return numbers.length === 1 && /^(\d{12}|\d{15}|\d{20})$/.test(numbers[0]) ? numbers[0] : null;
}

async function bounded(promise, ms, message) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), Math.max(0, ms));
    })]);
  } finally { clearTimeout(timer); }
}

// The edge refuses a new session far more often than a kept one, and kept sessions
// stayed accepted through 40-minute idles at 160 minutes old. A kept session it refuses
// costs one read, as a new one does, so a working session is kept for a long time.
export const FEDEX_SESSION_IDLE_MS = 2 * 60 * 60_000;
export const FEDEX_SESSION_MAX_AGE_MS = 8 * 60 * 60_000;
// How long the tracking page may take to load. A new session the edge accepts loads it in about four seconds, 97 in 100
// within fifteen, and the adapter's next step answers a lookup whose page did not load, so a new session waits no
// longer; a kept one is worth the wait.
export const FEDEX_PAGE_MS = 25_000;
export const FEDEX_NEW_PAGE_MS = 15_000;
// The edge accepts about one new session in five while it works, and in spells of hours it refuses them all: forty
// exits were refused for hours. Each refused context costs a page load through the proxy and its caller thirteen
// seconds or more, while the adapter's next step answers a lookup turned away at once in half that. So past six in a
// row with none accepted, one new session is tried per wait, which doubles to the longest with each further refusal;
// lookups in between are turned away at once, and the first acceptance ends it. Chance alone gives such a run about one
// time in four (0.8 ** 6), so the first waits are short; a spell lasts hours, and each try can set a gateway aside for
// hours more, so the longest is long.
export const FEDEX_PACE_AFTER = 6;
export const FEDEX_PACE_MS = 30_000;
export const FEDEX_PACE_MAX_MS = 30 * 60_000;
// FedEx's page sometimes loops for ever in its browser's page process, which every later page of that browser shares:
// none of them loads, through any gateway, while the other browser's do. Only a new browser ends it. Slow gateways gave
// runs of five such pages that ended by themselves.
export const FEDEX_STUCK_AFTER = 6;
const gatewayPosition = value => Number.isSafeInteger(value) && value >= 1 && value <= 1024 ? value : undefined;
// The session's gateway for a report, where one is known: by its position, never its address or login.
const named = session => session.gateway === undefined ? {} : { gateway: session.gateway };

export class FedExSessions {
  #sessions = new WeakMap();
  #activity = new WeakMap();
  #holds = new WeakMap();
  // Browsers memory pressure has left alone, each reported once.
  #spared = new WeakSet();
  // Across browsers: new contexts that ended without an accepted lookup since one was last accepted.
  #unaccepted = 0;
  #acceptedAt;
  // While new sessions are paced: when the next one may start, and the lookups turned away since the last one.
  #nextNewAt = 0;
  #turnedAway = 0;
  constructor({ idleMs = FEDEX_SESSION_IDLE_MS, maxAgeMs = FEDEX_SESSION_MAX_AGE_MS, closeMs = 3_000,
    settleMs = 250, incompleteSettleMs = 1_000, onRefusal = reportRefusal, onSessionEnd = reportSessionEnd,
    holdMaxLookups = FEDEX_HOLD_MAX_LOOKUPS, holdMaxAgeMs = FEDEX_HOLD_MAX_AGE_MS,
    holdMaxMemoryShare = FEDEX_HOLD_MAX_MEMORY_SHARE, spareMaxMemoryShare = FEDEX_SPARE_MAX_MEMORY_SHARE,
    onHold = reportHold, onSession = reportSession,
    paceAfter = Infinity, paceMs = FEDEX_PACE_MS, paceMaxMs = FEDEX_PACE_MAX_MS, onGatewayScore = () => {},
    stuckAfter = Infinity } = {}) {
    this.idleMs = idleMs;
    this.maxAgeMs = maxAgeMs;
    this.closeMs = closeMs;
    this.settleMs = settleMs;
    this.incompleteSettleMs = incompleteSettleMs;
    this.onRefusal = onRefusal;
    this.onSessionEnd = onSessionEnd;
    this.holdMaxLookups = holdMaxLookups;
    this.holdMaxAgeMs = holdMaxAgeMs;
    this.holdMaxMemoryShare = holdMaxMemoryShare;
    this.spareMaxMemoryShare = spareMaxMemoryShare;
    this.onHold = onHold;
    this.onSession = onSession;
    // Off unless the caller sets the run of refusals that starts it, as the retry worker does (`pace`).
    this.paceAfter = paceAfter;
    this.paceMs = paceMs;
    this.paceMaxMs = paceMaxMs;
    // Off unless the caller scores its gateways, as the retry worker does (`scoreGateways`).
    this.onGatewayScore = onGatewayScore;
    // Off unless the caller has browsers of its own for FedEx, as the retry worker does (`replaceStuck`).
    this.stuckAfter = stuckAfter;
  }

  /** Paces new sessions after `after` in a row ended unaccepted; Infinity turns it off. */
  pace(after) { this.paceAfter = Number.isSafeInteger(after) && after > 0 ? after : Infinity; }

  /** Asks for a new browser once `after` lookups in a row could not load the page in one; Infinity turns it off. */
  replaceStuck(after) { this.stuckAfter = Number.isSafeInteger(after) && after > 0 ? after : Infinity; }

  /** The new contexts, across browsers, that ended without an accepted lookup since one was last accepted. */
  get unaccepted() { return this.#unaccepted; }

  /**
   * Carries on the run of refusals counted by the worker this one replaces. The next new session may start at once;
   * past `paceAfter`, the one after it waits as long as it would have there.
   */
  resume(unaccepted) {
    if (Number.isSafeInteger(unaccepted) && unaccepted > this.#unaccepted) this.#unaccepted = unaccepted;
  }

  /** Gives `score` the gateway position of each new context whose first lookup FedEx's edge accepted or refused. */
  scoreGateways(score) { this.onGatewayScore = typeof score === 'function' ? score : () => {}; }

  #scoreGateway(session, accepted) {
    if (session.gateway === undefined) return;
    try { this.onGatewayScore({ gateway: session.gateway, accepted }); } catch { /* Scoring must not change tracking. */ }
  }

  // Whether a new session must wait: the pool is refused altogether and the last one tried is too recent.
  #paced() { return this.#unaccepted >= this.paceAfter && Date.now() < this.#nextNewAt; }

  #reportSession(fields) {
    try { this.onSession({ host: 'api.fedex.com', ...fields }); }
    catch { /* Diagnostics must not change tracking or cleanup. */ }
  }

  #working(session) {
    if (session.disposed || Date.now() - session.created >= this.maxAgeMs || session.page?.isClosed?.() !== false) return false;
    // A lookup in progress clears `verified` until its reply; until then the previous lookup decides.
    return session.busy ? session.lastVerifiedAt !== undefined : session.verified;
  }

  #reportHold(fields) {
    try { this.onHold({ host: 'api.fedex.com', ...fields }); }
    catch { /* Diagnostics must never change the pool's decision. */ }
  }

  // Lookups since the hold began: FedEx's on its session and other carriers' new contexts.
  #heldLookups(hold) {
    return Math.max(0, hold.contextsNow - hold.contexts) + Math.max(0, hold.session.lookups - hold.sessionLookups);
  }

  #endHold(hold, reason, share) {
    hold.ended = true;
    this.#reportHold({ state: 'ended', reason, browser: hold.browserId, heldMs: Math.max(0, Date.now() - hold.since),
      lookups: this.#heldLookups(hold), contexts: hold.contextsNow, sessionLookups: hold.session.lookups,
      sessionAgeMs: Math.max(0, Date.now() - hold.session.created),
      memoryPercent: share === undefined || share === null ? null : Math.round(share * 100) });
    return false;
  }

  /**
   * Whether the pool keeps a browser past its recycle count. The pool asks only before
   * a recycle; recovery replacements and memory pressure never ask. A browser
   * is held at most once, by the verified session that started its hold, so the
   * limits bound the browser, not each session on it.
   */
  holds(entry, memoryUsage) {
    try {
      const browser = entry?.browser;
      if (!browser) return false;
      let hold = this.#holds.get(browser);
      if (hold?.ended) return false;
      const session = this.#sessions.get(browser);
      const contexts = Number.isSafeInteger(entry.temporaryContextUses) ? entry.temporaryContextUses : 0;
      if (hold) hold.contextsNow = contexts;
      if (!session || !this.#working(session) || (hold && hold.session !== session)) {
        return hold ? this.#endHold(hold, 'session_end') : false;
      }
      if (hold && this.#heldLookups(hold) >= this.holdMaxLookups) return this.#endHold(hold, 'lookups');
      if (hold && Date.now() - hold.since >= this.holdMaxAgeMs) return this.#endHold(hold, 'age');
      const share = memoryShare(memoryUsage);
      const memory = share === null ? 'memory_unknown' : share > this.holdMaxMemoryShare ? 'memory' : null;
      if (memory && hold) return this.#endHold(hold, memory, share);
      if (memory) {
        this.#holds.set(browser, { ended: true });
        this.#reportHold({ state: 'declined', reason: memory, browser: slot(entry.id), contexts,
          sessionLookups: session.lookups, sessionAgeMs: Math.max(0, Date.now() - session.created),
          memoryPercent: share === null ? null : Math.round(share * 100) });
        return false;
      }
      if (!hold) {
        hold = { session, since: Date.now(), contexts, contextsNow: contexts, sessionLookups: session.lookups,
          browserId: slot(entry.id), ended: false };
        this.#holds.set(browser, hold);
        this.#reportHold({ state: 'held', browser: hold.browserId, contexts, sessionLookups: session.lookups,
          sessionAgeMs: Math.max(0, Date.now() - session.created), memoryPercent: Math.round(share * 100) });
      }
      return true;
    } catch { return false; }
  }

  /**
   * Whether memory pressure leaves `entry`'s browser alone: it holds a verified FedEx session, and the pool is
   * `replacing` another browser or none of the other `entries` holds one and stays. A later lease asks again, so the
   * browser goes once another holds a session, or above `spareMaxMemoryShare` of the limit.
   */
  spares(entry, entries, replacing, memory) {
    try {
      if (!this.verified(entry?.browser)) return false;
      const share = memoryShare(() => memory);
      if (share === null || share > this.spareMaxMemoryShare) return false;
      if (!replacing && entries.some(other => other !== entry && !other.replacementRequested && !other.restarting
        && this.verified(other.browser))) return false;
      if (!this.#spared.has(entry.browser)) {
        this.#spared.add(entry.browser);
        this.#reportHold({ state: 'spared', reason: 'memory', browser: slot(entry.id), memoryPercent: Math.round(share * 100) });
      }
      return true;
    } catch { return false; }
  }

  /** Whether the browser holds a verified FedEx session, which its replacement would end. */
  verifiedOn(browser) {
    const session = browser && this.#sessions.get(browser);
    return !!session?.verified && !session.disposed;
  }

  preferred(entries, domain) {
    if (domain !== 'www.fedex.com' || !entries.length) return undefined;
    const lastUsed = entry => this.#activity.get(entry.browser)?.at ?? 0;
    const ready = entries.filter(entry => {
      const session = this.#sessions.get(entry.browser);
      return session?.verified && !session.disposed && !session.page.isClosed()
        && Date.now() - session.created < this.maxAgeMs;
    });
    // Verified browsers take turns, the one used least recently first, so none idles out and a refusal on one
    // leaves another for the adapter's next read. The pool otherwise sticks to the first browser that visited a
    // domain, including rejected attempts; a later lookup may try another available browser instead.
    return (ready.length ? ready : entries).reduce((best, entry) => lastUsed(entry) < lastUsed(best) ? entry : best);
  }

  async #discard(browser, session, replace, reason) {
    if (session.disposed) return;
    session.disposed = true;
    if (session.lastVerifiedAt === undefined) this.#unaccepted++;
    try {
      this.onSessionEnd({ host: 'api.fedex.com', browser: session.browserId, ...named(session), reason,
        sessionAgeMs: Math.max(0, Date.now() - session.created), lookups: session.lookups,
        digits: session.digits, hadVerifiedLookup: session.lastVerifiedAt !== undefined,
        idleMs: session.lastLookupAt === undefined ? null : Math.max(0, Date.now() - session.lastLookupAt),
        sinceVerifiedMs: session.lastVerifiedAt === undefined ? null : Math.max(0, Date.now() - session.lastVerifiedAt) });
    } catch { /* Diagnostics must never prevent session disposal. */ }
    const hold = this.#holds.get(browser);
    if (hold?.session === session && !hold.ended) this.#endHold(hold, 'session_end');
    clearTimeout(session.timer);
    browser.off('disconnected', session.disconnected);
    if (this.#sessions.get(browser) === session) this.#sessions.delete(browser);
    if (!session.context) {
      if (browser.isConnected?.() !== false) replace?.('FedEx session setup did not finish');
      return;
    }
    try { await bounded(session.context.close(), this.closeMs, 'FedEx session cleanup timed out'); }
    catch { replace?.('FedEx session cleanup failed'); }
  }

  #retain(browser, session, replace) {
    const left = Math.min(this.idleMs, this.maxAgeMs - (Date.now() - session.created));
    session.timer = setTimeout(() => {
      void this.#discard(browser, session, replace, Date.now() - session.created >= this.maxAgeMs ? 'max_age' : 'idle');
    }, Math.max(0, left));
    session.timer.unref?.();
  }

  /** Whether `browser` holds a FedEx session that FedEx accepted on its last lookup and that is still kept. */
  verified(browser) {
    const session = this.#sessions.get(browser);
    return Boolean(session && this.#working(session));
  }

  // `gateway` gives the position, from 1, of the proxy gateway the browser's newest context took, for the reports.
  async run({ url, handle, tier, maxTimeout, capture, installPolicy, gateway }) {
    const number = fedexSessionNumber(url, capture);
    if (!number) return undefined;
    const started = Date.now(), browser = handle.browser;
    const failure = reason => ({ tier, status: 'error', reason, durationMs: Date.now() - started });
    if (!Number.isFinite(maxTimeout) || maxTimeout < 1) return failure('FedEx lookup budget exhausted');
    let session = this.#sessions.get(browser);
    // The pool serializes leases; this also protects against accidental direct
    // callers sharing a browser while one lookup is still in flight.
    if (session?.busy) return failure('FedEx browser session is busy');
    const kept = session && Date.now() - session.created < this.maxAgeMs && !session.page.isClosed();
    if (!kept && this.#paced()) {
      this.#turnedAway++;
      return { ...failure('FedEx new sessions are paced'), paced: true };
    }
    const previous = this.#activity.get(browser);
    const activity = { at: started, lookups: (previous?.lookups ?? 0) + 1, successAt: previous?.successAt,
      unloaded: previous?.unloaded ?? 0 };
    this.#activity.set(browser, activity);
    if (session && (Date.now() - session.created >= this.maxAgeMs || session.page.isClosed())) {
      await this.#discard(browser, session, handle.requestBrowserReplacement,
        Date.now() - session.created >= this.maxAgeMs ? 'max_age' : 'page_closed');
      session = undefined;
    }
    // `verified`: the edge accepted this session's last lookup with a readable reply
    // for its number, with tracking or with FedEx's answer that it has none.
    const reused = Boolean(session?.verified);
    if (!session) {
      session = { created: Date.now(), busy: true, verified: false, disposed: false, lookups: 0,
        browserId: Number.isSafeInteger(handle.id) && handle.id >= 0 && handle.id < 1024 ? handle.id : undefined };
      session.disconnected = () => { void this.#discard(browser, session, handle.requestBrowserReplacement, 'browser_disconnected'); };
      this.#sessions.set(browser, session);
      browser.once('disconnected', session.disconnected);
      const over = this.#unaccepted - this.paceAfter;
      if (over >= 0) this.#nextNewAt = started + Math.min(this.paceMaxMs, this.paceMs * 2 ** Math.min(over, 16));
      this.#reportSession({ state: 'created', browser: session.browserId, browserLookups: activity.lookups,
        idleMs: previous ? Math.max(0, started - previous.at) : null,
        sinceSuccessMs: activity.successAt === undefined ? null : Math.max(0, started - activity.successAt),
        unaccepted: this.#unaccepted, ...(over >= 0 ? { turnedAway: this.#turnedAway } : {}) });
      this.#turnedAway = 0;
    }
    clearTimeout(session.timer);
    session.busy = true;
    session.lookups++;
    session.lastLookupAt = started;
    session.digits = number.length;
    const marks = {};
    try {
      // A refused context is not submitted again: resubmissions in it, at once or ten
      // seconds later, were refused too. The adapter's next read starts a new context.
      const result = await bounded(this.#lookup({ number, session, browser, started, maxTimeout, capture, installPolicy, marks,
        replace: handle.requestBrowserReplacement, onCreated: () => {
          try { session.gateway = gatewayPosition(gateway?.()); } catch { /* Diagnostics must not change tracking. */ }
          handle.noteTemporaryContext?.();
        } }),
        Math.max(0, maxTimeout - (Date.now() - started)), 'FedEx lookup budget exhausted');
      // Kept like a tracked reply: no stored reply is reused, and every lookup submits
      // and captures its own request. Refusals, identity mismatches, unreadable replies
      // and failures still end the session.
      const ending = session.verified ? null : discardedReply(result.capturedResponses, number);
      if (ACCEPTED_WITHOUT_TRACKING.has(ending)) session.verified = true;
      if (session.verified && session.lastVerifiedAt === undefined) {
        // A context's first lookup decides it: one the edge refuses is discarded.
        this.#reportSession({ state: 'accepted', browser: session.browserId, ...named(session), unaccepted: this.#unaccepted,
          sinceAcceptedMs: this.#acceptedAt === undefined ? null : Math.max(0, Date.now() - this.#acceptedAt),
          pageMs: marks.pageMs ?? null, formMs: marks.formMs ?? null, submitMs: marks.submitMs ?? null,
          replyMs: marks.replyMs ?? null, durationMs: Math.max(0, Date.now() - started),
          ...(result.capturedResponses.length > 1 ? { responses: result.capturedResponses.length } : {}) });
        this.#unaccepted = 0;
        this.#acceptedAt = Date.now();
        this.#scoreGateway(session, true);
      }
      if (session.verified) session.lastVerifiedAt = activity.successAt = Date.now();
      const rejected = result.capturedResponses.find(entry => [401, 403].includes(entry.status));
      if (rejected) {
        try {
          this.onRefusal({ host: 'api.fedex.com', tier: [2, 3, 4].includes(tier) ? tier : undefined,
            browser: Number.isSafeInteger(handle.id) && handle.id >= 0 && handle.id < 1024 ? handle.id : undefined,
            ...named(session), statusCode: rejected.status, cause: rejected.error === 'fedex-edge-denial' ? 'edge' : 'api',
            session: reused ? 'reused' : 'new', sessionAgeMs: Math.max(0, started - session.created),
            idleMs: previous ? Math.max(0, started - previous.at) : null, browserLookups: activity.lookups,
            sinceSuccessMs: activity.successAt === undefined ? null : Math.max(0, started - activity.successAt),
            consent: marks.consent ?? null, menu: marks.menu ?? null, pageMs: marks.pageMs ?? null, formMs: marks.formMs ?? null,
            submitMs: marks.submitMs ?? null, replyMs: marks.replyMs ?? null, durationMs: Math.max(0, Date.now() - started),
            ...(result.capturedResponses.length > 1 ? { responses: result.capturedResponses.length, recovered: session.verified } : {}) });
        } catch { /* Diagnostics must not change tracking or cleanup. */ }
      }
      // A new context the edge itself refused counts against its gateway; FedEx's API refusing the call does not.
      if (rejected?.error === 'fedex-edge-denial' && !reused && !session.verified) this.#scoreGateway(session, false);
      if (!session.verified) await this.#discard(browser, session, handle.requestBrowserReplacement, ending);
      return { tier, status: 'success', statusCode: 200, durationMs: Date.now() - started,
        effectiveUrl: url, ...result, cookies: [], reason: reused ? 'fedex-session-reused' : 'fedex-session-new' };
    } catch {
      // Selector and navigation errors can include the number; do not include
      // those raw messages in shared browser-service diagnostics.
      await this.#discard(browser, session, handle.requestBrowserReplacement, 'lookup_failed');
      if (marks.pageMs === undefined && ++activity.unloaded >= this.stuckAfter) {
        activity.unloaded = 0;
        handle.requestBrowserReplacement?.('FedEx page no longer loads');
      }
      return failure('FedEx browser session could not complete tracking');
    } finally {
      if (marks.pageMs !== undefined) activity.unloaded = 0;
      session.busy = false;
      if (session.verified && !session.disposed) this.#retain(browser, session, handle.requestBrowserReplacement);
    }
  }

  async #lookup({ number, session, browser, started, maxTimeout, capture, installPolicy, marks, replace, onCreated }) {
    const mark = name => { marks[name] = Math.max(0, Date.now() - started); };
    const timeout = (cap = 15_000) => {
      const remaining = maxTimeout - (Date.now() - started);
      if (remaining <= 0 || session.disposed) throw new Error('FedEx lookup budget exhausted');
      return Math.min(cap, remaining);
    };
    if (!session.context) {
      const context = await browser.newContext();
      if (session.disposed) {
        void bounded(context.close(), this.closeMs, 'FedEx late context cleanup timed out')
          .catch(() => { replace?.('FedEx late session cleanup failed'); });
        throw new Error('FedEx lookup ended during browser setup');
      }
      session.context = context;
      onCreated?.();
      session.page = await context.newPage();
      await installPolicy?.(session.page);
    }
    const page = session.page;
    // Begin each lookup at the blank form while preserving the context. The
    // result-page form can ignore submissions or retain the previous route.
    session.verified = false;
    let submitted = false, wake, lastActivity = Date.now();
    const requests = new Set();
    const responded = new WeakSet();
    const replies = [];
    const changed = () => { lastActivity = Date.now(); wake?.(); };
    const waitForChange = async ms => {
      let timer, resolve;
      try {
        await new Promise(done => { resolve = done; wake = done; timer = setTimeout(done, Math.max(1, ms)); });
      } finally {
        clearTimeout(timer);
        if (wake === resolve) wake = undefined;
      }
    };
    const matches = request => {
      if (!submitted || request.url() !== API || request.method() !== 'POST') return false;
      try {
        const info = request.postDataJSON()?.trackingInfo;
        return info?.length === 1 && info[0]?.trackNumberInfo?.trackingNumber === number;
      } catch { return false; }
    };
    const observed = (request, response) => {
      if (!requests.has(request) || responded.has(request)) return;
      responded.add(request);
      if (marks.replyMs === undefined) mark('replyMs');
      replies.push(response);
      if (replies.length > MAX_REPLIES) replies.shift();
      changed();
    };
    const onResponse = response => observed(response.request(), response);
    const onFailure = request => observed(request, null);
    const onRequest = request => {
      if (!matches(request)) return;
      requests.add(request);
      if (requests.size > MAX_REPLIES) requests.delete(requests.values().next().value);
      changed();
    };
    page.on('response', onResponse);
    page.on('requestfailed', onFailure);
    page.on('request', onRequest);
    try {
      await page.goto(PAGE, { waitUntil: 'domcontentloaded',
        timeout: timeout(session.lastVerifiedAt === undefined ? FEDEX_NEW_PAGE_MS : FEDEX_PAGE_MS) });
      mark('pageMs');
      const consent = page.getByRole('button', { name: 'REJECT OPTIONAL COOKIES', exact: true });
      marks.consent = 'absent';
      // The banner comes with a context's first pages, if at all. A kept session's page takes the
      // click when the banner is there, and does not wait four seconds for one that is not.
      if (session.lastVerifiedAt === undefined || await consent.isVisible()) {
        try { await consent.click({ timeout: timeout(4_000) }); marks.consent = 'clicked'; }
        catch { timeout(); }
      }
      const another = page.getByRole('button', { name: 'Track Another Shipment', exact: true });
      const input = page.locator('input[id^="tracking_number_"]').first();
      try { await another.click({ timeout: timeout(5_000) }); marks.menu = 'clicked'; }
      catch {
        timeout();
        // Camoufox mouse movement can stall. Only invoke the menu handler if
        // its form did not already open; a second toggle would close it.
        marks.menu = 'open';
        if (!await input.isVisible()) {
          await another.evaluate(element => element.click(), undefined, { timeout: timeout() });
          marks.menu = 'handler';
        }
      }
      await input.fill(number, { timeout: timeout() });
      if (await input.inputValue({ timeout: timeout() }) !== number) throw new Error('FedEx input changed');
      mark('formMs');
      submitted = true;
      const submit = page.getByRole('button', { name: /^track$/i, exact: true });
      try { await submit.click({ timeout: timeout(5_000) }); }
      catch {
        timeout();
        // A click can dispatch the request before its automation action times
        // out. Never submit twice when that request is already in flight.
        if (!requests.size) await submit.evaluate(element => { if (!element.disabled) element.click(); }, undefined, { timeout: timeout() });
      }
      mark('submitMs');
      // Keep the bounded response sequence, including automatic verification retries.
      // A summary without scans gets a little longer to receive the history. A
      // refusal gets the short quiet period, since the page does not repeat the
      // call after one; a repeated call it has already sent is still awaited.
      // Neither a refusal nor an unreadable final reply can disappear behind an
      // older success.
      const entries = [];
      const deadline = started + maxTimeout - Math.min(250, maxTimeout / 50);
      let rich = false, refused = false;
      while (Date.now() < deadline) {
        if (!replies.length) {
          const pending = [...requests].some(request => !responded.has(request));
          const quiet = Math.min(capture.settleTimeout ?? Infinity, rich || refused ? this.settleMs : this.incompleteSettleMs);
          const left = entries.length && !pending ? quiet - (Date.now() - lastActivity) : deadline - Date.now();
          if (left <= 0) break;
          await waitForChange(Math.min(left, deadline - Date.now()));
          continue;
        }
        const response = replies.shift();
        session.verified = false;
        rich = refused = false;
        if (!response) {
          entries.push({ url: API, status: 0, body: null, headers: {}, truncated: false,
            base64Encoded: false, error: 'fedex-tracking-request-failed' });
          continue;
        }
        const headers = response.headers();
        const retainedHeaders = {};
        for (const name of ['content-type', 'server', 'retry-after']) {
          if (headers[name]) retainedHeaders[name] = headers[name].slice(0, 100);
        }
        const entry = { url: API, status: response.status(), body: null, truncated: false, base64Encoded: false,
          headers: retainedHeaders };
        if (typeof response.serverAddr === 'function') {
          try {
            const peer = await bounded(response.serverAddr(), timeout(500), 'FedEx peer observation timed out');
            if (peer?.ipAddress) retainedHeaders['x-trawl-network-family'] = peer.ipAddress.includes(':') ? 'IPv6' : 'IPv4';
          } catch { /* Missing network diagnostics never change the original lookup. */ }
        }
        if ([401, 403].includes(entry.status)) {
          refused = true;
          entry.error = /akamai/i.test(retainedHeaders.server ?? '')
            && /text\/html/i.test(retainedHeaders['content-type'] ?? '')
            ? 'fedex-edge-denial' : 'fedex-browser-request-rejected';
        }
        if (entry.status === 200) {
          const length = Number(headers['content-length'] ?? 0);
          if (!String(headers['content-type'] ?? '').includes('application/json')
            || !Number.isSafeInteger(length) || length < 0 || length > MAX_BODY) {
            entry.error = 'unsupported or oversized tracking response';
          } else {
            let body;
            try { body = await bounded(response.body(), Math.max(1, Math.min(timeout(5_000), deadline - Date.now())), 'FedEx response read timed out'); }
            catch { entry.truncated = true; entry.error = 'tracking response could not be read'; }
            if (body && body.length > MAX_BODY) { entry.truncated = true; entry.error = 'tracking response budget exceeded'; }
            else if (body) {
              entry.body = body.toString('utf8');
              try {
                const packages = JSON.parse(entry.body)?.output?.packages;
                const matches = Array.isArray(packages) ? packages.filter(p => p?.trackingNbr === number) : [];
                const errors = matches[0]?.errorList ?? [];
                const placeholder = Array.isArray(errors) && errors.some(error => /TRACKINGNUMBER|NOTFOUND|NO TRACKING|AUTHORIZ|AUTHENTICAT/i.test(error?.code ?? error?.errorCode ?? ''));
                session.verified = matches.length === 1 && Boolean(matches[0].keyStatus || matches[0].keyStatusCD
                  || (Array.isArray(matches[0].scanEventList) && matches[0].scanEventList.length)) && !placeholder;
                rich = session.verified && Array.isArray(matches[0].scanEventList) && matches[0].scanEventList.length > 0;
              } catch { entry.error = 'tracking response could not be read'; }
            }
          }
        }
        entries.push(entry);
        lastActivity = Date.now();
        if (entries.length > MAX_REPLIES) entries.shift();
        let bytes = 0;
        for (const kept of entries.slice().reverse()) {
          bytes += Buffer.byteLength(kept.body ?? '');
          if (bytes > 2 * MAX_BODY && kept.body !== null) {
            kept.body = null; kept.truncated = true; kept.error = 'tracking sequence budget exceeded';
          }
        }
      }
      if (!entries.length) throw new Error('FedEx tracking response missing');
      if (replies.length || [...requests].some(request => !responded.has(request))) {
        session.verified = false;
        entries.push({ url: API, status: 0, body: null, headers: {}, truncated: false,
          base64Encoded: false, error: 'fedex-tracking-request-failed' });
      }
      // Responses are never cached. Retaining this context retains only the
      // browser session; every lookup submits and captures its own request.
      const html = await bounded(page.content(), timeout(3_000), 'FedEx page read timed out');
      return { html, capturedResponses: entries.slice(-MAX_REPLIES) };
    } finally {
      page.off('response', onResponse);
      page.off('requestfailed', onFailure);
      page.off('request', onRequest);
    }
  }
}

export const fedexSessions = new FedExSessions();
export const preferredFedExEntry = (entries, domain) => fedexSessions.preferred(entries, domain);
export const holdsFedExEntry = (entry, memoryUsage) => fedexSessions.holds(entry, memoryUsage);
export const sparesFedExEntry = (entry, entries, replacing, memory) => fedexSessions.spares(entry, entries, replacing, memory);

/**
 * TRAWL's browser pool with FedEx's affinity and hold. Retention only helps if the
 * next lease returns to the working browser, and if a recycle waits while the hold
 * lasts. Recovery replacements never ask about the hold, but memory pressure asks for
 * none of the last browser with a verified session. Throws when the patched lines
 * changed upstream.
 */
export function fedexBrowserPool(source) {
  const pick = '    if (domain) {\n      const sticky = available.find';
  const candidate = '        (!candidate.retainedContexts || candidate.replacementRecovery),';
  // Checked again once the replacement is warm and once the current lease ends.
  const warmed = '      if (entry.retainedContexts && !recovery) {';
  // At the end of a lease, the reading that asks for the browser's replacement.
  const pressure = '      (memory.workingSetBytes ?? memory.currentBytes) > memory.limitBytes * 0.85\n    ) {';
  if (source.split(pick).length !== 2 || source.split(candidate).length !== 2 || source.split(warmed).length !== 3
    || source.split(pressure).length !== 2) {
    throw new Error('TRAWL browser pool changed: review the FedEx affinity and hold');
  }
  return 'import { holdsFedExEntry, preferredFedExEntry, sparesFedExEntry } from "../../tiers/src/utils/fedex-session.mjs"\n'
    + source.replace(pick, '    const retained = preferredFedExEntry(available, domain)\n    if (retained) return retained\n' + pick)
      .replace(candidate, '        (candidate.replacementRecovery\n'
        + '          || (!candidate.retainedContexts && !holdsFedExEntry(candidate, this.memoryUsage))),')
      .replaceAll(warmed, '      if (!recovery && (entry.retainedContexts || holdsFedExEntry(entry, this.memoryUsage))) {')
      .replace(pressure, '      (memory.workingSetBytes ?? memory.currentBytes) > memory.limitBytes * 0.85 &&\n'
        + '      !sparesFedExEntry(entry, this.entries, this.replacementRunning, memory)\n    ) {');
}
