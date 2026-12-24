// A new FedEx retry worker prepares a verified FedEx session before it opens its port, while the worker it replaces
// still serves: FedEx usually refuses a new session, so a fresh worker's first lookups would otherwise fail. Once it
// serves, a worker with several browsers keeps a spare verified session on each of the others.
import { fedexSessionNumber } from './fedex-session.mjs';
import { warmupPeerMetrics, warmupPeerServing } from './warmup-peer.mjs';

const PAGE = 'https://www.fedex.com/fedextrack/';
const API = 'https://api.fedex.com/track/v2/shipments';
// FedEx refuses about two new sessions in three, each refusal in about 13 seconds: five lookups, five seconds
// apart, find an accepted one about five times in six, within the time limit. Each one spends proxy bytes.
export const FEDEX_WARMUP_MS = 150_000;
export const FEDEX_WARMUP_ATTEMPTS = 5;
const PAUSE_MS = 5_000;
// Too little time left for a lookup to reach FedEx's reply.
const MIN_LOOKUP_MS = 10_000;
const reportWarmup = fields => console.warn(JSON.stringify({ level: 'warn', event: 'fedex.warmup', ...fields }));

/** The warm-up's lookup, as the FedEx adapter asks the worker for one; null for a number the worker would refuse. */
export function fedexWarmupRequest(number) {
  const url = `${PAGE}?trknbr=${encodeURIComponent(String(number ?? '').trim())}`;
  const req = { url, skipHttp: true, maxTier: 3, maxTimeout: 40_000, captureResponses: [API] };
  return fedexSessionNumber(url, req) ? req : null;
}

/**
 * The new sessions FedEx refused in a row on the worker still serving under `peerHost`, so the one replacing it keeps
 * its pace (FEDEX_PACE_AFTER) instead of trying afresh. 0 while that worker holds an accepted session, whose spares
 * alone were refused, and when no worker serves there or its metrics do not say.
 */
export async function replacedRefusals(peerHost, port, { metrics = warmupPeerMetrics } = {}) {
  let text = null;
  try { if (peerHost) text = await metrics(peerHost, port); } catch { /* The count starts at 0. */ }
  const gauge = name => Number(new RegExp(`^${name}\\{[^}]*\\} (\\d+)$`, 'm').exec(text ?? '')?.[1]);
  const refused = gauge('fedex_retry_unaccepted_sessions');
  return gauge('fedex_retry_verified_browsers') === 0 && Number.isSafeInteger(refused) ? refused : 0;
}

/**
 * Looks `number` up through `lookup` until `verified()` says a browser holds a verified FedEx session. While another
 * worker under `peerHost` serves, resolves once the session is verified, that worker stops answering, the attempts
 * are spent or `limitMs` passed; the caller then opens its port. Alone, it resolves at once and the lookups run
 * beside the worker's own, which a busy browser refuses as usual. `lookup` answers `{ busy: true }` when every
 * browser is serving one; that lookup did not run and is not counted. It ends once `stopped()`, as at shutdown.
 */
export async function warmFedExSession({ number, lookup, verified, stopped = () => false, peerHost, port,
  peer = peerHost ? () => warmupPeerServing(peerHost, port) : async () => false, limitMs = FEDEX_WARMUP_MS,
  attempts = FEDEX_WARMUP_ATTEMPTS, pauseMs = PAUSE_MS, now = Date.now,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), report = reportWarmup }) {
  const say = fields => { try { report(fields); } catch { /* Diagnostics never hold the port. */ } };
  const serving = async () => { try { return await peer(); } catch { return false; } };
  const ready = () => { try { return Boolean(verified()); } catch { return false; } };
  const started = now();
  const req = fedexWarmupRequest(number);
  if (!req) {
    say({ state: 'skipped', reason: 'invalid_number' });
    return { held: false, done: Promise.resolve() };
  }
  const held = await serving();
  const run = async () => {
    let tried = 0, state = 'gave_up';
    for (;;) {
      if (ready()) { state = 'ready'; break; }
      if (stopped()) { state = 'stopped'; break; }
      const left = limitMs - (now() - started);
      if (tried >= attempts || left < MIN_LOOKUP_MS) break;
      let answer;
      try { answer = await lookup({ ...req, maxTimeout: Math.min(req.maxTimeout, left) }); } catch { answer = null; }
      if (!answer?.busy) tried++;
      if (ready()) { state = 'ready'; break; }
      if (held && !await serving()) { state = 'peer_gone'; break; }
      await sleep(pauseMs);
    }
    say({ state, held, attempts: tried, ms: Math.max(0, now() - started) });
  };
  if (!held) {
    say({ state: 'not_held', reason: 'no_peer' });
    return { held: false, done: run().catch(() => {}) };
  }
  say({ state: 'started' });
  await run().catch(() => {});
  return { held: true, done: Promise.resolve() };
}

// FedEx refuses a kept session now and then, and most new ones, often many in a row. A worker with more than one
// browser keeps a verified session on each, so the adapter's next read after a refusal reaches an accepted one.
// Each attempt spends proxy bytes: the pause doubles after each one that FedEx refuses or that fails, up to its
// maximum, and an hour holds at most FEDEX_SPARE_HOURLY_ATTEMPTS.
export const FEDEX_SPARE_PAUSE_MS = 30_000;
export const FEDEX_SPARE_MAX_PAUSE_MS = 10 * 60_000;
export const FEDEX_SPARE_HOURLY_ATTEMPTS = 20;
const SPARE_CHECK_MS = 15_000;
const HOUR_MS = 60 * 60_000;

/**
 * Looks `number` up on the browser `spare()` names until it holds a verified FedEx session, while the worker runs.
 * `spare()` gives the slot of a free browser without one, or undefined when every browser holds one or warming one
 * would leave callers no free browser. `lookup(request, slot)` runs the lookup on that browser and answers
 * `{ busy: true }` when it could not take it; `verified(slot)` reads the session it left. Ends once `stopped()`.
 */
export async function keepFedExSpares({ number, lookup, spare, verified, stopped = () => false,
  pauseMs = FEDEX_SPARE_PAUSE_MS, maxPauseMs = FEDEX_SPARE_MAX_PAUSE_MS, hourly = FEDEX_SPARE_HOURLY_ATTEMPTS,
  checkMs = SPARE_CHECK_MS, now = Date.now, report = reportWarmup,
  sleep = ms => new Promise(resolve => { setTimeout(resolve, ms).unref?.(); }) }) {
  const say = fields => { try { report(fields); } catch { /* Diagnostics never change the warm-up. */ } };
  const req = fedexWarmupRequest(number);
  if (!req) return;
  const recent = [];
  let failures = 0, capped = false;
  while (!stopped()) {
    let slot;
    try { slot = spare(); } catch { slot = undefined; }
    if (slot === undefined) { await sleep(checkMs); continue; }
    while (recent.length && now() - recent[0] >= HOUR_MS) recent.shift();
    if (recent.length >= hourly) {
      if (!capped) say({ state: 'spare_capped', attempts: recent.length });
      capped = true;
      await sleep(Math.max(checkMs, recent[0] + HOUR_MS - now()));
      continue;
    }
    capped = false;
    const started = now();
    let answer;
    try { answer = await lookup(req, slot); } catch { answer = null; }
    if (answer?.busy) { await sleep(checkMs); continue; }
    recent.push(started);
    let accepted;
    try { accepted = Boolean(verified(slot)); } catch { accepted = false; }
    failures = accepted ? 0 : failures + 1;
    say({ state: 'spare', browser: slot, accepted, failures, hourAttempts: recent.length, ms: Math.max(0, now() - started) });
    await sleep(accepted ? checkMs : Math.min(maxPauseMs, pauseMs * 2 ** (failures - 1)));
  }
}
