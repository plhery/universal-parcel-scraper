import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, CATHEDIS_CODES, cathedisLookup, cathedisPage, CathedisTracker, normalizeCathedisNumber, parseCathedisReply } from './adapter.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'LD904817362';
const json = (body: string, status = 200, headers: Record<string, string> = {}) => () =>
  new Response(body, { status, headers: { 'Content-Type': 'application/json', ...headers } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (steps: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ kind: 'found', steps, ...extra });

describe('Cathedis replies', () => {
  it('reads the steps newest first by the page’s names, and keeps a delivery under the cash paid back', () => {
    const result = parseCathedisReply(found, ` ${NUMBER.toLowerCase()} `);
    expect(result.events!.map(({ time, description, location, provider_code, stage }) => [time, description, location ?? null, provider_code, stage ?? null]))
      .toEqual([
        ['2026-03-06T10:00:00Z', 'Colis remboursé', null, 'REIMBURSED', null],
        ['2026-03-03T13:05:00Z', 'Colis livré', 'Marrakech', 'DELIVERED', 'delivered'],
        ['2026-03-03T08:20:00Z', 'Colis en cours de livraison', 'Marrakech', 'IN_DELIVERING', 'out_for_delivery'],
        ['2026-03-02T19:45:00Z', "Colis en cours d'acheminement", 'Casablanca', 'IN_PROGRESS', 'in_transit'],
        ['2026-03-02T15:10:00Z', 'Colis ramassé', 'Casablanca', 'COLLECTED', 'accepted'],
        ['2026-03-02T09:30:00Z', 'Colis créé', 'Casablanca', 'CREATED', 'registered'],
      ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Colis remboursé', provider_code: 'REIMBURSED', last_update: '2026-03-06T10:00:00Z', expected_delivery: null });
    expect(result.events!.every((event) => event.local_time === undefined)).toBe(true);
  });

  it('keeps a code the page lacks in its own words, and a date without an offset on its wall clock', () => {
    const result = parseCathedisReply(answer([{ id: 1, status: 'COLLECTED', city: 'Fès', date: 1772443800000 },
      { id: 2, status: 'RETURNED_TO_AGENCY', city: 'Fès', date: '2026-03-04 10:15' }]), NUMBER);
    expect(result.events!.map(({ time, local_time, description, stage }) => [time ?? null, local_time ?? null, description, stage ?? null])).toEqual([
      [null, '2026-03-04T10:15:00', 'RETURNED_TO_AGENCY', 'returned'],
      ['2026-03-02T09:30:00Z', null, 'Colis ramassé', 'accepted'],
    ]);
    expect(result).toMatchObject({ current_stage: 'returned', last_update: null, last_update_local: '2026-03-04T10:15:00' });
  });

  it('reads notFound as not found, other kinds and other numbers as inconclusive', () => {
    expect(() => parseCathedisReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [JSON.stringify({ kind: 'error' }), JSON.stringify({ kind: 'unavailable' }), answer([], { code: 'LD904817363' })]) {
      expect(() => parseCathedisReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads a parcel without steps as without history, and other replies as schema errors', () => {
    expect(() => parseCathedisReply(answer([]), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', '[]', answer({}), answer(['x']), answer([{ status: 'DELIVERED', date: 'soon' }]),
      answer([{ status: 'DELIVERED', date: '2026-02-30T10:00:00' }])]) {
      expect(() => parseCathedisReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes the numbers the page takes', () => {
    expect(normalizeCathedisNumber('ld 000 123 456')).toBe('LD000123456');
    expect(normalizeCathedisNumber('904817362')).toBe('904817362');
    for (const other of ['LD', 'LDX123', 'AB123456789', `LD${'1'.repeat(16)}`, `${NUMBER},${NUMBER}`]) {
      expect(() => normalizeCathedisNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('records each code the page names, with its name and stage', () => {
    expect(statuses.entries.map((entry) => [entry.code, entry.wording, 'stage' in entry ? entry.stage : undefined]))
      .toEqual([...CATHEDIS_CODES].map(([code, { name, stage }]) => [code, name, stage]));
  });

  it('takes the firm’s name and claims no shape', () => {
    expect(carrierIdFromName('Cathedis')).toBe('cathedis');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('cathedis');
  });
});

describe('Cathedis tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), new Headers(init?.headers).get('referer')]).toEqual([cathedisLookup(NUMBER), cathedisPage(NUMBER)]);
      return reply();
    });
    return { fetcher, tracker: new CathedisTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the service the page asks and reads its answers', async () => {
    expect(cathedisLookup(NUMBER)).toBe(`https://www.cathedis.ma/api/tracking/${NUMBER}/`);
    expect(cathedisPage(NUMBER)).toBe(`https://www.cathedis.ma/fr/suivi/?code=${NUMBER}`);
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(json('<html><title>Vercel Security Checkpoint</title></html>', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('', 403, { 'x-vercel-mitigated': 'challenge' })).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('', 308, { Location: `/api/tracking/${NUMBER}` })).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
