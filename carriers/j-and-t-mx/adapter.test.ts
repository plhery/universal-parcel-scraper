import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { activeRequirements } from '../../core/catalog/index.js';
import { normalizeCarrierInputs } from '../../core/catalog/inputs.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { InputRequiredError, NoHistoryError, UpstreamHttpError } from '../../core/errors/index.js';
import { withoutRepeatedScans } from '../../core/result/repeats.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { UniversalTracker } from '../../providers/universal.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, J_AND_T_MX_API, JAndTMxTracker } from './adapter.js';
import { normalizeJAndTMxNumber, parseJAndTMx } from './parser.js';

const DELIVERED = 'JMX900000000017';
// Made-up phone digits: no test reaches the site.
const DIGITS = '0042';

type Row = Record<string, unknown>;
type Reply = Row & { data: Row & { details: Row[] } };

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const changed = (name: string, change: (reply: Reply) => void) => {
  const reply = fixture(name);
  change(reply);
  return reply;
};
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
const site = (answer: () => Response | Promise<Response>) => vi.fn<typeof fetch>(async () => answer());
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('J&T Express Mexico HTTP adapter', () => {
  it('asks the page’s lookup for the whole waybill with the phone digits, in Spanish, through the supplied transport', async () => {
    const fetcher = site(() => reply(fixture('in-transit')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new JAndTMxTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch({ number: ' jmx 9000-0000-0017 ', phoneDigits: ` ${DIGITS} ` }, { budgetMs: 3000.5 }))
      .resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [[url, init]] = fetcher.mock.calls as [[string, RequestInit]];
    const asked = new URL(url);
    expect(`${asked.origin}${asked.pathname}`).toBe(J_AND_T_MX_API);
    expect(Object.fromEntries(asked.searchParams)).toEqual({ waybillNo: DELIVERED, langType: 'ES', phoneVerify: DIGITS });
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      'User-Agent': 'SyntheticHost/1.0', langType: 'ES', timezone: 'GMT-0600', token: '',
    } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'j-and-t-mx', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('asks in the reader’s language when the page has it', async () => {
    for (const [language, langType] of [['en-MX', 'EN'], ['zh-CN', 'CN'], ['es', 'ES'], ['fr', 'ES']] as const) {
      const fetcher = site(() => reply(fixture('in-transit')));
      await carrier(fetcher).track({ number: DELIVERED, phoneDigits: DIGITS, language });
      const [[url, init]] = fetcher.mock.calls as [[string, RequestInit]];
      expect(new URL(url).searchParams.get('langType'), language).toBe(langType);
      expect((init.headers as Record<string, string>).langType).toBe(langType);
    }
  });

  it.each([undefined, null, '', '  ', '123', '12345', 'abcd', '１２３４'])('asks for the phone digits without a request when given %j', async (phoneDigits) => {
    const fetcher = site(() => reply(fixture('in-transit')));
    const failure = await carrier(fetcher).track({ number: DELIVERED, phoneDigits }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(InputRequiredError);
    expect(failure).toMatchObject({ kind: 'input_required', field: 'phoneDigits' });
    expect((failure as Error).message).toMatch(/last four digits/);
    expect((failure as InputRequiredError).reason).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reads each scan’s time as an instant at Mexico City’s offset, its label with its sentence or its move between hubs, the place that sentence starts with, once, and who took the parcel', () => {
    const result = parseJAndTMx(fixture('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Entregado (¡Envío entregado! La persona que recibió el envío【Sample Recipient】. Si requieres mayor información, comunícate al: 5500000000)',
      last_update: '2026-05-14T16:42:10-06:00', delivered_at: '2026-05-14T16:42:10-06:00', signed_by: 'Sample Recipient', receiver_address: 'Sample City',
      courier_name: 'Sample Courier', courier_phone: '5500000000', expected_delivery: null });
    expect(viewerText(result)).not.toMatch(/Sample Recipient|Sample Courier|5500000000/);
    expect(result.events!.map((event) => [event.time, event.description, event.location, event.stage])).toEqual([
      ['2026-05-14T16:42:10-06:00',
        'Entregado (¡Envío entregado! La persona que recibió el envío【Sample Recipient】. Si requieres mayor información, comunícate al: 5500000000)',
        'Sample City Branch', 'delivered'],
      ['2026-05-14T09:05:33-06:00', 'En ruta de entrega (El mensajero de J&T Express Sample Courier (5500000000) está en camino para entregar tu envío)',
        'Sample City Branch', 'out_for_delivery'],
      // The repeated arrival is kept once.
      ['2026-05-13T22:18:02-06:00', 'Tu envío ha llegado a Sample City Hub', 'Sample City Hub', 'in_transit'],
      ['2026-05-12T19:47:51-06:00', 'Tu envío ha salido de Origin Town Hub con destino a Sample City Hub', 'Origin Town Hub', 'in_transit'],
      // The collection from the sender, by the map; its place is named twice.
      ['2026-05-12T11:30:00-06:00', 'Recolectado (¡Recolección exitosa!. El mensajero de J&T asignado Sample Courier)', 'Origin Town Branch', 'accepted'],
    ]);
    expect(result.events!.map((event) => event.stage_source)).toEqual(['carrier_map', 'carrier_map', 'carrier_map', 'carrier_map', 'carrier_map']);
    expect(result.events!.every((event) => event.local_time === undefined)).toBe(true);
    // A move told by its sentence keeps its label as its code.
    expect(result.events!.map((event) => event.provider_code)).toEqual([undefined, undefined, 'En tránsito', 'En tránsito', undefined]);
    // The sender's town is not kept.
    expect(JSON.stringify(result)).not.toContain('Origin Town"');
    // The label gives the stage back for a stored scan too.
    for (const event of result.events!) {
      expect(statusMapAnswer({ carrier: 'j-and-t-mx', providerCode: event.provider_code ?? null, description: event.description! }))
        .toEqual({ kind: 'mapped', stage: event.stage });
    }
  });

  it('names no one where the brackets for who took the parcel are empty', () => {
    const result = parseJAndTMx(changed('delivered', (body) => {
      body.data.details[0]!.customerTracking = '【Sample City Branch】¡Envío entregado! La persona que recibió el envío【】. Si requieres mayor información, comunícate al: 5500000000';
    }), DELIVERED);
    expect(result).not.toHaveProperty('signed_by');
    expect(result.events![0]!.description)
      .toBe('Entregado (¡Envío entregado! Si requieres mayor información, comunícate al: 5500000000)');
  });

  it('keeps the scanner\'s operator and the box out of a warehouse\'s sentence', () => {
    const result = parseJAndTMx(changed('delivered', (body) => {
      body.data.details[1]!.customerTracking = 'La mercancía llegó al almacén de la empresa de logística, el operador del escáner es【00000000-SAMPLE OPERATOR】, el número de caja es【XX0000000000000】, la clasificación y el envío se completarán pronto.';
    }), DELIVERED);
    expect(result.events!.map((event) => event.description).filter((words) => words?.includes('almacén')))
      .toEqual([expect.stringMatching(/\(La mercancía llegó al almacén de la empresa de logística, la clasificación y el envío se completarán pronto\.\)$/)]);
    expect(JSON.stringify(result)).not.toContain('OPERATOR');
  });

  it('reads a place in square brackets, and no place where the sentence starts with a phone', () => {
    const result = parseJAndTMx(fixture('in-transit'), DELIVERED);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Tu envío ha llegado a Sample City Hub',
      last_update: '2026-07-02T06:12:40-06:00' });
    expect(result.events!.map((event) => event.location)).toEqual(['Sample City Hub', 'Origin Town Hub', undefined]);
    // Whose phone stands there is not said, so it is left out.
    expect(result.events![2]!.description).toBe('Recolectado (¡Recolección exitosa!. El mensajero de J&T asignado Sample Courier)');
    expect(JSON.stringify(result)).not.toContain('5500000000');
  });

  it('tells an arrival from the departure minutes later, which share a label, in Spanish, in English and in Chinese', () => {
    const moves = (rows: [string, string, string][]) => withoutRepeatedScans(parseJAndTMx(changed('delivered', (body) => {
      body.data.details = rows.map(([scanTime, status, customerTracking]) => ({ scanTime, status, customerTracking }));
    }), DELIVERED)).events!.map((event) => [event.description, event.location, event.stage, event.provider_code]);
    expect(moves([
      ['2026-05-13 22:24:10', 'En tránsito', '【Sample City Hub】Tu envío ha salido de【Sample City Hub】con destino a【Sample City Branch】'],
      ['2026-05-13 22:18:02', 'En tránsito', '【Sample City Hub】Tu envío ha llegado a【Sample City Hub】'],
    ])).toEqual([
      ['Tu envío ha salido de Sample City Hub con destino a Sample City Branch', 'Sample City Hub', 'in_transit', 'En tránsito'],
      ['Tu envío ha llegado a Sample City Hub', 'Sample City Hub', 'in_transit', 'En tránsito'],
    ]);
    // The tracker's departures have no-break spaces between their words.
    expect(moves([['2026-05-13 22:24:10', 'En tránsito',
      '【Sample City Hub】Tu\u00a0envío\u00a0ha salido de【Sample City Hub】con destino a【Sample City Branch】']]))
      .toEqual([['Tu envío ha salido de Sample City Hub con destino a Sample City Branch', 'Sample City Hub', 'in_transit', 'En tránsito']]);
    expect(moves([
      ['2026-05-14 12:01:00', 'Unusual package', '【Sample City Branch】F#Sample'],
      ['2026-05-14 09:05:33', 'Delivery', '【Sample City Branch】【Sample City Branch】J&T courier Sample Courier Delivering，If there is any excption, contact 5500000000'],
      ['2026-05-13 22:24:10', 'Shipped', '【Sample City Hub】Departed【Sample City Hub】Shipped for【Sample City Branch】'],
      ['2026-05-13 22:18:02', 'Shipped', '【Sample City Hub】Arrival【Sample City Hub】'],
    ])).toEqual([
      ['Unusual package (F#Sample)', 'Sample City Branch', 'exception', undefined],
      ['Delivery (J&T courier Sample Courier Delivering，If there is any excption, contact 5500000000)', 'Sample City Branch', 'out_for_delivery', undefined],
      ['Departed Sample City Hub, shipped for Sample City Branch', 'Sample City Hub', 'in_transit', 'Shipped'],
      ['Arrival: Sample City Hub', 'Sample City Hub', 'in_transit', 'Shipped'],
    ]);
    expect(moves([
      ['2026-05-14 09:30:59', '派件中', '【Sample City Branch】的极兔小哥Sample Courier正在派件，如有异常问题或需投诉请拨打网点电话:5500000000'],
      ['2026-05-13 22:24:10', '运送中', '【Sample City Hub】快件离开【Sample City Hub】已发往【Sample City Branch】'],
      ['2026-05-13 22:18:02', '运送中', '【Sample City Hub】快件到达【Sample City Hub】'],
      ['2026-05-13 20:10:00', '已揽件', '【Sample City Branch】您的极兔小哥Sample Courier已取件。'],
    ])).toEqual([
      ['派件中 (的极兔小哥Sample Courier正在派件，如有异常问题或需投诉请拨打网点电话:5500000000)', 'Sample City Branch', 'out_for_delivery', undefined],
      ['快件离开 Sample City Hub，已发往 Sample City Branch', 'Sample City Hub', 'in_transit', '运送中'],
      ['快件到达 Sample City Hub', 'Sample City Hub', 'in_transit', '运送中'],
      ['已揽件 (您的极兔小哥Sample Courier已取件。)', 'Sample City Branch', 'accepted', undefined],
    ]);
    // The delivery, whose Chinese and Spanish copies are one scan.
    expect(moves([['2026-05-14 12:10:00', '已签收', '【Sample City Branch】包裹已签收！签收人是Sample Recipient，如有异常问题或需投诉请拨打网点电话:5500000000']]))
      .toMatchObject([[expect.stringMatching(/^已签收 \(/), 'Sample City Branch', 'delivered', undefined]]);
    // A sentence in another form, or one with a phone where the next hub should be, follows the label.
    expect(moves([
      ['2026-05-13 22:24:10', 'En tránsito', '【Sample City Hub】Tu envío ha salido de【Sample City Hub】con destino a【5500000000】'],
      ['2026-05-12 08:00:00', 'En tránsito', '【Sample City Hub】Tu envío está con Sample Courier'],
    ])).toEqual([
      ['En tránsito (Tu envío ha salido de【Sample City Hub】con destino a【5500000000】)', 'Sample City Hub', 'in_transit', undefined],
      ['En tránsito (Tu envío está con Sample Courier)', 'Sample City Hub', 'in_transit', undefined],
    ]);
  });

  it('orders the scans by their instants, newest first', () => {
    const result = parseJAndTMx(changed('delivered', (body) => body.data.details.reverse()), DELIVERED);
    expect(result.events!.map((event) => event.time)).toEqual(['2026-05-14T16:42:10-06:00', '2026-05-14T09:05:33-06:00',
      '2026-05-13T22:18:02-06:00', '2026-05-12T19:47:51-06:00', '2026-05-12T11:30:00-06:00']);
  });

  it('lets no newer unstaged scan keep an older delivery', () => {
    const result = parseJAndTMx(changed('delivered', (body) => {
      body.data.details.unshift({ scanTime: '2026-05-15 10:00:00', status: 'Sample status', customerTracking: '【Sample City Branch】Sample note' });
    }), DELIVERED);
    expect(result.current_stage).not.toBe('delivered');
    expect(result.status).not.toBe('delivered');
  });

  it('reads the reply’s refusals by their codes', async () => {
    const failure = (body: unknown) => carrier(site(() => reply(body))).track({ number: DELIVERED, phoneDigits: DIGITS });
    // An unknown waybill is not found, whatever the digits.
    await expect(failure(fixture('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    // Digits that are not the parcel's ask for them again.
    const refused = await failure(fixture('digits-refused')).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(InputRequiredError);
    expect(refused).toMatchObject({ kind: 'input_required', field: 'phoneDigits', reason: 'phone_digits_mismatch' });
    expect(JSON.stringify({ ...refused as object, message: (refused as Error).message })).not.toContain(DIGITS);
    await expect(failure({ code: 999001010, msg: '参数不全', succ: false })).rejects.toMatchObject({ kind: 'schema' });
    await expect(failure({ code: 135000000, msg: 'Too many requests', succ: false })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(failure({ code: 135000001, msg: '系统繁忙', succ: false })).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(failure({ data: {} })).rejects.toMatchObject({ kind: 'schema' });
    const unscanned = failure(changed('delivered', (body) => { body.data.details = []; }));
    await expect(unscanned).rejects.toBeInstanceOf(NoHistoryError);
    await expect(unscanned).rejects.toMatchObject({ reason: 'listed' });
  });

  it('refuses an answer for another waybill and malformed scans', () => {
    expect(() => parseJAndTMx(changed('delivered', (body) => { body.data.waybillNo = 'JMX900000000024'; }), DELIVERED))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseJAndTMx(changed('delivered', (body) => { body.data.waybillNo = DELIVERED.toLowerCase(); }), DELIVERED).events).toHaveLength(5);
    for (const change of [
      (body: Reply) => { body.data.details[0]!.scanTime = '2026-05-14 24:00:00'; },
      (body: Reply) => { body.data.details[0]!.scanTime = '2026-05-14T16:42:10Z'; },
      (body: Reply) => { body.data.details[0]!.status = ''; },
      (body: Reply) => { body.data.details[0]!.status = 7; },
      (body: Reply) => { body.data.details = 'none' as unknown as Row[]; },
    ]) {
      expect(() => parseJAndTMx(changed('delivered', change), DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads a page or a refusal in place of the reply as a challenge, and a moved route as a transport failure', async () => {
    const tracked = (response: () => Response) => carrier(site(response)).track({ number: DELIVERED, phoneDigits: DIGITS });
    await expect(tracked(() => new Response('<html><title>Just a moment...</title></html>', { headers: { 'Content-Type': 'text/html' } })))
      .rejects.toMatchObject({ kind: 'challenge' });
    // Its own plain-text refusal, sent with HTTP 200, is a block too, once it comes back on the retry.
    const refused = site(() => new Response('Blocked by synthetic policy', { headers: { 'Content-Type': 'text/plain' } }));
    await expect(carrier(refused).track({ number: DELIVERED, phoneDigits: DIGITS }))
      .rejects.toMatchObject({ kind: 'challenge', message: expect.stringContaining('blocked the lookup') });
    expect(refused).toHaveBeenCalledTimes(2);
    await expect(tracked(() => new Response('not json'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(tracked(() => new Response('', { status: 404 }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracked(() => new Response(null, { status: 302, headers: { Location: '/elsewhere' } }))).rejects.toMatchObject({ kind: 'transport' });
  });

  it('asks once more after a pause when the lookup refuses a single request, and only while the budget leaves room', async () => {
    const blocked = () => new Response('Blocked by synthetic policy', { headers: { 'Content-Type': 'text/plain' } });
    const answers = [blocked, () => reply(fixture('in-transit'))];
    const fetcher = site(() => answers.shift()!());
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const started = Date.now();
    await expect(new JAndTMxTracker({ fetcher, recorder }).fetch({ number: DELIVERED, phoneDigits: DIGITS }))
      .resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ step: 'direct', outcome: 'challenge' }));
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ step: 'retry', outcome: 'ok' }));

    // Too little time left, or a lookup the caller ended, keeps the refusal without another request.
    const short = site(blocked);
    await expect(carrier(short).track({ number: DELIVERED, phoneDigits: DIGITS }, { budgetMs: 1500 }))
      .rejects.toMatchObject({ kind: 'challenge' });
    expect(short).toHaveBeenCalledOnce();
    const controller = new AbortController();
    const ended = site(() => { setTimeout(() => controller.abort(), 10); return blocked(); });
    await expect(carrier(ended).track({ number: DELIVERED, phoneDigits: DIGITS }, { signal: controller.signal }))
      .rejects.toBeDefined();
    expect(ended).toHaveBeenCalledOnce();

    // Any other challenge is not asked again.
    const page = site(() => new Response('<html><title>Just a moment...</title></html>', { headers: { 'Content-Type': 'text/html' } }));
    await expect(carrier(page).track({ number: DELIVERED, phoneDigits: DIGITS })).rejects.toMatchObject({ kind: 'challenge' });
    expect(page).toHaveBeenCalledOnce();
  });

  it('keeps the phone digits in the diagnostics of a refused request', async () => {
    const asked = vi.fn<typeof fetch>(async (input) => Object.defineProperty(
      reply({ code: 'FORBIDDEN' }, { status: 403 }), 'url', { value: String(input) }));
    const failure = await carrier(asked).track({ number: DELIVERED, phoneDigits: DIGITS }).catch((error: unknown) => error) as UpstreamHttpError;
    expect(failure).toBeInstanceOf(UpstreamHttpError);
    expect(failure.request?.url).toContain(`phoneVerify=${DIGITS}`);
    expect(failure.diagnostics?.response_url).toContain(`phoneVerify=${DIGITS}`);
  });

  it('takes JMX and twelve digits only', () => {
    expect(normalizeJAndTMxNumber(' jmx-9000 0000 0017 ')).toBe(DELIVERED);
    for (const number of ['JMX90000000001', 'JMX9000000000170', 'JTE900000000017', '900000000017']) {
      expect(() => normalizeJAndTMxNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    expect(detectCarrierMatch(DELIVERED)).toMatchObject({ carrier: 'j-and-t-mx', confidence: 'high' });
  });

  it('offers the phone digits as an optional input of four digits, which the catalog validates without repeating them', () => {
    expect(activeRequirements('j-and-t-mx', DELIVERED)).toMatchObject([{ field: 'phoneDigits', validator: 'phoneLastFour',
      optional: true, showsMore: true, pattern: '^[0-9]{4}$', maxLength: 4, inputMode: 'numeric' }]);
    expect(normalizeCarrierInputs('j-and-t-mx', DELIVERED, '', '', ` ${DIGITS} `)).toEqual({ trackingUrl: null, postcode: null, phoneDigits: DIGITS, houseNumber: null });
    expect(normalizeCarrierInputs('j-and-t-mx', DELIVERED, '', '')).toEqual({ trackingUrl: null, postcode: null, phoneDigits: null, houseNumber: null });
    for (const digits of ['123', '12345', '12a4']) {
      expect(() => normalizeCarrierInputs('j-and-t-mx', DELIVERED, '', '', digits)).toThrow('J&T Express Mexico takes the last four digits of a phone number');
    }
    expect(() => normalizeCarrierInputs('j-and-t-middle-east', 'JTE300000000002', '', '', DIGITS)).toThrow('Phone digits are not used');
  });

  it('gives the phone digits to its own lookup only: without them the providers are asked, as before', async () => {
    const asked = vi.spyOn(UniversalTracker.prototype, 'fetchSource');
    let refuse = false;
    const fetcher = vi.fn<typeof fetch>(async (input) => String(input).startsWith(J_AND_T_MX_API)
      ? reply(fixture(refuse ? 'digits-refused' : 'delivered')) : new Response('unavailable', { status: 503 }));
    const tracker = createTracker({ fetcher, trawlUrl: 'http://browser.test', providers: ['Ship24', '17TRACK'], env: {
      SHIP24_API_KEY: 'synthetic', SEVENTEEN_TRACK_API_KEY: 'synthetic',
    } });
    await expect(tracker.track({ number: DELIVERED, phoneDigits: DIGITS })).resolves.toMatchObject({ carrier: 'j-and-t-mx', source: 'j-and-t-mx',
      result: { status: 'delivered' } });
    expect(fetcher).toHaveBeenCalledOnce();
    const failure = await tracker.track({ number: DELIVERED }).catch((error: unknown) => error) as { attempts: { source: string; kind: string }[] };
    expect(failure.attempts[0]).toMatchObject({ source: 'j-and-t-mx', kind: 'input_required' });
    expect(failure.attempts.length).toBeGreaterThan(1);
    const sent = fetcher.mock.calls.slice(1).map(([input, init]) => JSON.stringify([String(input), init?.body ?? '', init?.headers ?? {}]));
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.some((request) => request.includes(J_AND_T_MX_API))).toBe(false);
    // Refused digits leave the providers to answer, and they are never handed the digits.
    refuse = true;
    const refused = await tracker.track({ number: DELIVERED, phoneDigits: DIGITS }).catch((error: unknown) => error) as typeof failure;
    expect(refused.attempts[0]).toMatchObject({ source: 'j-and-t-mx', kind: 'input_required' });
    expect(asked.mock.calls.length).toBeGreaterThan(1);
    expect(asked.mock.calls.flat().some((value) => typeof value === 'string' && value.includes(DIGITS))).toBe(false);
    await expect(tracker.track({ number: DELIVERED, phoneDigits: '12' })).rejects.toThrow(TypeError);
    asked.mockRestore();
  });

  it('maps the labels seen in replies, and reads others by the shared wording rules', () => {
    expect(statusMapAnswer({ carrier: 'j-and-t-mx', providerCode: null, description: 'recolectado' })).toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'j-and-t-mx', providerCode: null, description: 'en tránsito' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'j-and-t-mx', providerCode: null, description: 'En ruta de entrega' })).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    expect(statusMapAnswer({ carrier: 'j-and-t-mx', providerCode: null, description: 'Entregado' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(statusMapAnswer({ carrier: 'j-and-t-mx', providerCode: null, description: '已签收' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(statusMapAnswer({ carrier: 'j-and-t-mx', providerCode: null, description: 'Example label' })).toEqual({ kind: 'unknown' });
    // An English reply's labels for the same scans: "Delivery" is the round, at the instant of "En ruta de entrega".
    for (const [label, stage] of [['Pick-up', 'accepted'], ['Shipped', 'in_transit'], ['Delivery', 'out_for_delivery'], ['Unusual package', 'exception']]) {
      expect(statusMapAnswer({ carrier: 'j-and-t-mx', providerCode: null, description: label! }), label).toEqual({ kind: 'mapped', stage });
    }
    // A move told by its sentence is read by its code, the label.
    expect(statusMapAnswer({ carrier: 'j-and-t-mx', providerCode: 'En tránsito', description: 'Tu envío ha llegado a Sample City Hub' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
  });

  it('lets a scan labelled in another language take over its stored row at the same place', () => {
    const policy = sameInstantIdentityPolicy('j-and-t-mx', { supportsScanMatching: true });
    const spanish = { stage: 'out_for_delivery', description: 'En ruta de entrega', location: 'EXAMPLE', providerCode: '' };
    const english = { ...spanish, description: 'Delivery' };
    expect(policy).toMatchObject({ storedSources: ['j-and-t-mx'], requireProviderCode: false, matchEachScan: true });
    expect(policy?.matches?.(english, spanish)).toBe(true);
    expect(policy?.matches?.(spanish, english)).toBe(true);
    expect(policy?.matches?.({ ...english, description: 'Shipped' }, spanish)).toBe(false);
    expect(policy?.matches?.(english, { ...spanish, location: 'OTHER' })).toBe(false);
    // A move told by its sentence takes over the row stored with its label alone, or with the same move in the other language.
    const labelled = { stage: 'in_transit', description: 'En tránsito', location: 'EXAMPLE', providerCode: '' };
    const arrival = { ...labelled, description: 'Tu envío ha llegado a EXAMPLE', providerCode: 'En tránsito' };
    const departure = { ...labelled, description: 'Tu envío ha salido de EXAMPLE con destino a OTHER', providerCode: 'En tránsito' };
    const departed = { ...labelled, description: 'Departed EXAMPLE, shipped for OTHER', providerCode: 'Shipped' };
    expect(policy?.matches?.(arrival, labelled)).toBe(true);
    expect(policy?.matches?.(departed, labelled)).toBe(true);
    expect(policy?.matches?.(departed, departure)).toBe(true);
    expect(policy?.matches?.(departed, arrival)).toBe(false);
    const chinese = { ...labelled, description: '快件离开 EXAMPLE，已发往 OTHER', providerCode: '运送中' };
    expect(policy?.matches?.(chinese, departure)).toBe(true);
    expect(policy?.matches?.(departed, { ...labelled, description: '运送中 (快件离开【EXAMPLE】已发往【OTHER】)' })).toBe(true);
    expect(policy?.matches?.(chinese, arrival)).toBe(false);
    expect(policy?.matches?.(arrival, spanish)).toBe(false);
    // With or without the sentence after the label.
    const worded = { ...spanish, description: 'En ruta de entrega (Tu envío está en camino)' };
    expect(policy?.matches?.(worded, spanish)).toBe(true);
    expect(policy?.matches?.({ ...english, description: 'Delivery (Your parcel is on its way)' }, worded)).toBe(true);
    expect(policy?.matches?.(worded, { ...spanish, description: 'En tránsito' })).toBe(false);
    const delivered = { ...spanish, stage: 'delivered', description: 'Entregado (El paquete ha sido entregado)' };
    expect(policy?.matches?.({ ...delivered, description: '已签收 (包裹已签收！)' }, delivered)).toBe(true);
  });
});
