import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, API } from './adapter.js';
import { parseCrosswinReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'CWTEST0000000001';
const withParcels = (parcels: unknown) => JSON.stringify({ history: { parcels } });
const row = (when: unknown, name: unknown, fields: Record<string, unknown> = {}) =>
  ({ id: 1, when, where: null, country: null, name, name_ro: null, hidden: false, deletion_allowed: false, user: null, workstation: null,
    problematic_sector: null, ...fields });
const single = (...rows: unknown[]) => withParcels([{ parcel_id: 1, waybill: 'CWTEST0000000101', history: rows }]);
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Crosswin', () => {
  it("reads the shipment's first parcel newest first at its wall clocks, once each, without hidden statuses or staff fields", () => {
    const result = parseCrosswinReply(found, ' cwtest 0000000001 ');
    expect(result.events!.map(({ local_time, location, description, stage }) => [local_time, location, description, stage])).toEqual([
      ['2026-03-06T11:27:40', 'Cluj-Napoca, RO', 'Przesyłka doręczona', 'delivered'],
      ['2026-03-05T08:12:45', 'Oradea, RO', 'Przekazana kurierowi lokalnemu', undefined],
      ['2026-03-04T06:40:00', 'Tychy, PL', 'Przesyłka w drodze', 'in_transit'],
      ['2026-03-03T14:02:11', 'Tychy, PL', 'Przyjęta w magazynie', undefined],
      ['2026-03-02T09:14:27', undefined, 'Etykieta utworzona', undefined],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Przesyłka doręczona', last_update: null, last_update_local: '2026-03-06T11:27:40', expected_delivery: null });
    expect(JSON.stringify(result)).not.toMatch(/Example|Ważenie/);
  });

  it("reads the parcel whose waybill is asked, a Romanian name when the Polish one is missing, and a time with its offset", () => {
    const second = parseCrosswinReply(found, 'CWTEST0000000102');
    expect(second.events!.map(({ description }) => description)).toEqual(['Przesyłka w drodze', 'Etykieta utworzona']);
    expect(second).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    const romanian = parseCrosswinReply(single(row('2026-03-06T10:27:40.000000Z', null, { name_ro: 'Colet livrat', where: 'Cluj-Napoca', country: 'ro' })), NUMBER);
    expect(romanian.events).toEqual([{ time: '2026-03-06T10:27:40.000Z', description: 'Colet livrat', location: 'Cluj-Napoca, RO', stage: 'delivered',
      stage_source: 'carrier_map' }]);
    const dotted = parseCrosswinReply(single(row('06.03.2026 11:27', 'Przesyłka w drodze')), NUMBER);
    expect(dotted.events![0]).toMatchObject({ local_time: '2026-03-06T11:27:00' });
  });

  it('reads a delivery only when it is not to a locker, back to the sender, failed or announced', () => {
    const stage = (name: string, nameRo: string | null = null) => parseCrosswinReply(single(row('2026-03-06 11:27:40', name, { name_ro: nameRo })), NUMBER).events![0]!.stage;
    expect(stage('Przesyłka doręczona')).toBe('delivered');
    expect(stage('Status', 'Coletul a fost livrat')).toBe('delivered');
    for (const name of ['Przesyłka doręczona do paczkomatu', 'Nie doręczono - brak odbiorcy', 'Przesyłka zostanie doręczona jutro',
      'Doręczona do nadawcy', 'Coletul va fi livrat mâine', 'Colet nelivrat', 'Livrat în easybox']) {
      expect(stage(name), name).not.toBe('delivered');
    }
  });

  it('reads a shipment without parcels or statuses as no history, and refuses replies it cannot read', () => {
    for (const body of [withParcels([]), single(), withParcels([{ parcel_id: 1, waybill: 'X', history: null }]),
      single(row('2026-03-06 11:27:40', 'Ukryty', { hidden: true }))]) {
      expect(() => parseCrosswinReply(body, NUMBER), body).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    }
    for (const body of ['{"history":', '[]', JSON.stringify({ history: null }), withParcels({}), withParcels(['x']),
      withParcels([{ waybill: 'X', history: {} }]), single(row('2026-02-30 11:27:40', 'Przesyłka w drodze')), single(row('03/06/2026 11:27', 'Przesyłka w drodze')),
      single(row(null, 'Przesyłka w drodze'))]) {
      expect(() => parseCrosswinReply(body, NUMBER), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it("asks the shipment's history as the tracking page does, and tells its not-found message from other answers", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'cwzz 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('CWZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${API}/CWZZ00000001/history`);
    expect(init?.method ?? 'GET').toBe('GET');
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    for (const number of ['CW2026;0001', 'ABCDEFGH', 'CW1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const answer = (body: string, status: number) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status }))))
      .track({ number: NUMBER });
    await expect(answer('{"message":"The route could not be found."}', 404)).rejects.toMatchObject({ kind: 'transport' });
    await expect(answer('', 429)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(answer('<!DOCTYPE html><title>Just a moment...</title>', 403)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(answer('<html><title>Maintenance</title></html>', 200)).rejects.toMatchObject({ kind: 'transport' });
    await expect(answer('{"message":"Unauthenticated."}', 401)).rejects.toMatchObject({ kind: 'transport' });
  });
});
