import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { activeRequirements } from '../../core/catalog/index.js';
import { normalizeCarrierInputs } from '../../core/catalog/inputs.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { IndeterminateError, InputRequiredError, NoHistoryError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { UniversalTracker } from '../../providers/universal.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, IDEXPRESS_ATTEST_API, IDEXPRESS_CHECK_API, IdExpressTracker } from './adapter.js';
import { normalizeIdExpressNumber, parseIdExpress, parseIdExpressCheck } from './parser.js';

const DELIVERED = 'IDE9900000000001';
const IN_TRANSIT = 'IDS9900000000002';
// Made-up phone digits: no test reaches the site.
const DIGITS = '0042';

type Row = Record<string, unknown>;
type Reply = Row & { data: (Row & { scanLineVOS: Row[] })[] };

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const changed = (name: string, change: (reply: Reply) => void) => {
  const reply = fixture(name);
  change(reply);
  return reply;
};
const checked = (listing: 'valid' | 'invalid', number = DELIVERED) => changed(`check-${listing}`, (body) => {
  const lists = body.data as unknown as Record<string, Row[]>;
  lists[listing]![0]!.requestNumber = number;
});
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
const refused = () => reply(fixture('refused'), { status: 400 });
/** A site answering the check and the lookup with the given replies. */
const site = (lookup: () => Response | Promise<Response>, check: () => Response | Promise<Response> = () => reply(checked('valid'))) =>
  vi.fn<typeof fetch>(async (input) => String(input).startsWith(IDEXPRESS_CHECK_API) ? check() : lookup());
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const urls = (fetcher: ReturnType<typeof site>) => fetcher.mock.calls.map(([input]) => String(input));

describe('ID Express HTTP adapter', () => {
  it('asks the page’s lookup for the whole waybill with the phone digits, with the page’s headers and UTC, through the supplied transport', async () => {
    const fetcher = site(() => reply(fixture('in-transit')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new IdExpressTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch({ number: ' ids 9900-0000-0000-2 ', phoneDigits: ` ${DIGITS} ` }, { budgetMs: 30_000.5 }))
      .resolves.toMatchObject({ current_stage: 'exception' });
    expect(urls(fetcher)).toEqual([`${IDEXPRESS_ATTEST_API}/${IN_TRANSIT},${DIGITS}`]);
    const [[, init]] = fetcher.mock.calls as [[string, RequestInit]];
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      'User-Agent': 'SyntheticHost/1.0', 'Accept-Language': 'en-US', 'X-Platform-Type': 'Website', Timezone: 'GMT+0000',
    } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'idexpress', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, null, '', '  ', '123', '12345', 'abcd', '１２３４'])('asks only the check without digits, given %j, and asks for them for a waybill it holds', async (phoneDigits) => {
    const fetcher = site(() => reply(fixture('delivered')));
    const failure = await carrier(fetcher).track({ number: DELIVERED, phoneDigits }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(InputRequiredError);
    expect(failure).toMatchObject({ kind: 'input_required', field: 'phoneDigits', reason: 'parcel_found' });
    expect((failure as Error).message).toMatch(/last four digits/);
    expect(urls(fetcher)).toEqual([`${IDEXPRESS_CHECK_API}/${DELIVERED}`]);
  });

  it('reads a waybill the check does not show, unknown or past its tracking window, as inconclusive, with or without digits', async () => {
    for (const phoneDigits of [undefined, DIGITS]) {
      const fetcher = site(refused, () => reply(checked('invalid')));
      const failure = await carrier(fetcher).track({ number: DELIVERED, phoneDigits }).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(IndeterminateError);
      expect(failure).toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
      expect(urls(fetcher).at(-1)).toBe(`${IDEXPRESS_CHECK_API}/${DELIVERED}`);
    }
  });

  it('takes the lookup’s own word that it does not show the waybill, without asking the check', async () => {
    const message = (checked('invalid').data as unknown as Record<string, Row[]>).invalid![0]!.errorMessage;
    const fetcher = site(() => reply({ message }, { status: 400 }));
    await expect(carrier(fetcher).track({ number: DELIVERED, phoneDigits: DIGITS })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    expect(urls(fetcher)).toEqual([`${IDEXPRESS_ATTEST_API}/${DELIVERED},${DIGITS}`]);
  });

  it('asks for the digits again when the lookup refuses them for a waybill the check holds, without repeating them', async () => {
    const fetcher = site(refused);
    const failure = await carrier(fetcher).track({ number: DELIVERED, phoneDigits: DIGITS }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(InputRequiredError);
    expect(failure).toMatchObject({ kind: 'input_required', field: 'phoneDigits', reason: 'phone_digits_mismatch' });
    expect(JSON.stringify({ ...failure as object, message: (failure as Error).message })).not.toContain(DIGITS);
    expect(urls(fetcher)).toEqual([`${IDEXPRESS_ATTEST_API}/${DELIVERED},${DIGITS}`, `${IDEXPRESS_CHECK_API}/${DELIVERED}`]);
    // The refusal with HTTP 500 reads the same.
    const failing = site(() => reply(fixture('refused'), { status: 500 }));
    await expect(carrier(failing).track({ number: DELIVERED, phoneDigits: DIGITS })).rejects.toMatchObject({ reason: 'phone_digits_mismatch' });
  });

  it('reads each scan’s clock as UTC at Jakarta’s offset, the page’s sentence and the scanning branch, once, with the people beside the scans', () => {
    const result = parseIdExpress(fixture('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Paket sudah diterima', last_update: '2026-05-14T16:42:10+07:00', delivered_at: '2026-05-14T16:42:10+07:00',
      expected_delivery: null, sender_name: 'Sample Shop', receiver_name: 'Sample Recipient', receiver_address: 'SAMPLE DISTRICT, SAMPLE TOWN',
      signed_by: 'Sample Recipient', courier_name: 'Sample Courier' });
    expect(result.events!.map((event) => [event.time, event.description, event.location, event.provider_code, event.stage])).toEqual([
      ['2026-05-14T16:42:10+07:00', 'Paket sudah diterima', 'SAMPLE TOWN DC', '10', 'delivered'],
      ['2026-05-14T09:05:33+07:00', 'Dalam pengiriman', 'SAMPLE TOWN DC', '09', 'out_for_delivery'],
      // The operation type the page does not label is left out, and the repeated arrival is kept once.
      ['2026-05-14T03:11:02+07:00', 'Sampai di SAMPLE TOWN DC', 'SAMPLE TOWN DC', '05', 'in_transit'],
      ['2026-05-13T18:20:45+07:00', 'Dikirim ke SAMPLE TOWN DC', 'SAMPLE HUB', '04', 'in_transit'],
      ['2026-05-13T13:02:17+07:00', 'Sampai di SAMPLE HUB', 'SAMPLE HUB', '05', 'in_transit'],
      ['2026-05-12T17:48:00+07:00', 'Picked Up', 'SAMPLE CITY DC', '00', 'accepted'],
      ['2026-05-12T10:15:00+07:00', 'Paket belum diserahkan ke pihak IDexpress', 'SAMPLE CITY DC', '67', 'registered'],
    ]);
    expect(result.events!.every((event) => event.stage_source === 'carrier_map')).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/Sample Picker|SAMPLE CITY"/);
    expect(viewerText(result)).not.toMatch(/Sample (?:Courier|Recipient)|0812|SAMPLE DISTRICT/);
    // Before the delivery the round's own courier is named, with the phone written after the name.
    const moving = parseIdExpress(changed('delivered', (reply) => { reply.data[0]!.scanLineVOS.splice(0, 1); }), DELIVERED);
    expect(moving).toMatchObject({ current_stage: 'out_for_delivery', courier_name: 'Sample Courier', courier_phone: '081200000000' });
    expect(moving).not.toHaveProperty('signed_by');
  });

  it('leaves a place holding a phone out of its sentence, and stages a delivery problem as an exception', () => {
    const result = parseIdExpress(fixture('in-transit'), IN_TRANSIT);
    expect(result).toMatchObject({ current_stage: 'exception', last_status_text: 'Masalah dalam pengiriman', last_update: '2026-06-02T15:31:12+07:00' });
    expect(result.delivered_at).toBeUndefined();
    expect(result.events!.map((event) => [event.description, event.location])).toEqual([
      ['Masalah dalam pengiriman', 'SAMPLE PORT DC'],
      ['Sampai di SAMPLE PORT DC', 'SAMPLE PORT DC'],
      ['Dikirim ke', 'SAMPLE MALL DROP POINT'],
      ['Paket telah di dropoff ke SAMPLE MALL DROP POINT', 'SAMPLE MALL DROP POINT'],
      ['Paket belum diserahkan ke pihak IDexpress', 'SAMPLE MALL DROP POINT'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/0812|Sample Agent|Alamat/);
  });

  it('orders the scans by their instants, newest first, and lets no newer scan keep an older delivery', () => {
    const reversed = parseIdExpress(changed('delivered', (body) => body.data[0]!.scanLineVOS.reverse()), DELIVERED);
    expect(reversed.events!.map((event) => event.provider_code)).toEqual(['10', '09', '05', '04', '05', '00', '67']);
    const returned = parseIdExpress(changed('delivered', (body) => {
      body.data[0]!.scanLineVOS.unshift({ ...body.data[0]!.scanLineVOS[0], recordTime: '2026-05-15 03:00:00', operationType: '19' });
    }), DELIVERED);
    expect(returned).toMatchObject({ current_stage: 'exception', last_status_text: 'Paket telah terdaftar untuk dikembalikan' });
    expect(returned.delivered_at).toBeUndefined();
    const cancelled = parseIdExpress(changed('in-transit', (body) => {
      body.data[0]!.scanLineVOS.unshift({ ...body.data[0]!.scanLineVOS[0], recordTime: '2026-06-03 01:00:00', operationType: '54',
        registerReasonBahasa: 'Permintaan pengirim' });
    }), IN_TRANSIT);
    expect(cancelled).toMatchObject({ current_stage: 'exception', last_status_text: 'Batal karena Permintaan pengirim' });
  });

  it('reads an empty answer as inconclusive, and a record without a labelled scan as one without history', async () => {
    await expect(carrier(site(() => reply({ code: 0, desc: '', total: 0, data: [] }))).track({ number: DELIVERED, phoneDigits: DIGITS }))
      .rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    expect(() => parseIdExpress(changed('delivered', (body) => { body.data[0]!.scanLineVOS = []; }), DELIVERED)).toThrow(NoHistoryError);
    expect(() => parseIdExpress(changed('delivered', (body) => {
      body.data[0]!.scanLineVOS = body.data[0]!.scanLineVOS.map((row) => ({ ...row, operationType: '31' }));
    }), DELIVERED)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('keeps the kinds of the other refusals and failures', async () => {
    const tracked = (lookup: () => Response, check?: () => Response) => carrier(site(lookup, check)).track({ number: DELIVERED, phoneDigits: DIGITS });
    await expect(tracked(() => reply({ message: 'Too many requests' }, { status: 400 }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracked(() => reply({ message: 'Parameter salah' }, { status: 400 }))).rejects.toMatchObject({ kind: 'schema' });
    await expect(tracked(() => reply({ message: 'internal error' }, { status: 500 }))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(tracked(() => new Response('<html><body>Server error</body></html>', { status: 500 }))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(tracked(() => reply({ code: 1, desc: 'Sistem sibuk' }))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(tracked(() => reply({ data: [] }))).rejects.toMatchObject({ kind: 'schema' });
    await expect(tracked(() => reply('', { status: 429 }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracked(() => reply('', { status: 503 }))).rejects.toMatchObject({ kind: 'maintenance' });
    // The check behind a refusal keeps its own failures.
    await expect(tracked(refused, () => reply('', { status: 429 }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracked(refused, () => reply({ message: 'Terlalu banyak permintaan' }, { status: 400 }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracked(refused, refused)).rejects.toMatchObject({ kind: 'schema' });
  });

  it('reads a page in place of the reply as a challenge, and a moved route as a transport failure', async () => {
    const tracked = (response: () => Response) => carrier(site(response)).track({ number: DELIVERED, phoneDigits: DIGITS });
    const page = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';
    await expect(tracked(() => new Response(page, { status: 403, headers: { 'Content-Type': 'text/html', 'cf-mitigated': 'challenge' } })))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracked(() => new Response(page, { headers: { 'Content-Type': 'text/html' } }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracked(() => new Response('<html><body>Home</body></html>', { headers: { 'Content-Type': 'text/html' } })))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracked(() => new Response('not json'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(tracked(() => new Response('404 page not found', { status: 404 }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracked(() => new Response(null, { status: 302, headers: { Location: '/elsewhere' } }))).rejects.toMatchObject({ kind: 'transport' });
    // The check without digits too.
    await expect(carrier(site(refused, () => new Response(page, { status: 403 }))).track({ number: DELIVERED }))
      .rejects.toMatchObject({ kind: 'challenge' });
  });

  it('asks once more after a request that does not reach the site', async () => {
    const answers = [() => { throw new TypeError('fetch failed'); }, () => reply(fixture('delivered'))];
    const fetcher = site(() => answers.shift()!());
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new IdExpressTracker({ fetcher, recorder }).fetch({ number: DELIVERED, phoneDigits: DIGITS }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ step: 'direct', outcome: 'transport' }));
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ step: 'retry', outcome: 'ok' }));
  });

  it('refuses an answer for another waybill and malformed replies', () => {
    expect(() => parseIdExpress(changed('delivered', (body) => { body.data[0]!.waybillNo = IN_TRANSIT; }), DELIVERED))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseIdExpress(changed('delivered', (body) => { body.data[0]!.scanLineVOS[3]!.waybillNo = IN_TRANSIT; }), DELIVERED))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseIdExpress(changed('delivered', (body) => { body.data[0]!.waybillNo = DELIVERED.toLowerCase(); }), DELIVERED).events).toHaveLength(7);
    for (const change of [
      (body: Reply) => { body.data[0]!.scanLineVOS[0]!.recordTime = '2026-05-14 24:00:00'; },
      (body: Reply) => { body.data[0]!.scanLineVOS[0]!.recordTime = '2026-05-14T09:42:10Z'; },
      (body: Reply) => { body.data[0]!.scanLineVOS[0]!.operationType = 10; },
      (body: Reply) => { body.data[0]!.scanLineVOS = 'none' as unknown as Row[]; },
      (body: Reply) => { body.data.push(body.data[0]!); },
      (body: Reply) => { body.data = {} as unknown as Reply['data']; },
    ]) {
      expect(() => parseIdExpress(changed('delivered', change), DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads the check’s lists by the whole waybill, skipping their entries without one', () => {
    expect(parseIdExpressCheck(checked('valid'), DELIVERED)).toBe('valid');
    expect(parseIdExpressCheck(checked('invalid'), DELIVERED)).toBe('invalid');
    expect(parseIdExpressCheck(checked('valid', DELIVERED.toLowerCase()), DELIVERED)).toBe('valid');
    expect(() => parseIdExpressCheck(checked('valid', IN_TRANSIT), DELIVERED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseIdExpressCheck(fixture('check-valid'), IN_TRANSIT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const body of [
      { code: 0, data: { valid: [{ requestNumber: '' }], invalid: [{ requestNumber: '' }] } },
      { code: 0, data: { valid: [{ requestNumber: DELIVERED }], invalid: [{ requestNumber: DELIVERED }] } },
      { code: 0, data: { valid: [{ requestNumber: 7 }] } },
      { code: 0, data: [] },
      { data: {} },
    ]) {
      expect(() => parseIdExpressCheck(body, DELIVERED), JSON.stringify(body)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('recognizes a waybill the check holds, without digits or history, and no other', async () => {
    const recognize = (check: () => Response, number = DELIVERED) => {
      const fetcher = site(refused, check);
      return { fetcher, answer: carrier(fetcher).recognize!(number, {}) };
    };
    const held = recognize(() => reply(checked('valid')));
    await expect(held.answer).resolves.toEqual({ known: true, lastActivityAt: null });
    expect(urls(held.fetcher)).toEqual([`${IDEXPRESS_CHECK_API}/${DELIVERED}`]);
    await expect(recognize(() => reply(checked('invalid'))).answer).resolves.toEqual({ known: false });
    await expect(recognize(() => new Response('<html><title>Just a moment...</title></html>', { status: 403 })).answer)
      .rejects.toMatchObject({ kind: 'challenge' });
    const other = recognize(() => reply(checked('valid')), 'JMX900000000017');
    await expect(other.answer).resolves.toEqual({ known: false });
    expect(other.fetcher).not.toHaveBeenCalled();
  });

  it('takes ID, a letter and twelve or thirteen digits only', () => {
    expect(normalizeIdExpressNumber(' ide-9900 0000 0000 1 ')).toBe(DELIVERED);
    expect(normalizeIdExpressNumber('IDV990000000001')).toBe('IDV990000000001');
    for (const number of ['IDE99000000001', 'IDE99000000000012', 'ID9900000000001', 'TKP01-SAMPLE', '9900000000001']) {
      expect(() => normalizeIdExpressNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    expect(detectCarrierMatch(DELIVERED)).toMatchObject({ carrier: 'idexpress', confidence: 'high' });
  });

  it('offers the phone digits as an optional input of four digits, which the catalog validates without repeating them', () => {
    expect(activeRequirements('idexpress', DELIVERED)).toMatchObject([{ field: 'phoneDigits', validator: 'phoneLastFour',
      optional: true, showsMore: true, pattern: '^[0-9]{4}$', maxLength: 4, inputMode: 'numeric' }]);
    expect(normalizeCarrierInputs('idexpress', DELIVERED, '', '', ` ${DIGITS} `)).toEqual({ trackingUrl: null, postcode: null, phoneDigits: DIGITS, houseNumber: null });
    expect(normalizeCarrierInputs('idexpress', DELIVERED, '', '')).toEqual({ trackingUrl: null, postcode: null, phoneDigits: null, houseNumber: null });
    for (const digits of ['123', '12345', '12a4']) {
      expect(() => normalizeCarrierInputs('idexpress', DELIVERED, '', '', digits)).toThrow(/last four digits/);
    }
  });

  it('gives the phone digits to its own lookup only: without them, or refused, the providers are asked without them', async () => {
    const asked = vi.spyOn(UniversalTracker.prototype, 'fetchSource');
    let lookup = () => reply(fixture('delivered'));
    const fetcher = vi.fn<typeof fetch>(async (input) => String(input).startsWith(IDEXPRESS_CHECK_API) ? reply(checked('valid'))
      : String(input).startsWith(IDEXPRESS_ATTEST_API) ? lookup() : new Response('unavailable', { status: 503 }));
    const tracker = createTracker({ fetcher, providers: ['ParcelsApp', 'Ship24', '17TRACK'], env: {
      SHIP24_API_KEY: 'synthetic', SEVENTEEN_TRACK_API_KEY: 'synthetic',
    } });
    await expect(tracker.track({ number: DELIVERED, phoneDigits: DIGITS })).resolves.toMatchObject({ carrier: 'idexpress', source: 'idexpress',
      result: { status: 'delivered' } });
    expect(fetcher).toHaveBeenCalledOnce();
    const failure = await tracker.track({ number: DELIVERED }).catch((error: unknown) => error) as { attempts: { source: string; kind: string }[] };
    expect(failure.attempts[0]).toMatchObject({ source: 'idexpress', kind: 'input_required' });
    expect(failure.attempts.length).toBeGreaterThan(1);
    lookup = refused;
    const mismatch = await tracker.track({ number: DELIVERED, phoneDigits: DIGITS }).catch((error: unknown) => error) as typeof failure;
    expect(mismatch.attempts[0]).toMatchObject({ source: 'idexpress', kind: 'input_required' });
    expect(asked.mock.calls.length).toBeGreaterThan(1);
    expect(asked.mock.calls.flat().some((value) => typeof value === 'string' && value.includes(DIGITS))).toBe(false);
    // Ship24's token is made of digits of its own, a clock and a digest, that can hold these.
    const sent = fetcher.mock.calls.map(([input, init]) => JSON.stringify([String(input), init?.body ?? '',
      Object.entries(init?.headers ?? {}).filter(([name]) => name !== 'x-ship24-token')])).filter((request) => !request.includes(IDEXPRESS_ATTEST_API));
    expect(sent.some((request) => request.includes(DIGITS))).toBe(false);
    asked.mockRestore();
  });

  it('maps the page’s operation types, and its sentences by their labels', () => {
    for (const [code, stage] of [['67', 'registered'], ['00', 'accepted'], ['28', 'accepted'], ['04', 'in_transit'], ['05', 'in_transit'],
      ['09', 'out_for_delivery'], ['10', 'delivered'], ['17', 'returned'], ['18', 'exception'], ['19', 'exception'], ['54', 'exception']]) {
      expect(statusMapAnswer({ carrier: 'idexpress', providerCode: code!, description: 'Example label' }), code).toEqual({ kind: 'mapped', stage });
    }
    expect(statusMapAnswer({ carrier: 'idexpress', providerCode: null, description: 'Sampai di SAMPLE HUB' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'idexpress', providerCode: null, description: 'Paket retur sudah diterima' })).toEqual({ kind: 'mapped', stage: 'returned' });
    expect(statusMapAnswer({ carrier: 'idexpress', providerCode: null, description: 'Paket sudah diterima' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(statusMapAnswer({ carrier: 'idexpress', providerCode: null, description: 'Example label' })).toEqual({ kind: 'unknown' });
  });
});
