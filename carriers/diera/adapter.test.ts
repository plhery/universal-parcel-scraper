import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseDieraReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withFields = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('DIERA', () => {
  it('reads the parcel’s status by its words, its planned unloading day and its town, without the notice address or the parcel key', () => {
    const result = parseDieraReply(found, ' test0000000001 ');
    expect(result).toEqual({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'wording:language',
      last_status_text: 'W drodze', last_update: null, expected_delivery: '2026-03-06', receiver_address: 'Kraków', summary_only: true, events: [] });
    expect(JSON.stringify(result)).not.toMatch(/example\.com|0000-0000|Warszawa/);
    expect(viewerText(result)).not.toContain('Kraków');
  });

  it('reads the last step of the progress bar as delivered, and keeps a status it cannot stage', () => {
    expect(parseDieraReply(withFields({ currentStatus: 'Rozładunek' }), 'TEST0000000001')).toMatchObject({ status: 'delivered',
      current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Rozładunek', expected_delivery: null });
    expect(parseDieraReply(withFields({ currentStatus: 'W magazynie', plannedUnloadingDate: '06.03.2026' }), 'TEST0000000001'))
      .toMatchObject({ status: 'unknown', last_status_text: 'W magazynie', expected_delivery: '2026-03-06' });
    expect(parseDieraReply(withFields({ currentStatus: 'Doręczona' }), 'TEST0000000001')).toMatchObject({ status: 'delivered', current_stage_source: 'wording:language' });
    const unread = parseDieraReply(withFields({ plannedUnloadingDate: 'wkrótce' }), 'TEST0000000001');
    expect(unread).toMatchObject({ expected_delivery: null, unread_estimates: ['plannedUnloadingDate'] });
    expect(parseDieraReply(withFields({ plannedUnloadingDate: null }), 'TEST0000000001')).not.toHaveProperty('unread_estimates');
  });

  it('reads the not-found refusal as not found, a token refusal as a moved service, another refusal as inconclusive and no status as no history', () => {
    expect(() => parseDieraReply(missing, 'DIE0000000001', 400)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseDieraReply('{"kod":400,"kod_opis":"Invalid token"}', 'DIE0000000001', 400)).toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => parseDieraReply('{"kod":400,"kod_opis":"Błąd"}', 'DIE0000000001', 400)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseDieraReply(withFields({ currentStatus: '' }), 'TEST0000000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses replies it cannot read', () => {
    for (const [body, status] of [['<html></html>', 200], ['<html></html>', 400], ['[]', 200], [withFields({ deliveryStatuses: {} }), 200],
      [withFields({ deliveryStatuses: [{ id: 1, label: 'x' }] }), 200], [withFields({ currentStatus: 3 }), 200],
      [withFields({ plannedUnloadingDate: 20260306 }), 200]] as const) {
      expect(() => parseDieraReply(body, 'TEST0000000001', status), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the number with the page’s token, and reads a throttle and another HTTP answer apart', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 400, headers: { 'Content-Type': 'application/json' } }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'die 0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('DIE0000000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}DIE0000000001`);
    expect(init).toMatchObject({ headers: expect.objectContaining({ 'x-api-token': expect.any(String) }) });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('TEST0000000001')).resolves.toMatchObject({ known: true });
    for (const number of ['TEST/0001', 'ABCDEFGH', '12', '1'.repeat(41)]) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
