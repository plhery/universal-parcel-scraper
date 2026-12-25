import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NoHistoryError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, CARGOBUS_BASE, CargobusTracker } from './adapter.js';
import { opterWallClock } from './opter.js';
import { CARGOBUS, normalizeCargobusNumber, parseCargobus } from './parser.js';
import { opterMappedStage, opterStage, statusMap } from './status.js';

// Made-up numbers: no Cargobus number its tracker finds is public.
const NUMBER = '990417263';
const PACKAGE = '9904172630029';
const SCANNED = '9904172630036';
const UNKNOWN = '990417269';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const order = () => found().SearchResults[0]!;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...order(), ...changes }] });

describe('Cargobus tracking lookup', () => {
  it('asks the page\'s shipment service for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new CargobusTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 990 417 263 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${CARGOBUS_BASE}/tt/api/internal/${NUMBER}`);
    expect(String(url)).toBe('https://cargobusee.opter.cloud/tt/api/internal/990417263');
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(init).not.toHaveProperty('method');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'cargobus', step: 'direct', outcome: 'ok' }));
  });

  it('reads the tracking log newest first on wall clocks, staged by Opter\'s statuses', () => {
    const result = parseCargobus(fixture('found.json'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Kohale toimetatud', last_update: null, last_update_local: '2026-03-03T13:27:00', expected_delivery: null,
      signed_by: 'M PROOVIJA' });
    expect(result.events!.every((event) => event.local_time && !event.time && !event.location)).toBe(true);
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-03-03T13:27:00', 'Kohale toimetatud', 'delivered'],
      ['2026-03-03T08:01:00', 'Laetud jaotusautole', 'out_for_delivery'],
      ['2026-03-03T06:12:00', 'Saabus terminali', 'in_transit'],
      ['2026-03-02T22:30:00', 'Laetud liiniveole', 'in_transit'],
      ['2026-03-02T21:05:00', 'Saabus terminali', 'in_transit'],
      ['2026-03-02T15:40:00', 'Korje', 'accepted'],
      ['2026-03-02T09:14:00', 'Tellimus tehtud', 'registered'],
    ]);
    expect(result).not.toHaveProperty('unread_estimates');
    // The page hides both parties once the order is delivered. The driver, the proof of delivery's notes and images and positions are not kept.
    expect(JSON.stringify(result)).not.toMatch(/Proovija|Proovi tänav|Näidis|\b117\b|\b205\b|Jäeti|märg|iVBOR|26\.7|58\.3|12,5/);
  });

  it('names the sender and the recipient while the page of the office shows them', () => {
    const rows = order().OrderStatuses as Record<string, unknown>[];
    const underWay = (changes: Record<string, unknown> = {}) => parseCargobus(reply({ OrderStatuses: rows.slice(0, -1), DeliveryProgress: 1, ...changes }), NUMBER);
    const open = underWay();
    expect(open).toMatchObject({ current_stage: 'out_for_delivery', sender_name: 'Näidis Saatja OÜ', receiver_name: 'Mari Proovija',
      receiver_address: 'Proovi tänav 2\n50001 Proovilinn' });
    for (const detail of ['Mari Proovija', 'Proovi tänav 2', '50001 Proovilinn']) expect(viewerText(open)).not.toContain(detail);
    expect(JSON.stringify(open)).not.toMatch(/Näidise tänav|Näidislinn/);
    // A delivered order hides both parties, unless the office set it otherwise.
    const parties = ['sender_name', 'receiver_name', 'receiver_address'];
    for (const hidden of [parseCargobus(fixture('found.json'), NUMBER), underWay({ IOS_TTShowAddresses: false }), underWay({ IOS_TTShowAddresses: undefined })]) {
      for (const field of parties) expect(hidden).not.toHaveProperty(field);
    }
    expect(parseCargobus(reply({ IOS_TTShowAddressesAfterDelivered: true }), NUMBER)).toMatchObject({ current_stage: 'delivered',
      sender_name: 'Näidis Saatja OÜ', receiver_name: 'Mari Proovija', receiver_address: 'Proovi tänav 2\n50001 Proovilinn' });
    const unnamed = underWay({ IOS_TTHideReceiver: true });
    expect(unnamed).toMatchObject({ sender_name: 'Näidis Saatja OÜ' });
    expect(JSON.stringify(unnamed)).not.toMatch(/Proovija|Proovi tänav|Proovilinn/);
    // An empty or malformed value is left out, and the log is read all the same.
    const bare = underWay({ From_Name: null, To_Name: 7, To_Street: ' ' });
    expect(bare).toMatchObject({ current_stage: 'out_for_delivery', receiver_address: '50001 Proovilinn' });
    for (const field of ['sender_name', 'receiver_name']) expect(bare).not.toHaveProperty(field);
  });

  it('binds the order to its freight bill or a package of its log, and to nothing else', () => {
    expect(parseCargobus(fixture('found.json'), PACKAGE)).toMatchObject({ current_stage: 'delivered' });
    expect(() => parseCargobus(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const twice = JSON.stringify({ ...found(), SearchResults: [order(), order()] });
    expect(() => parseCargobus(twice, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', message: expect.stringContaining('several') }));
    const other = JSON.stringify({ ...found(), SearchResults: [{ ...order(), DEL_FreightBill: UNKNOWN }, order()] });
    expect(parseCargobus(other, NUMBER)).toMatchObject({ last_status_text: 'Kohale toimetatud' });
  });

  it('reads an empty answer as not found and an order without rows as listed', async () => {
    expect(() => parseCargobus(fixture('not-found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new CargobusTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseCargobus(reply({ OrderStatuses: [] }), NUMBER)).toThrow(NoHistoryError);
    expect(() => parseCargobus(reply({ OrderStatuses: [] }), NUMBER)).toThrow(expect.objectContaining({ reason: 'listed' }));
  });

  it('lists the scans of a package the system holds without an order', () => {
    const result = parseCargobus(fixture('unknown-package.json'), SCANNED);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Põranda kontrolli skaneerimine' });
    expect(result.events!.map((event) => [event.local_time, event.stage])).toEqual([['2026-03-04T18:20:00', 'in_transit'], ['2026-03-04T05:48:00', 'in_transit']]);
    expect(() => parseCargobus(fixture('unknown-package.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const bare = JSON.stringify({ ...JSON.parse(fixture('unknown-package.json')), UnknownSearchResult: {
      PAC_PackageId: SCANNED, DEL_FreightBill: '', PackageStatuses: [], OrderStatuses: [] } });
    expect(() => parseCargobus(bare, SCANNED)).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });

  it('takes the page\'s delivered progress over an office\'s own wording, and leaves other wording to the shared rules', () => {
    const rows = order().OrderStatuses as Record<string, unknown>[];
    const own = [...rows.slice(0, -1), { ...rows.at(-1), Status: 'Üle antud kliendi esindajale' }];
    expect(parseCargobus(reply({ OrderStatuses: own }), NUMBER)).toMatchObject({ current_stage: 'delivered', current_stage_source: 'carrier_map' });
    const open = parseCargobus(reply({ OrderStatuses: own, DeliveryProgress: 1 }), NUMBER);
    expect(open).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'Üle antud kliendi esindajale' });
    expect(open).not.toHaveProperty('signed_by');
    expect(open.events![0]).not.toHaveProperty('stage');
  });

  it('names the office\'s estimate it does not read', () => {
    expect(parseCargobus(reply({ EstimatedTimeOfArrival: '<b>Synthetic estimate</b>' }), NUMBER)).toMatchObject({ unread_estimates: ['EstimatedTimeOfArrival'] });
    expect(parseCargobus(reply({ EstimatedTimeOfArrival: '<br/>' }), NUMBER)).not.toHaveProperty('unread_estimates');
  });

  it('reads Opter\'s documented time layout and the page\'s day-first one, and refuses any other', () => {
    expect(opterWallClock('03.03.2026 13:27', CARGOBUS)).toBe('2026-03-03T13:27:00');
    expect(opterWallClock('3.3.2026 7:05:09', CARGOBUS)).toBe('2026-03-03T07:05:09');
    expect(opterWallClock('2026-03-03 13:27', CARGOBUS)).toBe('2026-03-03T13:27:00');
    const singleDigits = { ...CARGOBUS, dateLayout: 'D.M.YYYY' as const };
    expect(opterWallClock('3.3.2026 7:05', singleDigits)).toBe('2026-03-03T07:05:00');
    expect(opterWallClock('14.11.2026 16:40', singleDigits)).toBe('2026-11-14T16:40:00');
    for (const value of ['31.02.2026 10:00', '03/03/2026 13:27', '2026-03-03T13:27:00', '2026-03-03T13:27:00Z', '03.03.2026', '03.03.2026 24:00', '03.03.2026 1:27 PM', null]) {
      expect(() => opterWallClock(value, CARGOBUS), String(value)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const rows = order().OrderStatuses as Record<string, unknown>[];
    expect(() => parseCargobus(reply({ OrderStatuses: [...rows, { ...rows[0], DateAndTime: '03/04/2026 10:00' }] }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('searches once more in the terminology the reply asks for, as the page does', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json('{"SearchResults":[],"UnknownSearchResult":null,"ChangeTerminology":true,"DTT_Id":7}'))
      .mockResolvedValueOnce(json(fixture('found.json')));
    await expect(new CargobusTracker({ fetcher }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      `${CARGOBUS_BASE}/tt/api/internal/${NUMBER}`, `${CARGOBUS_BASE}/tt/api/internal/${NUMBER}/7`]);
    const once = vi.fn<typeof fetch>()
      .mockImplementation(async () => json('{"SearchResults":[],"UnknownSearchResult":null,"ChangeTerminology":true,"DTT_Id":7}'));
    await expect(new CargobusTracker({ fetcher: once }).fetch(NUMBER, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(once).toHaveBeenCalledTimes(2);
  });

  it('keeps the kind of a refusal, a page, a moved route and a malformed reply', async () => {
    const run = (respond: () => Response) => new CargobusTracker({ fetcher: vi.fn<typeof fetch>().mockImplementation(async () => respond()) })
      .fetch(NUMBER, { budgetMs: 5000 });
    await expect(run(() => new Response('<html><head><title>Just a moment...</title></head></html>', { status: 200 }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(run(() => new Response('<!DOCTYPE html><html><title>Saadetise jälgimine</title></html>', { status: 200 }))).rejects.toMatchObject({ kind: 'schema' });
    await expect(run(() => new Response('Forbidden', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(run(() => new Response('Too many requests', { status: 429, headers: { 'retry-after': '30' } }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(run(() => new Response(null, { status: 302, headers: { location: '/login' } }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(run(() => new Response('Not Found', { status: 404 }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(run(() => json('{"SearchResults":null}'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(run(() => json('[]'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(run(() => json(reply({ OrderStatuses: 'Kohale toimetatud' })))).rejects.toMatchObject({ kind: 'schema' });
    await expect(run(() => json(JSON.stringify({ ...found(), SearchResults: [], UnknownSearchResult: 'unknown' })))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('takes a number as letters and digits, without a request for anything else', async () => {
    expect(normalizeCargobusNumber(' 990-417-263 ')).toBe(NUMBER);
    for (const number of ['990', 'ABCDEFGH', '9'.repeat(41), '9904/17263', '990417263\u00e9']) {
      expect(() => normalizeCargobusNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new CargobusTracker({ fetcher }).fetch('990')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'cargobus', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('maps every status Opter documents, in each language, and nothing more', () => {
    for (const [stage, names] of [
      ['registered', ['Order created', 'Tellimus tehtud', 'Ordre opprettet', 'Order skapad', 'Ordre oprettet', 'Tilaus on luotu']],
      ['accepted', ['Pickup', 'Korje', 'Korje skän', 'Hentet', 'Henteregistrering', 'Upphämtningsregistrering', 'Afhentningsscanning']],
      ['in_transit', ['Loaded on linehaul', 'Saabus terminali', 'Levert på terminal', 'Ankomstregistrering', 'Laetud sõidukile (skaneeritud)', 'Inventarskanning', 'Floorcheck']],
      ['out_for_delivery', ['Loaded on distribution truck', 'Laetud jaotusautole', 'Lastet på distribusjonsbil', 'Lastattu toimitusautoon']],
      ['delivered', ['Delivered', 'Kohale toimetatud', 'Levert', 'Levererad', 'Leveret', 'Toimitettu', 'Leveringsregistrering']],
      ['failed_attempt', ['Failed delivery', 'Tühisõit', 'Bomtur', 'Bomkörning', 'Forgæves kørsel', 'Turha käynti', 'Kedagi pole kodus', 'Ingen hjemme']],
      ['exception', ['Cancelled', 'Eemaldatud', 'Makulert', 'Makulerad', 'Slettet', 'Mitätöity']],
    ] as const) {
      for (const name of names) {
        expect(opterMappedStage(name), name).toBe(stage);
        expect(statusMap.stage(null, name.toLowerCase()), name).toBe(stage);
      }
    }
    expect(opterStage('  KOHALE   toimetatud ')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(opterMappedStage('Üle antud kliendi esindajale')).toBeUndefined();
    expect(opterStage('Üle antud kliendi esindajale')).toBeNull();
    expect(statusMap).toMatchObject({ gaps: [], wholeWording: true });
  });
});
