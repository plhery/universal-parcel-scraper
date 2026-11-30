import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NoHistoryError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, TWENTYFOUR_CURIER_PAGE, TwentyFourCurierTracker } from './adapter.js';
import carrier from './carrier.json' with { type: 'json' };
import { courierManagerUrl, courierManagerWallClock, parseCourierManagerPage, type CourierManagerTenant } from './couriermanager.js';
import { normalize24CurierNumber, parse24Curier, TWENTYFOUR_CURIER } from './parser.js';
import { courierManagerMappedStage, courierManagerStage, courierManagerStatusStage, isFinalCourierManagerStatus, statusMap } from './status.js';

// Made-up numbers: no 24Curier AWB is public.
const NUMBER = '24C5081736';
const UNKNOWN = '24C5081739';
// Public numbers of two other couriers on the platform, from archived tracking links.
const TEAM_COURIER: CourierManagerTenant = { carrier: 'team-courier', provider: 'Team Courier', page: TWENTYFOUR_CURIER_PAGE, appcont: '27' };
const STARLOG: CourierManagerTenant = { carrier: 'starlog', provider: 'STARLOG', page: TWENTYFOUR_CURIER_PAGE, appcont: '5397' };
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html;charset=UTF-8' } });
const withStatus = (name: string) => fixture('found.html').replace('<h6 class="d-inline">in_curs</h6>', `<h6 class="d-inline">${name}</h6>`);

describe('CourierManager tracking page', () => {
  it('asks 24Curier\'s page on the shared host for the whole AWB', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(html(fixture('found.html')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new TwentyFourCurierTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 24c-508 1736 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('in_transit');
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://app.couriermanager.eu/cscourier/Main?tracking=true&appcont=13&onlyCodes=false&awbno=24C5081736');
    expect(String(url)).toBe(carrier.portal.url.replace('{trackingNumber}', NUMBER));
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(init).not.toHaveProperty('method');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: '24curier', step: 'direct', outcome: 'ok' }));
  });

  it('reads the history newest first on wall clocks, and the platform\'s status over a newest row it cannot stage', () => {
    const result = parse24Curier(fixture('found.html'), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Expediere preluata de curier', last_update: null, last_update_local: '2026-03-12T10:05:00', expected_delivery: null });
    expect(result.events!.every((event) => event.local_time && !event.time && !event.location)).toBe(true);
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-03-12T10:05:00', 'Expediere preluata de curier', undefined],
      ['2026-03-11T16:42:00', 'Expedierea este gata de ridicare', 'registered'],
      ['2026-03-11T16:42:00', 'Datele expedierii au intrat in sistem', 'registered'],
    ]);
  });

  it('reads another courier\'s public reply in the platform\'s layout', () => {
    const result = parseCourierManagerPage(fixture('team-courier-found.html'), 'TC1435361', TEAM_COURIER);
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map',
      last_update_local: '2024-04-23T13:13:00' });
    // This older page listed two rows of one clock the other way round; rows of one clock follow
    // the current layout, oldest first.
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage, event.stage_source])).toEqual([
      ['2024-04-23T13:13:00', 'Datele expedierii au intrat in sistem', 'registered', 'carrier_map'],
      ['2024-04-23T13:13:00', 'Expedierea este gata de ridicare', 'registered', 'carrier_map'],
    ]);
  });

  it('reads a newer reply over several days, staged by its status where its rows are unknown', () => {
    const result = parseCourierManagerPage(fixture('starlog-found.html'), '105611', STARLOG);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map',
      last_status_text: 'Pošiljka je kod dostavljača na dostavi', last_update_local: '2026-03-23T07:59:00' });
    expect(result.events!.map((event) => [event.local_time, event.description])).toEqual([
      ['2026-03-23T07:59:00', 'Pošiljka je kod dostavljača na dostavi'],
      ['2026-03-20T16:09:00', 'Primljeni kod: paket preuzeo kurir'],
      ['2026-03-20T16:09:00', 'Pošiljka je važna'],
      ['2026-03-20T14:51:00', 'Pošiljka je spremna za preuzimanje'],
      ['2026-03-20T14:51:00', 'Pošiljka je kreirana'],
    ]);
  });

  it('lets a delivery, a return or a cancellation the status records stand, and a newer staged row lead a status behind it', () => {
    expect(parse24Curier(withStatus('livrat'), NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map' });
    expect(parse24Curier(withStatus('returnat'), NUMBER)).toMatchObject({ current_stage: 'returned' });
    expect(parse24Curier(withStatus('anulat'), NUMBER)).toMatchObject({ current_stage: 'exception' });
    expect(parse24Curier(withStatus('avizat'), NUMBER)).toMatchObject({ current_stage: 'failed_attempt' });
    const staged = withStatus('neridicat').replace('Expediere preluata de curier', 'Out for delivery');
    expect(parse24Curier(staged, NUMBER)).toMatchObject({ current_stage: 'out_for_delivery', current_stage_source: 'wording:language' });
    const unknownStatus = parse24Curier(withStatus('procesare'), NUMBER);
    expect(unknownStatus).toMatchObject({ current_stage: 'registered', last_status_text: 'Expediere preluata de curier' });
  });

  it('reads the platform\'s empty answer as not found', async () => {
    expect(() => parseCourierManagerPage(fixture('team-courier-not-found.html'), 'TC1435361', TEAM_COURIER))
      .toThrow(expect.objectContaining({ kind: 'not_found' }));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(html(fixture('not-found.html')));
    await expect(new TwentyFourCurierTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('binds the page to the courier and the whole AWB', () => {
    expect(() => parse24Curier(fixture('found.html'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate', message: expect.stringContaining('without the AWB') }));
    expect(() => parse24Curier(fixture('not-found.html'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const otherShipment = fixture('found.html').replace(`awb-number">${NUMBER}<`, `awb-number">${UNKNOWN}<`);
    expect(() => parse24Curier(otherShipment, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', message: expect.stringContaining('another shipment') }));
    expect(() => parseCourierManagerPage(fixture('found.html'), NUMBER, TEAM_COURIER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: expect.stringContaining('another courier') }));
    const twice = fixture('found.html').replace('<h6 class="d-inline">AWB</h6>', `<h6 class="d-inline awb-number">${NUMBER}</h6>`);
    expect(() => parse24Curier(twice, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps a page for an unknown courier, a notice, a listed shipment and a page cut short apart from not found', () => {
    const platform = fixture('not-found.html').replace(/<title>[^<]*<\/title>/, '<title>Courier Manager</title>');
    expect(() => parse24Curier(platform, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'transport' }));
    const notice = fixture('not-found.html').replace('<center><b></b></center>', '<center><b>Synthetic notice</b></center>');
    expect(() => parse24Curier(notice, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate', message: expect.stringContaining('notice') }));
    const listed = fixture('found.html').replace(/<div class="d-flex">[\s\S]*?<\/div>/g, '');
    expect(() => parse24Curier(listed, NUMBER)).toThrow(NoHistoryError);
    expect(() => parse24Curier(listed, NUMBER)).toThrow(expect.objectContaining({ reason: 'listed' }));
    const cut = fixture('found.html').slice(0, fixture('found.html').indexOf('Istoric expeditie'));
    expect(() => parse24Curier(cut, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps the kind of a refusal, a browser check, another page, a moved page and a malformed row', async () => {
    const run = (respond: () => Response) => new TwentyFourCurierTracker({ fetcher: vi.fn<typeof fetch>().mockImplementation(async () => respond()) })
      .fetch(NUMBER, { budgetMs: 5000 });
    await expect(run(() => html('<html><head><title>Just a moment...</title></head><body></body></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(run(() => html('<!DOCTYPE html><html><title>24Curier</title><body><p>Login</p></body></html>'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(run(() => html('Forbidden', 403))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(run(() => html('Too many requests', 429))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(run(() => new Response(null, { status: 302, headers: { location: 'Main?login=3' } }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(run(() => html('Not Found. Sorry.', 404))).rejects.toMatchObject({ kind: 'transport' });
    await expect(run(() => html(fixture('found.html').replace('<p class="mt-3">10:05</p>', '<p class="mt-3">10.05</p>')))).rejects.toMatchObject({ kind: 'schema' });
    await expect(run(() => html(fixture('found.html').replace('11-03-2026', '2026-03-11')))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('reads a day heading with or without the word for today, and refuses any other date', () => {
    expect(courierManagerWallClock('Astazi 23-04-2024', '13:13', 'Test')).toBe('2024-04-23T13:13:00');
    expect(courierManagerWallClock('20-03-2026', '07:59:05', 'Test')).toBe('2026-03-20T07:59:05');
    for (const [day, time] of [['31-02-2026', '10:00'], ['20.03.2026', '10:00'], ['2026-03-20', '10:00'], ['20-03-2026', '24:00'], ['20-03-2026', '7:59'], ['Astazi', '10:00'], ['', '']]) {
      expect(() => courierManagerWallClock(day!, time!, 'Test'), `${day} ${time}`).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes an AWB as letters and digits, without a request for anything else', async () => {
    expect(normalize24CurierNumber(' 24c-508 1736 ')).toBe(NUMBER);
    for (const number of ['24C', 'ABCDEFGH', '9'.repeat(41), '24C/5081736', '24C5081736é']) {
      expect(() => normalize24CurierNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new TwentyFourCurierTracker({ fetcher }).fetch('24C')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(courierManagerUrl('TC1435361', TEAM_COURIER)).toBe('https://app.couriermanager.eu/cscourier/Main?tracking=true&appcont=27&onlyCodes=false&awbno=TC1435361');
    expect(TWENTYFOUR_CURIER).toMatchObject({ appcont: '13', page: 'https://app.couriermanager.eu/cscourier/Main' });
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: '24curier', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('maps the platform\'s statuses and the rows seen, and leaves other wording to the shared rules', () => {
    for (const [stage, names] of [
      ['registered', ['initial', 'draft', 'neridicat', 'uncollected']],
      ['in_transit', ['in_curs', 'in curs', 'active', 'in_transit']],
      ['out_for_delivery', ['livrare']],
      ['failed_attempt', ['avizat', 'notified']],
      ['delivered', ['livrat', 'Delivered']],
      ['returned', ['returnat', 'returned']],
      ['exception', ['anulat', 'canceled', 'cancelled', 'exceptie', 'exception']],
    ] as const) {
      for (const name of names) expect(courierManagerStatusStage(name), name).toBe(stage);
    }
    expect(courierManagerStatusStage('procesare')).toBeUndefined();
    expect(['livrat', 'returned', 'anulat'].every(isFinalCourierManagerStatus)).toBe(true);
    expect(['avizat', 'exceptie', 'in_curs'].some(isFinalCourierManagerStatus)).toBe(false);
    for (const wording of ['Datele expedierii au intrat in sistem', 'Expedierea este gata de ridicare']) {
      expect(courierManagerMappedStage(wording), wording).toBe('registered');
      expect(statusMap.stage(null, wording.toLowerCase()), wording).toBe('registered');
    }
    expect(courierManagerStage('  EXPEDIEREA este gata de ridicare ')).toEqual({ stage: 'registered', source: 'carrier_map' });
    expect(courierManagerStage('Expediere preluata de curier')).toBeNull();
    expect(courierManagerStage('Delivered')).toMatchObject({ stage: 'delivered' });
    expect(statusMap).toMatchObject({ gaps: [], wholeWording: true });
  });
});
