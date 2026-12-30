import { afterEach, describe, expect, it, vi } from 'vitest';
import { BudgetExceededError, ChallengeError, NoHistoryError, NotFoundError, RateLimitedError, TransportError, UpstreamHttpError } from '../errors/index.js';
import { TrawlClient } from '../transport/trawl.js';
import { keepAdapterHolds, resetAdapterHolds, serviceTag, type AdapterHold } from './holds.js';
import { PAGE_REST_AFTER, PAGE_REST_MS, PageRest } from './pageRest.js';

const refused = async () => { throw new ChallengeError('Example'); };
/** Reads the page `times` times, each ending as `read` does, and counts the reads that reached it. */
async function reads(rest: PageRest, times: number, read: () => Promise<unknown>): Promise<number> {
  const page = vi.fn(read);
  for (let index = 0; index < times; index += 1) await rest.read('Example', page).catch(() => undefined);
  return page.mock.calls.length;
}
const later = (ms: number) => vi.spyOn(Date, 'now').mockReturnValue(Date.now() + ms);

describe('PageRest', () => {
  afterEach(() => { vi.restoreAllMocks(); resetAdapterHolds(); });

  it('leaves a page after some refusals in a row, on one browser service, and reads it once after the rest', async () => {
    const service = new TrawlClient('https://browser.example.test/page-rest');
    const rest = new PageRest('example', service);
    expect(await reads(rest, PAGE_REST_AFTER - 1, refused)).toBe(PAGE_REST_AFTER - 1);
    expect([rest.refusing, rest.resting]).toEqual([true, false]);
    expect(await reads(rest, 5, refused)).toBe(1);
    expect(rest.resting).toBe(true);
    // A lookup in the rest fails as the check does, so later steps and providers follow as before.
    await expect(rest.read('Example', async () => 'page')).rejects.toMatchObject({ kind: 'challenge', provider: 'Example' });
    // Another tracker of the carrier on the same service shares the rest; another carrier or service does not.
    expect(new PageRest('example', new TrawlClient('https://browser.example.test/page-rest')).resting).toBe(true);
    expect(new PageRest('other', service).resting).toBe(false);
    expect(new PageRest('example', new TrawlClient('https://browser.example.test/elsewhere')).resting).toBe(false);
    later(PAGE_REST_MS + 1);
    expect(rest.resting).toBe(false);
    // One more refusal starts the next rest; an answer ends the spell.
    expect(await reads(rest, 4, refused)).toBe(1);
    later(PAGE_REST_MS + 1);
    await expect(rest.read('Example', async () => 'page')).resolves.toBe('page');
    expect([rest.refusing, rest.resting]).toEqual([false, false]);
  });

  it('starts the count again once the carrier answers for a number, found or not', async () => {
    const rest = new PageRest('example', new TrawlClient('https://browser.example.test/page-answers'));
    for (const answer of [new NotFoundError('Example'), new NoHistoryError('Example')]) {
      await reads(rest, PAGE_REST_AFTER - 1, refused);
      await expect(rest.read('Example', async () => { throw answer; })).rejects.toBe(answer);
      expect(rest.refusing).toBe(false);
    }
  });

  it('keeps the count through failures that say nothing of the check, and takes a read out of time for a refusal once one was refused', async () => {
    const rest = new PageRest('example', new TrawlClient('https://browser.example.test/page-failures'));
    const expired = new UpstreamHttpError('Example', 500, undefined,
      { bytes_inspected: 0, body_read: 'complete', body_excerpt: '{"error":"Scrape deadline exceeded","timings":[]}' } as never);
    const outOfTime = async () => { throw new BudgetExceededError('Example', 1_000, { cause: expired }); };
    await reads(rest, 5, async () => { throw expired; });
    expect(rest.refusing).toBe(false);
    await reads(rest, 1, refused);
    for (const failure of [new TransportError('Example', 'reset'), new RateLimitedError('Example'), new BudgetExceededError('Example', 1), new Error('cancelled')]) {
      await reads(rest, PAGE_REST_AFTER, async () => { throw failure; });
      expect([rest.refusing, rest.resting]).toEqual([true, false]);
    }
    await reads(rest, 1, async () => { throw expired; });
    await reads(rest, 1, outOfTime);
    expect(rest.resting).toBe(true);
  });

  it('saves a rest without the service\'s address, and one taken up after a restart needs one refusal to go on', async () => {
    const saved: AdapterHold[] = [];
    await keepAdapterHolds({ load: async () => [], save: async (hold) => { saved.push(hold); } });
    const service = new TrawlClient('https://browser.example.test/page-saved');
    await reads(new PageRest('example', service), PAGE_REST_AFTER, refused);
    expect(saved).toEqual([{ key: `page-rest/example ${serviceTag(service.endpoint.href)}`, until: expect.any(Number) }]);
    expect(JSON.stringify(saved)).not.toContain('browser.example.test');
    // Another carrier stands in for the restarted process; a saved rest longer than the rule is cut to it.
    await keepAdapterHolds({ load: async () => [{ key: `page-rest/restarted ${serviceTag(service.endpoint.href)}`, until: Date.now() + 5 * PAGE_REST_MS }],
      save: async () => undefined });
    const rest = new PageRest('restarted', service);
    expect(rest.resting).toBe(true);
    later(PAGE_REST_MS + 1_000);
    expect(rest.resting).toBe(false);
    expect(await reads(rest, 3, refused)).toBe(1);
  });

  it('rests a page a local browser reads, by its path or address, which a saved rest does not hold', async () => {
    const saved: AdapterHold[] = [];
    await keepAdapterHolds({ load: async () => [], save: async (hold) => { saved.push(hold); } });
    const rest = new PageRest('example', 'ws://browser.example.test/secret-path');
    expect(await reads(rest, PAGE_REST_AFTER + 2, refused)).toBe(PAGE_REST_AFTER);
    expect(new PageRest('example', '/synthetic/chromium').resting).toBe(false);
    expect(saved).toHaveLength(1);
    expect(JSON.stringify(saved)).not.toMatch(/example\.test|secret/);
  });

  it('never rests without a browser', async () => {
    const rest = new PageRest('example', null);
    expect(await reads(rest, 2 * PAGE_REST_AFTER, refused)).toBe(2 * PAGE_REST_AFTER);
    expect([rest.refusing, rest.resting]).toEqual([false, false]);
  });
});
