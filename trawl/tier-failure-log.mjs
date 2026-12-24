// TRAWL says why a tier failed only at info level, which the image keeps off for
// its page paths. These patches log each failed tier at warn level instead,
// with the name of the error it caught. Replies and their timings are unchanged.
// The lines TRAWL writes at every level name a page by its host alone: its path or
// query can hold the parcel's number.

/** One bounded line without URLs, query strings or runs that could be identifiers. */
export function boundedError(text) {
  const line = String(text).split(/\r?\n/).find(row => row.trim()) ?? '';
  return line.replace(/[^\s"'<>]*(?::|%3A)(?:\/\/|%2F%2F)[^\s"'<>]*/gi, '<url>')
    .replace(/[?#][^\s"'<>]*=[^\s"'<>]*/g, '')
    .replace(/[A-Za-z0-9]{8,}/g, run => /\d/.test(run) || run.length >= 20 ? '<id>' : run)
    .replace(/\s+/g, ' ').trim().slice(0, 200);
}

/** A failed tier's log fields, with the host of the page it was asked for. */
export function tierFailure(attempt, errorName, url) {
  if (!['error', 'blocked', 'timeout'].includes(attempt.status)) return undefined;
  return {
    host: URL.canParse(url) ? new URL(url).host : undefined, tier: attempt.tier, status: attempt.status, durationMs: attempt.durationMs,
    statusCode: Number.isInteger(attempt.statusCode) ? attempt.statusCode : undefined,
    errorName: /^[A-Za-z]{1,40}$/.test(errorName ?? '') ? errorName : undefined,
    error: attempt.reason === undefined ? undefined : boundedError(attempt.reason),
  };
}

// A refused proxy returns first; every other error the tier caught keeps its name.
const authBrowser = '    if (proxyUrl && refusalTracker?.proxyAuthRejected) return proxyAuthenticationFailure(tier, start)\n';
const authTier2 = '    // Whatever threw, a repeated challenge means the proxy refused the credentials (Firefox\n'
  + '    // reports a refused retry as NS_ERROR_PROXY_CONNECTION_REFUSED).\n'
  + '    if (proxyUrl && (await refusalTracker?.proxyRefused(undefined))) return proxyAuthenticationFailure(2, start)\n';
const caught = auth => '  } catch (err) {\n' + auth + '    return {\n';
const named = auth => caught(auth) + '      errorName: err instanceof Error ? err.name : undefined,\n';
const hard = '    if (isHardNetworkFailure(gotoErr)) {\n      return {\n';
const attempt = '            attempts.push(attempt)\n            deps.onTierAttempt?.(attempt';
const traced = '    onTierAttempt: (attempt: TierResult';
// The name travels beside the public attempt, never inside it.
const PATCHES = {
  browser: [[caught(authBrowser), named(authBrowser)], [hard, hard + '        errorName: gotoErr.name,\n']],
  tier2: [[caught(authTier2), named(authTier2)]],
  orchestrator: [['    deps.onTierAttempt?.(publicResult', '$&, r.errorName'],
    ['          onTierAttempt: (attempt) => {\n' + attempt, '          onTierAttempt: (attempt, errorName) => {\n' + attempt + ', errorName']],
  requestLogging: [['      reason: safeMessage(error instanceof Error ? error.message : String(error)),\n',
    '      reason: boundedError(error instanceof Error ? error.message : String(error)),\n'],
  [traced + ') => {\n      originalAttempt?.(attempt)\n', traced + ', errorName?: string) => {\n'
    + '      originalAttempt?.(attempt)\n      const failure = tierFailure(attempt, errorName, req.url)\n'
    + '      if (failure) log("warn", "scrape", { event: "tier.failure", request: id, ...failure })\n']],
  // The solvers' list of a page's frames starts with the page itself, and a refused landing names the page asked for.
  solvers: [['frameUrls.map((u) => u.slice(0, 80)).join(" | ")', 'frameUrls.map((u) => (URL.canParse(u) && new URL(u).host) || "<no host>").join(" | ")']],
  crossedLanding: [['    return `${url.protocol}//${url.host}${url.pathname}`\n', '    return `${url.protocol}//${url.host}`\n']],
};

/** Patches TRAWL's sources by file key, and stops when the code they change has moved. */
export function logTierFailures(sources) {
  const patched = Object.fromEntries(Object.entries(PATCHES).map(([file, patches]) => [file, patches.reduce((source, [needle, text]) => {
    if (source.split(needle).length !== 2) throw new Error(`TRAWL ${file} changed: review the tier failure log`);
    return source.replace(needle, text);
  }, sources[file])]));
  patched.requestLogging = 'import { boundedError, tierFailure } from "./tier-failure-log.mjs"\n' + patched.requestLogging;
  return patched;
}
