// An app that recognises a number while its reader saves the parcel drops that lookup and asks again for the parcel's
// first check, seconds later. The browser at work on the first ask doesn't learn that its caller is gone, so the
// carrier would be asked for one number twice at once. The second ask waits for the first one's answer instead.
const lookups = globalThis[Symbol.for('upc.sharedLookups')] ??= new Map();
const reportShared = fields => console.warn(JSON.stringify({ level: 'warn', event: 'lookup.shared', ...fields }));

/** What `lookup` resolves to, or undefined once it failed, `ms` have passed or `signal` aborted. */
async function outcomeWithin(lookup, ms, signal) {
  let timer, stop;
  const stopped = new Promise(resolve => {
    stop = () => resolve(undefined);
    timer = setTimeout(stop, Math.max(0, ms));
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
  });
  try { return await Promise.race([lookup.catch(() => undefined), stopped]); }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', stop); }
}

/**
 * Runs one lookup per `key` at a time. A second ask gets a copy of the first one's result when `settles` accepts it,
 * and otherwise asks itself while `reserveMs` remain. `key` must name everything the answer depends on.
 */
export async function sharedLookup(key, { host, tier, maxTimeout, signal, settles, reserveMs = 30_000, report = reportShared,
  running = lookups }, run) {
  const start = Date.now();
  for (let first; (first = running.get(key));) {
    const result = await outcomeWithin(first, maxTimeout - (Date.now() - start), signal);
    const waitedMs = Date.now() - start;
    if (result && settles(result)) {
      report({ host, outcome: 'reused', waitedMs });
      return { ...structuredClone(result), tier, durationMs: waitedMs };
    }
    if (signal?.aborted || maxTimeout - waitedMs < reserveMs) {
      report({ host, outcome: 'unfinished', waitedMs });
      return { tier, status: 'error', durationMs: waitedMs, reason: 'The same lookup did not finish in time' };
    }
  }
  const own = Promise.resolve().then(run).finally(() => { running.delete(key); });
  running.set(key, own);
  return await own;
}
