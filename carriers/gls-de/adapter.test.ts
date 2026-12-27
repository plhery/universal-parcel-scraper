import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import type { JsonObject } from '../../core/types.js';
import { hasDirectHandoffAdapter } from '../../core/catalog/handoff.js';
import { MissingCarrierInputError, normalizeCarrierInputs } from '../../core/catalog/inputs.js';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { scanTemplate } from '../../core/status/templates.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { GLS_LANGUAGES, GLS_SENTENCES, glsEnglish, glsWording } from '../gls-ch/language.js';
import { adapter, GLSGermanyTracker } from './adapter.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = '12345678901';

const capabilities = (JSON.parse(
  readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'),
) as { capabilities: string[] }).capabilities;

function parcel(tuNo = NUMBER): JsonObject {
  const base = JSON.parse(
    readFileSync(new URL('./fixtures/parcel-delivered.json', import.meta.url), 'utf8'),
  ) as JsonObject;
  return { ...base, tuNo };
}

/** The overview of the same parcel: its status, without scans. */
const overview = (): JsonObject => ({ ...parcel(), history: [] });

afterEach(() => vi.restoreAllMocks());

describe('GLS Germany', () => {
  it('does not stringify a structured owner code into the detail request', async () => {
    const overview = { ...parcel(), owners: [{ type: 'REQUEST', code: ['DE01'] }] };
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ tuStatus: [overview] }))
      .mockResolvedValueOnce(Response.json(parcel()));
    await new GLSGermanyTracker({ fetcher }).fetch(NUMBER, '00000');
    expect(new URL(String(fetcher.mock.calls[1]![0])).searchParams.has('tuOwnerCode')).toBe(false);
  });

  it('resolves the Track ID then uses the five-digit postcode and verifies the detail identity', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ tuStatus: [parcel()] })))
      .mockResolvedValueOnce(new Response(JSON.stringify(parcel())));
    const result = await new GLSGermanyTracker().fetch('AB12CD34', '01067');
    expect(result).toMatchObject({ status: 'delivered', timezone: 'Europe/Berlin', expected_delivery: null, canonical_tracking_number: NUMBER });
    expect(result.events?.map((event) => event.stage)).toEqual(['delivered', 'in_transit']);
    expect(result).toMatchObject({ receiver_name: 'Jane Example', receiver_address: 'Example Street 1\n01067 Example Town', signed_by: 'NEIGHBOUR EXAMPLE' });
    expect(result.events?.[0]?.location).toBe('01067 Berlin, Germany');
    const detail = new URL(String(fetcher.mock.calls[1]![0]));
    expect(detail.pathname).toContain(`/rstt028/${NUMBER}`);
    expect(detail.searchParams.get('postalCode')).toBe('01067');
    expect(detail.searchParams.get('tuOwnerCode')).toBe('DE01');
  });

  it('covers every capability declared in carrier.json', async () => {
    expect(capabilities).toEqual([
      'history', 'location', 'eta', 'pickup_point', 'weight', 'service_name', 'delivered_at', 'provider_code',
      'destination_country', 'opening_hours',
    ]);
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ tuStatus: [parcel()] })))
      .mockResolvedValueOnce(new Response(JSON.stringify(parcel())));
    const result = await new GLSGermanyTracker().fetch(NUMBER, '10115');
    expect(result.events?.length).toBeGreaterThan(0);
    expect(result.events?.some((event) => event.location)).toBe(true);
    expect(result.delivered_at).toBe('2026-09-08T09:00:00+02:00');
    // The remaining declared capabilities (eta, pickup_point, weight,
    // provider_code, destination_country) come from the shared parser and are covered by the
    // fixture-driven capability test in ../gls-ch/adapter.test.ts, opening_hours by ../gls-ch/shopHours.test.ts.
  });

  it("names the point of a parcel waiting in Spain, Portugal or Italy from that country's own tracker, once the group names none", async () => {
    const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
    const atShop = (owner: string, ...newer: JsonObject[]): JsonObject => ({ ...parcel(), signature: undefined,
      progressBar: newer.length ? parcel().progressBar : { statusInfo: 'DELIVEREDPS', statusText: 'Delivered at the ParcelShop' },
      owners: [{ type: 'REQUEST', code: 'DE01' }, { type: 'DELIVERY', code: owner }],
      history: [...newer, { date: '03-Mar-2026', time: '16:15', evtDscr: 'The parcel has been delivered at the Parcelshop (see Parcelshop information).' },
        { date: '03-Mar-2026', time: '09:10', evtDscr: 'The parcel is expected to be delivered during the day.' }] });
    const spanish = read('../gls-es/fixtures/delivered.json');
    spanish.found.tracking.shift();
    spanish.found.state = { code: 'receivedOnParcel', description: 'Received in GLS Point' };
    const page = (international: string) => `<table id="dettaglioSpedizioneRS"><tr><td><b>N. Spedizione:</b></td><td><span>ZZ900000001&nbsp;</span></td>
      <td><b>DDT:</b></td><td><span>PRIVATE</span></td></tr><tr><td id="inter"><strong>Rif. Internazionale:</strong> ${international}  </td></tr></table>`;
    const italian = read('../gls-it/fixtures/delivered.json');
    italian.tuStatus[0].history.splice(0, 5, { time: '12:45:00', date: '2026-03-04', evtDscr: 'Available for collection at GLS POINT.',
      note: 'Bar Example - VIA ESEMPIO 1/A - 199 - SAMPLE VILLAGE - (YY)', address: { city: 'Sample Village' } });
    const track = async (detail: JsonObject, national: Record<string, () => Response>) => {
      const asked: string[] = [];
      const result = await new GLSGermanyTracker({ fetcher: async (input) => {
        const url = new URL(String(input));
        if (url.pathname.includes('/GROUP/en/rstt029')) return Response.json({ tuStatus: [overview()] });
        if (url.pathname.includes('/GROUP/en/rstt028')) return Response.json(detail);
        asked.push(url.href);
        return national[url.host]?.() ?? new Response('down', { status: 503 });
      } }).fetch(NUMBER, '01234');
      return { asked, result };
    };
    const spain = { 'api.consignee.gls-spain.es': () => Response.json(spanish) };
    const inSpain = await track(atShop('ES01'), spain);
    expect(inSpain.result).toMatchObject({ current_stage: 'ready_for_pickup', timezone: 'Europe/Berlin',
      pickup_point: 'Example Point Shop\nExample Street 2\n99997 Point Town',
      pickup_hours: { time_zone: 'Europe/Madrid', week: [...Array.from({ length: 5 }, () => [['10:00', '20:00']]), null, null] } });
    expect(inSpain.result.events).toHaveLength(2);
    expect((await track(atShop('PT01'), spain)).result.pickup_point).toContain('Example Street 2');
    const italy = { 'www.gls-italy.com': () => new Response(page(NUMBER)), 'gls-group.com': () => Response.json(italian) };
    const inItaly = await track(atShop('IT01'), italy);
    expect(inItaly.result).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'Bar Example\nVIA ESEMPIO 1/A\n00199 SAMPLE VILLAGE (YY)' });
    expect(inItaly.asked.map((url) => new URL(url).searchParams.get('numero_spedizione') ?? new URL(url).searchParams.get('match')))
      .toEqual([NUMBER, 'ZZ900000001']);
    // Another parcel's page names nothing, and neither does a tracker that fails: the group's history stands.
    const other = await track(atShop('IT01'), { ...italy, 'www.gls-italy.com': () => new Response(page('99999999999')) });
    expect(other.asked).toHaveLength(1);
    for (const { result } of [other, await track(atShop('ES01'), {}), await track(atShop('IT01'), {})]) {
      expect(result).toMatchObject({ current_stage: 'ready_for_pickup' });
      expect(result).not.toHaveProperty('pickup_point');
    }
    // A parcel collected from the point keeps it. One on its round, brought to a door, or in another country asks nobody.
    const collected = { date: '04-Mar-2026', time: '10:00', evtDscr: 'The parcel has been delivered.' };
    const taken = (await track(atShop('ES01', collected), spain)).result;
    expect(taken).toMatchObject({ status: 'delivered', pickup_point: expect.stringContaining('Example Point Shop') });
    expect(taken).not.toHaveProperty('pickup_hours');
    const round = { ...atShop('ES01'), progressBar: { statusInfo: 'INDELIVERY' }, history: [{ date: '03-Mar-2026', time: '09:10', evtDscr: 'The parcel is expected to be delivered during the day.' }] };
    const door = { ...parcel(), owners: atShop('ES01').owners };
    for (const detail of [round, door, atShop('FI01')]) expect((await track(detail, spain)).asked).toEqual([]);
  });

  it('reads a parcel nobody took: the missed round, the wait at the ParcelShop, the collection, and the way back when it is not collected', async () => {
    const place = { countryName: 'Germany', city: 'Example Town', postalArea: { postalCodeDisplay: '01067' } };
    const row = (date: string, time: string, evtDscr: string): JsonObject => ({ date, time, evtDscr, address: place });
    const missed = [
      row('07-Sep-2026', '14:36', 'The parcel could not be delivered as the consignee was absent.'),
      row('07-Sep-2026', '08:12', 'The parcel is expected to be delivered during the day.'),
      row('07-Sep-2026', '04:05', 'The parcel has reached the parcel center.'),
      row('05-Sep-2026', '19:48', 'The parcel was handed over to GLS.'),
    ];
    const waiting = [row('07-Sep-2026', '17:20', 'The parcel has been delivered at the Parcelshop (see Parcelshop information).'), ...missed];
    const track = async (statusInfo: string, history: JsonObject[], more: JsonObject = {}) => {
      const detail = { ...parcel(), signature: undefined, progressBar: { statusInfo, statusText: statusInfo }, history, ...more };
      const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ tuStatus: [overview()] })).mockResolvedValueOnce(Response.json(detail));
      return new GLSGermanyTracker({ fetcher }).fetch(NUMBER, '01067');
    };
    const absent = await track('NOTDELIVERED', missed);
    expect(absent).toMatchObject({ current_stage: 'failed_attempt', last_update: '2026-09-07T14:36:00+02:00', receiver_name: 'Jane Example' });
    expect(absent.events?.map((event) => [event.stage, event.location])).toEqual(
      ['failed_attempt', 'out_for_delivery', 'in_transit', 'accepted'].map((stage) => [stage, '01067 Example Town, Germany']));
    expect(absent).not.toHaveProperty('delivered_at');
    const ready = await track('DELIVEREDPS', waiting);
    expect(ready).toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(ready).not.toHaveProperty('delivered_at');
    const collected = await track('DELIVERED', [row('09-Sep-2026', '11:02', 'The parcel has been delivered.'), ...waiting]);
    expect(collected).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-09-09T11:02:00+02:00' });
    const back = await track('NOTDELIVERED', [row('18-Sep-2026', '09:30', 'The parcel has been returned to sender.'), ...waiting]);
    expect(back.events?.map((event) => event.stage)).toEqual(['exception', 'ready_for_pickup', 'failed_attempt', 'out_for_delivery', 'in_transit', 'accepted']);
    const unaddressed = await track('NOTDELIVERED', [row('08-Sep-2026', '07:10',
      'The parcel is stored in the parcel center. It cannot be delivered as further address information is needed.'), ...missed]);
    expect(unaddressed.events?.[0]).toMatchObject({ stage: 'exception', time: '2026-09-08T07:10:00+02:00' });
  });

  it('retains the Swiss delivery owner from the overview when detail omits it', async () => {
    const overview = parcel();
    (overview.owners as JsonObject[]).push({ type: 'DELIVERY', code: 'CH01' });
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ tuStatus: [overview] })))
      .mockResolvedValueOnce(new Response(JSON.stringify(parcel())));
    await expect(new GLSGermanyTracker().fetch(NUMBER, '8000')).resolves.toMatchObject({
      delivery_carrier: 'swiss-post', delivery_tracking_number: NUMBER,
    });
  });

  it('rejects a different detail shipment', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ tuStatus: [parcel()] })))
      .mockResolvedValueOnce(new Response(JSON.stringify(parcel('99999999999'))));
    await expect(new GLSGermanyTracker().fetch(NUMBER, '10115')).rejects.toThrow('different shipment');
  });

  it('reads a number GLS files under its Track ID alone, and its details only once they name it', async () => {
    const filed = () => Response.json({ tuStatus: [{ ...parcel('AB12CD34'), references: [] }] });
    const named = { ...parcel('AB12CD34'), references: [{ type: 'PARCELNUMBER', name: '', value: `${NUMBER}8` }] };
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(filed())
      .mockResolvedValueOnce(filed()).mockResolvedValueOnce(Response.json(named))
      .mockResolvedValueOnce(filed()).mockResolvedValueOnce(Response.json({ ...parcel('AB12CD34'), references: [] }));
    const tracker = new GLSGermanyTracker({ fetcher });
    await expect(tracker.fetch(`${NUMBER}8`, '')).resolves.toMatchObject({ status: 'delivered', summary_only: true });
    await expect(tracker.fetch(`${NUMBER}8`, '10115')).resolves.toMatchObject({ status: 'delivered', timezone: 'Europe/Berlin' });
    expect(String(fetcher.mock.calls[2]![0])).toContain('/rstt028/AB12CD34?');
    await expect(tracker.fetch(`${NUMBER}8`, '10115')).rejects.toThrow('different shipment');
  });

  it('rejects a different overview before sending the postcode', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ tuStatus: [parcel('99999999999')] })));
    await expect(new GLSGermanyTracker().fetch(NUMBER, '10115')).rejects.toThrow('different shipment');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([['1012 ab', '1012 AB'], ['SW1A  1AA', 'SW1A 1AA'], ['00-001', '00-001'], [' 8000 ', '8000'],
    ['CH-8000', '8000'], ['fl-9490', '9490'], ['LI 9490', '9490'], ['CH8000', '8000']])(
    'sends the postcode of another country GLS delivers in: %s',
    async (typed, sent) => {
      const fetcher = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ tuStatus: [parcel()] }))
        .mockResolvedValueOnce(Response.json(parcel()));
      await new GLSGermanyTracker({ fetcher }).fetch(NUMBER, typed);
      expect(new URL(String(fetcher.mock.calls[1]![0])).searchParams.get('postalCode')).toBe(sent);
    },
  );

  it.each(['12', 'ABCDE', '1'.repeat(13), '75001/2'])('rejects invalid postcode %s before the network request', async (postcode) => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(new GLSGermanyTracker({ fetcher }).fetch(NUMBER, postcode)).rejects.toThrow('requires the recipient postcode');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([NUMBER, 'AB12CD34'])('answers %s without a postcode with the overview alone, as a summary', async (number) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ tuStatus: [parcel()] }));
    const result = await new GLSGermanyTracker({ fetcher }).fetch(number, ' ');
    expect(result).toMatchObject({ status: 'delivered', summary_only: true, timezone: 'Europe/Berlin' });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(new URL(String(fetcher.mock.calls[0]![0])).pathname).toMatch(/\/rstt029$/);
  });

  it('is filed by recognition without a postcode for a Track ID, wherever the caller is, and for a parcel number, whose form still asks it', () => {
    const glsGermany = (number: string, countryHint?: string) =>
      recognitionCandidates(number, { countryHint }).find((candidate) => candidate.carrier === 'gls-de');
    for (const countryHint of ['BE', 'CH', 'DE', undefined]) {
      expect(glsGermany('AB12CD34', countryHint)).toMatchObject({ needsInput: null });
      expect(glsGermany('ABCDEF', countryHint)).toMatchObject({ needsInput: null });
      expect(glsGermany('12345678901', countryHint)).toMatchObject({ needsInput: null });
    }
    expect(() => normalizeCarrierInputs('gls-de', '12345678901', '', '')).toThrow(MissingCarrierInputError);
    expect(hasDirectHandoffAdapter('gls-de', '12345678901')).toBe(false);
  });

  it('resolves a printed 12-digit number to its matching 11-digit parcel and preserves the Swiss postcode', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ tuStatus: [parcel('99999999999'), parcel()] })))
      .mockResolvedValueOnce(new Response(JSON.stringify(parcel())));
    const result = await new GLSGermanyTracker().fetch(`${NUMBER}8`, ' 8000 ');
    expect(result.events).toHaveLength(2);
    const detail = new URL(String(fetcher.mock.calls[1]![0]));
    expect(detail.pathname).toContain(`/rstt028/${NUMBER}`);
    expect(detail.searchParams.get('postalCode')).toBe('8000');
  });

  it('calls a GLS Netherlands number the overview files under another parcel number inconclusive without a postcode', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ tuStatus: [parcel('99999999999')] }));
    const tracker = new GLSGermanyTracker({ fetcher });
    await expect(tracker.fetch('12345678901234', '')).rejects.toMatchObject({ kind: 'indeterminate', reason: 'filed_under_other_number' });
    await expect(tracker.recognizes('12345678901234')).rejects.toMatchObject({ kind: 'indeterminate', reason: 'filed_under_other_number' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    // The `00` form, which GLS echoes, still has to match.
    await expect(tracker.fetch('00123456789012', '10115')).rejects.toThrow('different shipment');
  });

  it('reads a GLS Netherlands number from the detail of the number GLS files it under, which has to name it', async () => {
    const named = (value: string) => ({ ...parcel('99999999999'), references: [
      { type: 'UNITNO', name: 'Parcel number:', value: '99999999999' },
      { type: 'GLSREF', name: 'Netherlands parcel number', value },
    ] });
    const refused = (code: string) => () => Response.json({ lastError: code }, { status: 404 });
    let answer = () => Response.json(named('12345678901234'));
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => String(input).includes('/rstt029')
      ? Response.json({ tuStatus: [parcel('99999999999')] }) : answer());
    const tracker = new GLSGermanyTracker({ fetcher });
    await expect(tracker.fetch('12345678901234', '10115')).resolves.toMatchObject({ status: 'delivered', timezone: 'Europe/Berlin' });
    const detail = new URL(String(fetcher.mock.calls[1]![0]));
    expect(detail.pathname).toContain('/rstt028/99999999999');
    expect(detail.searchParams.get('postalCode')).toBe('10115');
    // Another parcel's number, or a refusal of the number GLS named, says nothing of the one asked.
    for (const reply of [() => Response.json(named('12345678901235')), refused('E609'), refused('E000')]) {
      answer = reply;
      await expect(tracker.fetch('12345678901234', '10115')).rejects.toMatchObject({ kind: 'indeterminate', reason: 'filed_under_other_number' });
    }
  });

  it('does not accept a different 11-digit parcel for a printed number', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ tuStatus: [parcel('99999999999')] })));
    await expect(new GLSGermanyTracker().fetch(`${NUMBER}8`, '8000')).rejects.toThrow('different shipment');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('verifies numeric GLS recognition against the official overview', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ tuStatus: [parcel()] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ tuStatus: [] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ tuStatus: [parcel('99999999999')] })));
    const tracker = new GLSGermanyTracker();
    await expect(tracker.recognizes(`${NUMBER}8`)).resolves.toBe(true);
    expect(String(fetcher.mock.calls[0]![0])).toContain('/DE/en/rstt029');
    await expect(tracker.recognizes(NUMBER)).resolves.toBe(false);
    await expect(tracker.recognizes(NUMBER)).rejects.toThrow('different shipment');
  });

  it('refuses an overview naming another Track ID before recognizing it or sending the postcode', async () => {
    const other = { ...parcel(), references: [{ type: 'TRACKID', name: '', value: 'ZZ9ZZ99Z' }] };
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ tuStatus: [other] }));
    const tracker = new GLSGermanyTracker({ fetcher });
    await expect(tracker.recognizes('AB12CD34')).rejects.toThrow('different shipment');
    await expect(tracker.fetch('AB12CD34', '10115')).rejects.toThrow('different shipment');
    expect(fetcher).toHaveBeenCalledTimes(2);
    // The numeric parcel number alone is the translation GLS gives.
    fetcher.mockImplementation(async () => Response.json({ tuStatus: [parcel()] }));
    await expect(tracker.recognizes('AB12CD34')).resolves.toBe(true);
  });

  it('recognizes a Track ID of eight letters, which GLS translates to its parcel number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ tuStatus: [parcel()] }));
    await expect(new GLSGermanyTracker({ fetcher }).recognizes('ABCDEFGH')).resolves.toBe(true);
    expect(new URL(String(fetcher.mock.calls[0]![0])).searchParams.get('match')).toBe('ABCDEFGH');
  });

  it('asks the details for the Track ID itself when GLS keeps it as the parcel number', async () => {
    // As for a GLS Denmark parcel: no translation, no owner, the Danish numbers only as references.
    const trackId = 'AB1CDEFG';
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ tuStatus: [{ ...parcel(trackId), owners: [] }] }))
      .mockResolvedValueOnce(Response.json(parcel(trackId)));
    await expect(new GLSGermanyTracker({ fetcher }).fetch(trackId.toLowerCase(), '1000'))
      .resolves.toMatchObject({ status: 'delivered', timezone: 'Europe/Berlin' });
    const detail = new URL(String(fetcher.mock.calls[1]![0]));
    expect(detail.pathname).toContain(`/rstt028/${trackId}`);
    expect(detail.searchParams.get('postalCode')).toBe('1000');
    expect(detail.searchParams.has('tuOwnerCode')).toBe(false);
  });

  it('keeps the positional timeout the carrier-detection route passes', async () => {
    const tracker = new GLSGermanyTracker(5_000);
    expect(tracker.timeoutMs).toBe(5_000);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ tuStatus: [parcel()] })));
    await expect(tracker.recognizes(NUMBER)).resolves.toBe(true);
  });

  it('recognizes the official expired-number response', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ lastError: 'E000' }), { status: 404 }));
    await expect(new GLSGermanyTracker().fetch(NUMBER, '10115')).rejects.toMatchObject({ name: 'GLSGermanyTrackingError', status: 404 });
    // An answer is never sent again.
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each(['E609', 'E800'])('answers with the overview\'s status when GLS does not match the postcode (%s), and says so', async (lastError) => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ tuStatus: [overview()] }))
      .mockResolvedValueOnce(Response.json({ lastError }, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ tuStatus: [overview()] }));
    const tracker = new GLSGermanyTracker({ fetcher });
    const refused = await tracker.fetch(NUMBER, '8001');
    expect(refused).toMatchObject({ status: 'delivered', summary_only: true, timezone: 'Europe/Berlin', dpd_postcode_verified: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
    // The same answer as without a postcode.
    expect({ ...await tracker.fetch(NUMBER, ''), dpd_postcode_verified: false }).toEqual(refused);
  });

  it('asks for the postcode again when GLS does not match it and the overview has no status', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ tuStatus: [{ ...overview(), progressBar: { level: 0, statusBar: [] } }] }))
      .mockResolvedValueOnce(Response.json({ lastError: 'E609' }, { status: 404 }));
    await expect(new GLSGermanyTracker({ fetcher }).fetch(NUMBER, '8001'))
      .rejects.toMatchObject({ kind: 'input_required', field: 'postcode', reason: 'postcode_mismatch', provider: 'GLS Germany' });
  });

  it.each([
    ['another GLS code', JSON.stringify({ lastError: 'E206' }), /not-found reply \(E206\)$/],
    ['no GLS code', JSON.stringify({ message: 'Not Found' }), /not-found reply$/],
    ['a page instead of GLS\'s reply', '<html><body>Not Found</body></html>', /not-found reply$/],
  ])('keeps a detail 404 with %s inconclusive, naming the code', async (_case, body, message) => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ tuStatus: [parcel()] }))
      .mockResolvedValueOnce(new Response(body, { status: 404 }));
    await expect(new GLSGermanyTracker({ fetcher }).fetch(NUMBER, '8001')).rejects.toMatchObject({ kind: 'indeterminate', status: 404, message: expect.stringMatching(message) });
  });

  it('reads the overview\'s 404 for a number GLS does not know as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ lastError: 'E206' }, { status: 404 }));
    const tracker = new GLSGermanyTracker({ fetcher });
    await expect(tracker.fetch(NUMBER, '8001')).rejects.toMatchObject({ name: 'GLSGermanyTrackingError', status: 404 });
    await expect(tracker.recognizes(NUMBER)).resolves.toBe(false);
  });

  it('keeps an overview 404 other than an expired or unknown parcel inconclusive', async () => {
    // E138 carries the words of an unknown number and comes for hours at a time for parcels GLS has just shown.
    for (const lastError of ['E609', 'E138']) {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ lastError }, { status: 404 }));
      await expect(new GLSGermanyTracker({ fetcher }).fetch(NUMBER, '8001')).rejects.toMatchObject({ kind: 'indeterminate', status: 404 });
    }
  });

  it('sends a request that hangs once more, inside the budget', async () => {
    fakeBudgetClock();
    const { fetcher, ended } = delayedFetcher([
      { afterMs: Infinity },
      { afterMs: 300, reply: () => Response.json({ tuStatus: [parcel()] }) },
      { afterMs: 200, reply: () => Response.json(parcel()) },
    ]);
    const lookup = new GLSGermanyTracker({ fetcher }).fetch(NUMBER, '10115');
    await vi.advanceTimersByTimeAsync(15_500);
    await expect(lookup).resolves.toMatchObject({ status: 'delivered' });
    // Half of the 30-second default budget, then the retry and the detail request within the rest.
    expect(ended).toEqual([15_000, 15_300, 15_500]);
  });

  it.each([403, 429, 503])('keeps HTTP %i visible as an upstream error', async (status) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status }));
    await expect(new GLSGermanyTracker().fetch(NUMBER, '10115')).rejects.toMatchObject({ name: 'UpstreamHttpError', status });
  });
});

// Two histories as GLS words them in English, the delivery's and the express service's, at invented places.
const row = (date: string, time: string, evtDscr: string, city?: string) => ({ date, time, evtDscr, ...(city ? { address: { countryName: 'Germany', city } } : {}) });
const DELIVERY = [
  row('2026-12-17', '09:23:21', 'The parcel has been delivered / dropped off.', 'Sampletown'),
  row('2026-12-17', '06:16:18', 'The parcel is expected to be delivered during the day.', 'Sampletown'),
  row('2026-12-17', '05:45:25', 'The parcel has reached the parcel center.', 'Sampletown'),
  row('2026-12-16', '11:15:53', 'Failed locker booking: Redirection to Parcelshop', 'Exampleburg'),
  row('2026-12-16', '04:15:33', 'The parcel has reached the parcel center.', 'Exampleburg'),
  row('2026-12-15', '22:51:04', 'The parcel has left the parcel center.', 'Exampleburg'),
  row('2026-12-15', '14:29:14', 'The parcel was handed over to GLS.', 'Exampleburg'),
  row('2026-12-15', '09:19:06', 'The parcel data was entered into the GLS IT system; the parcel was not yet handed over to GLS.'),
];
const EXPRESS = [
  row('2026-12-17', '08:20:00', 'The parcel has been delivered.', 'Sampletown'),
  row('2026-12-17', '06:44:00', 'The express parcel is in the delivery vehicle and will be delivered at the agreed time.', 'Sampletown'),
  row('2026-12-17', '06:12:00', 'The express parcel has reached the destination center.', 'Sampletown'),
  row('2026-12-17', '02:09:00', 'The express parcel has left the hub.', 'Hubville'),
  row('2026-12-17', '00:31:00', 'The express parcel has reached the hub.', 'Hubville'),
  row('2026-12-16', '20:52:00', 'The express parcel has left the start center.', 'Exampleburg'),
  row('2026-12-16', '15:56:39', 'The parcel was handed over to GLS.', 'Exampleburg'),
  row('2026-12-16', '09:15:26', 'The parcel data was entered into the GLS IT system; the parcel was not yet handed over to GLS.'),
];

describe('GLS Germany in the reader\'s language', () => {
  const withHistory = (history: readonly object[]) => ({ ...parcel(), progressBar: { statusInfo: 'DELIVERED', statusText: 'Delivered' }, history });
  const answering = (history: readonly object[]) => vi.fn<typeof fetch>().mockImplementation(async (url) => (
    String(url).includes('/rstt029') ? Response.json({ tuStatus: [withHistory(history)] }) : Response.json(withHistory(history))));
  const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
  const policy = sameInstantIdentityPolicy('gls-de', { supportsScanMatching: true })!;
  const scan = (description: string, location = 'Germany Sampletown', providerCode = '') => ({ stage: 'in_transit', description, location, providerCode });

  it('reads the reply in English and words each scan as the service words it in the reader\'s language, with the same stages and places', async () => {
    const english = await carrier(answering(DELIVERY)).track({ number: NUMBER, postcode: '10115' });
    const german = await carrier(answering(DELIVERY)).track({ number: NUMBER, postcode: '10115', language: 'de-DE' });
    expect(german.events!.map((event) => event.description)).toEqual([
      'Das Paket wurde erfolgreich zugestellt (abgestellt / eingeworfen).',
      'Das Paket wird voraussichtlich im Laufe des Tages zugestellt.',
      'Das Paket ist im Paketzentrum eingetroffen.',
      'Fehlerhafte Lockerbuchung: Umverfügung zum Paketshop',
      'Das Paket ist im Paketzentrum eingetroffen.',
      'Das Paket hat das Paketzentrum verlassen.',
      'Das Paket wurde durch GLS übernommen.',
      'Die Paketdaten wurden im GLS IT-System erfasst; das Paket wurde noch nicht an GLS übergeben.',
    ]);
    expect(german).toEqual({ ...english, last_status_text: german.events![0]!.description,
      events: english.events!.map((event, index) => ({ ...event, description: german.events![index]!.description })) });
    // A locker GLS could not book sends the parcel on to a ParcelShop it has not reached.
    expect(english.events!.map((event) => event.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'in_transit', 'in_transit', 'in_transit', 'accepted', 'registered']);
    const french = await carrier(answering(DELIVERY)).track({ number: NUMBER, postcode: '10115', language: 'fr' });
    expect(french.events!.map((event) => event.description)).toEqual([
      'Le colis est livré.', 'Le colis est en cours de livraison.', "Le colis est en cours d'acheminement.",
      'Failed locker booking: Redirection to Parcelshop', "Le colis est en cours d'acheminement.",
      "Le colis a été expédié, il est en cours d'acheminement.", 'Votre colis est remis à GLS.', "Le colis n'est pas encore remis à GLS.",
    ]);
    // The Spanish hand-over reads as the registration, so it stays English.
    const spanish = await carrier(answering(DELIVERY)).track({ number: NUMBER, postcode: '10115', language: 'es-ES' });
    expect(spanish.events!.slice(-2).map((event) => event.description)).toEqual(['The parcel was handed over to GLS.',
      'Los datos de las parcelas se introducen en el sistema GLS; el paquete aún no fue entregado a GLS.']);
  });

  it('reads the express service\'s hubs as transit and its delivery vehicle as the round, in any language', async () => {
    const english = await carrier(answering(EXPRESS)).track({ number: NUMBER, postcode: '10115' });
    expect(english.events!.map((event) => event.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'in_transit', 'in_transit', 'in_transit', 'accepted', 'registered']);
    const polish = await carrier(answering(EXPRESS)).track({ number: NUMBER, postcode: '10115', language: 'pl' });
    expect(polish.events!.map((event) => event.description)).toEqual([
      'Paczka doręczona', 'Paczka ekspresowa w doreczeniu', 'Paczka ekspresowa zarejestrowana w filii doreczajacej GLS',
      'Paczka ekspresowa zarejestrowana w sortowni', 'Paczka ekspresowa zarejestrowana w sortowni', 'Paczka ekspresowa wyjechala z filii GLS',
      'Paczka została przekazana GLS', 'Nadawca nadał numer paczce - paczka nie została jeszcze przekazana kurierowi GLS',
    ]);
    expect(polish.events!.map((event) => event.stage)).toEqual(english.events!.map((event) => event.stage));
    const italian = await carrier(answering(EXPRESS)).track({ number: NUMBER, postcode: '10115', language: 'it_IT' });
    expect(italian.events!.slice(1, 6).map((event) => event.description)).toEqual(['In consegna', 'Spedizione arrivata nella sede GLS locale',
      'In transito.', 'In transito.', 'Partita dalla sede mittente. In transito.']);
    const portuguese = await carrier(answering(EXPRESS)).track({ number: NUMBER, postcode: '10115', language: 'pt-BR' });
    expect(portuguese.last_status_text).toBe('A encomenda foi entregue.');
  });

  it('words a summary without the postcode too, and in English for a reader of any other language, always asking in English', async () => {
    const fetcher = answering(DELIVERY);
    for (const [language, wording] of [['de', 'Das Paket wurde erfolgreich zugestellt (abgestellt / eingeworfen).'],
      ['PT', 'A encomenda foi entregue / deixada.'], ['nl-NL', 'The parcel has been delivered / dropped off.'],
      ['en-GB', 'The parcel has been delivered / dropped off.'], [undefined, 'The parcel has been delivered / dropped off.'],
      ['german', 'The parcel has been delivered / dropped off.']] as const) {
      await expect(carrier(fetcher).track({ number: NUMBER, postcode: '10115', language })).resolves.toMatchObject({ last_status_text: wording });
    }
    await expect(carrier(fetcher).track({ number: NUMBER, language: 'it' })).resolves.toMatchObject({ summary_only: true,
      last_status_text: "Spedizione consegnata/lasciata all'indirizzo" });
    expect(fetcher.mock.calls.every(([url]) => String(url).includes('/GROUP/en/'))).toBe(true);
  });

  it('words each sentence of the table in each language, which reads as its English, and either takes over the row stored in the other', () => {
    for (const [english, worded] of Object.entries(GLS_SENTENCES)) {
      expect(glsWording(english, 'en')).toBe(english);
      expect(glsEnglish(english)).toEqual([english]);
      for (const language of GLS_LANGUAGES) {
        const sentence = glsWording(english, language);
        expect(sentence, `${language} ${english}`).toBe(worded[language] ?? english);
        if (sentence === english) continue;
        expect(sentence, sentence).not.toMatch(/^#|[´`]|\s[.,]|^\s|\s$/);
        expect(glsEnglish(sentence), sentence).toContain(english);
        expect(glsWording(english.toUpperCase().replace(/\s+/g, '  '), language)).toBe(sentence);
        for (const carrierId of ['gls-de', 'gls-ch', 'gls-at', 'gls-pl']) {
          expect(statusMapAnswer({ carrier: carrierId, description: sentence }), `${carrierId} ${sentence}`)
            .toEqual(statusMapAnswer({ carrier: carrierId, description: english }));
        }
        expect(policy.matches!(scan(sentence), scan(english)), sentence).toBe(true);
        expect(policy.matches!(scan(english), scan(sentence)), sentence).toBe(true);
      }
    }
  });

  it('keeps a sentence the service gives only in English, or words as another step, in English', () => {
    for (const [english, language] of [['The parcel was released by customs.', 'de'], ['The parcel has been picked up from the ParcelShop.', 'fr'],
      ['The parcel was handed over to GLS.', 'es'], ['The parcel was provided by the sender for collection by GLS.', 'fr'],
      ['The parcel was provided by the sender for collection by GLS.', 'pt'],
      ['The parcel is stored in the parcel center. It cannot be delivered as further address information is needed.', 'pt'],
      ['The changed delivery option has been saved in the GLS system and will be implemented as requested.', 'pl'],
      ['The parcel has arrived at the GLS partner company.', 'it'], ['#The parcel has been picked up from the ParcelShop.', 'de']] as const) {
      expect(glsWording(english, language), `${language} ${english}`).toBe(english);
    }
    expect(glsEnglish('The parcel was released by customs.')).toEqual([]);
    expect(glsEnglish('Zxq.')).toEqual([]);
  });

  it('lets a scan worded in another language take over its row only for the same sentence, place and code', () => {
    const stored = scan('The parcel has been delivered / dropped off.');
    expect(policy.matches!(scan('Le colis est livré.'), stored)).toBe(true);
    expect(policy.matches!(scan('Das Paket wurde erfolgreich zugestellt (abgestellt / eingeworfen).'), stored)).toBe(true);
    // German words the two deliveries apart.
    expect(policy.matches!(scan('Das Paket wurde erfolgreich zugestellt.'), stored)).toBe(false);
    expect(policy.matches!(scan('Le colis est livré.', 'Germany Otherville'), stored)).toBe(false);
    // The place's postcode, which only one of the two gives, leaves it the same place.
    expect(policy.matches!(scan('Le colis est livré.', 'Germany Sampletown, 99999'), stored)).toBe(true);
    expect(policy.matches!(scan('Le colis est livré.', 'Germany Sampletown', '3.0'), { ...stored, providerCode: '4.0' })).toBe(false);
    expect(policy.matches!(scan('Le colis est livré.', 'Germany Sampletown', '3.0'), stored)).toBe(true);
    expect(policy.matches!(scan('Paczka doręczona'), scan('Le colis est livré.'))).toBe(true);
    expect(policy.matches!(scan('The parcel was released by customs.'), scan('Zxq.'))).toBe(false);
    expect(policy.matches!(stored, stored)).toBe(false);
    // The same words at a place stored with its country before its town, with a postcode or not.
    expect(policy.matches!(scan(stored.description, 'Sampletown, Germany'), stored)).toBe(true);
    expect(policy.matches!(scan(stored.description, '99999 Sampletown, Germany'), stored)).toBe(true);
    expect(policy.matches!(scan('Le colis est livré.', '99999 Sampletown, Germany'), scan(stored.description, 'Germany Sampletown, 99999'))).toBe(true);
    expect(policy.matches!(scan(stored.description, '99999 Sampletown, Germany'), scan(stored.description, 'Germany Sampletown, 88888'))).toBe(false);
    expect(policy.matches!(scan(stored.description, 'Otherville, Germany'), stored)).toBe(false);
    expect(policy.matches!(scan('The parcel was handed over to GLS.', 'Sampletown, Germany'), stored)).toBe(false);
    for (const carrierId of ['gls-ch', 'gls-at', 'gls-pl']) {
      const other = sameInstantIdentityPolicy(carrierId, { supportsScanMatching: true })!;
      expect(other).toMatchObject({ sourceCarrierId: carrierId, storedSources: [carrierId], matchEachScan: true });
      expect(other.matches!(scan('Spedizione consegnata'), scan('The parcel has been delivered.'))).toBe(true);
    }
  });

  it('records the templated sentences in each language with the template of their English', () => {
    const translated = statuses.entries.filter((entry) => 'english' in entry);
    expect(translated.length).toBeGreaterThan(0);
    for (const entry of translated) {
      const { wording, language, english, template } = entry as { wording: string; language: 'de'; english: string; template: string };
      expect(glsWording(english, language), wording).toBe(wording);
      expect(scanTemplate('gls-de', { description: wording }), wording).toEqual({ id: template, language });
      expect(scanTemplate('gls-at', { description: wording }), wording).toEqual({ id: template, language });
      expect(statusMapAnswer({ carrier: 'gls-de', description: wording }), wording).toEqual({ kind: 'mapped', stage: entry.stage });
      expect(scanTemplate('gls-de', { description: english })).toEqual({ id: template, language: 'en' });
    }
  });
});
