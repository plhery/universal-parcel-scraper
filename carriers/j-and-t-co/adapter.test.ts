import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter as peru } from '../j-and-t-pe/adapter.js';
import { J_AND_T_PE } from '../j-and-t-pe/parser.js';
import { adapter } from './adapter.js';
import { J_AND_T_CO_API, J_AND_T_CO_SIGNING_KEY, parseJAndTPhone } from './official.js';
import { J_AND_T_CO } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = 'JTC999999999980';
const PERUVIAN = 'JPE999999999980';
const DIGITS = '0000';

interface Row { scanTime: string; status?: string; customerTracking?: string }
interface Reply { code: number; data: { keyword?: string; details: Row[] } }

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
const site = (answer: () => Response | Promise<Response>) => vi.fn<typeof fetch>(async () => answer());
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const refusal = (code: number, msg = 'refused') => ({ code, msg, data: null, succ: false, fail: true });
const rows = (...details: Row[]) => ({ code: 1, data: { details } });

describe('J&T Express Colombia and Peru HTTP adapter', () => {
  it.each([[adapter, NUMBER, 'CO'], [peru, PERUVIAN, 'PE']] as const)('asks for the whole waybill with the phone digits, signed for its country', async (factory, number, country) => {
    const answer = fixture('delivered');
    answer.data.keyword = number;
    const fetcher = site(() => reply(answer));
    await expect(factory({ ...environment(fetcher), userAgent: 'SyntheticHost/1.0' }).track({ number: ` ${number.toLowerCase()} `, phoneDigits: DIGITS }))
      .resolves.toMatchObject({ current_stage: 'delivered', delivered_at: '2026-05-14T21:42:10Z' });
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${J_AND_T_CO_API}?waybillNo=${number}&langType=ES&phoneVerify=${DIGITS}`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual' });
    const headers = init.headers as Record<string, string>;
    expect(headers).toMatchObject({ country, langType: 'ES', timezone: 'GMT+0000', key: J_AND_T_CO_SIGNING_KEY, 'User-Agent': 'SyntheticHost/1.0' });
    expect(headers.sign).toBe(createHash('md5').update(`${headers.appId}${headers.timestamp}${headers.nonce}{}${headers.key}`).digest('hex').toUpperCase());
  });

  it('reads the scans, their places, who took the parcel and the moves between hubs', () => {
    const result = parseJAndTPhone(J_AND_T_CO, fixture('delivered'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', signed_by: 'Sample Recipient',
      courier_name: 'Sample Courier', courier_phone: '3000000000',
      last_status_text: '¡Envío entregado! La persona que recibió el envío Sample Recipient.' });
    expect(result.events!.map(({ time, stage, location, provider_code: label }) => [time, stage, location, label])).toEqual([
      ['2026-05-14T21:42:10Z', 'delivered', 'Sample City Branch', 'Entregado'],
      ['2026-05-14T14:05:33Z', 'out_for_delivery', 'Sample City Branch', 'En ruta de entrega'],
      ['2026-05-14T03:18:02Z', 'in_transit', 'Sample City Hub', 'En tránsito'],
      ['2026-05-13T00:47:51Z', 'in_transit', 'Origin Town Hub', 'En tránsito'],
      ['2026-05-12T16:30:00Z', 'accepted', 'Origin Town Branch', 'Recolectado'],
    ]);
    expect(result.events!.map(({ description }) => description).slice(1)).toEqual([
      'El mensajero de J&T Express Sample Courier (3000000000) está en camino para entregar tu envío',
      'Tu envío ha llegado a Sample City Hub', 'Tu envío ha salido de Origin Town Hub con destino a Sample City Hub',
      '¡Recolección exitosa!. El mensajero de J&T asignado Sample Courier',
    ]);
    expect(viewerText(result)).not.toMatch(/Sample Recipient|Sample Courier|3000000000/);
    // Who collects a parcel from its sender isn't who brings it.
    const answer = fixture('delivered');
    answer.data.details = answer.data.details.slice(-1);
    const collected = parseJAndTPhone(J_AND_T_CO, answer, NUMBER);
    for (const field of ['courier_name', 'courier_phone']) expect(collected, field).not.toHaveProperty(field);
  });

  it('stages a scan by its sentence when the reply gives no label in Spanish, from a list as from one answer', () => {
    const answer = fixture('delivered');
    for (const row of answer.data.details) row.status = '运送中';
    const listed = parseJAndTPhone(J_AND_T_CO, { code: 1, data: [answer.data] }, NUMBER);
    expect(listed.events!.map(({ stage }) => stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'in_transit', 'accepted']);
    expect(listed.events!.some((event) => 'provider_code' in event)).toBe(false);
  });

  it('reads the scans after a return begins as the parcel on its way back', () => {
    const result = parseJAndTPhone(J_AND_T_PE, rows(
      { scanTime: '2026-05-16 15:00:00', customerTracking: 'El paquete ha salido del centro de tránsito hacia la siguiente parada' },
      { scanTime: '2026-05-15 15:00:00', customerTracking: 'La devolución del paquete ha comenzado' },
      { scanTime: '2026-05-14 15:00:00', customerTracking: 'Entrega fallida: rechazado por el destinatario' },
    ), PERUVIAN);
    expect(result.events!.map(({ stage, provider_leg: leg }) => [stage, leg])).toEqual([['exception', 'return'], ['exception', undefined], ['failed_attempt', undefined]]);
  });

  it('asks for the phone digits without a request, and says when the tracker refuses them', async () => {
    const fetcher = site(() => reply(refusal(1350200268)));
    for (const phoneDigits of [undefined, '', '12', '12345', 'abcd']) {
      await expect(adapter(environment(fetcher)).track({ number: NUMBER, phoneDigits })).rejects.toMatchObject({ kind: 'input_required', field: 'phoneDigits' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    await expect(adapter(environment(fetcher)).track({ number: NUMBER, phoneDigits: DIGITS }))
      .rejects.toMatchObject({ kind: 'input_required', field: 'phoneDigits', reason: 'phone_digits_mismatch' });
  });

  it('keeps an unknown waybill, another waybill’s answer, refused parameters, a moved route and a page apart', async () => {
    const other = fixture('delivered');
    other.data.keyword = 'JTC999999999981';
    for (const [answer, expected] of [
      [() => reply(fixture('not-a-waybill')), { kind: 'not_found' }],
      [() => reply(refusal(135020020)), { kind: 'not_found' }],
      [() => reply(other), { kind: 'indeterminate' }],
      [() => reply(rows()), { name: 'NoHistoryError' }],
      [() => reply({ code: 1, data: null }), { kind: 'indeterminate' }],
      [() => reply({ code: 1, data: [] }), { kind: 'indeterminate' }],
      [() => reply(rows({ scanTime: '2026-05-14 15:00:00' })), { kind: 'schema' }],
      [() => reply(refusal(999001010)), { kind: 'schema' }],
      [() => reply(refusal(0, 'system busy')), { kind: 'indeterminate' }],
      [() => reply('', { status: 404 }), { kind: 'transport' }],
      [() => reply('<html><title>Just a moment</title></html>'), { kind: 'challenge' }],
    ] as const) {
      await expect(adapter(environment(site(answer))).track({ number: NUMBER, phoneDigits: DIGITS })).rejects.toMatchObject(expected);
    }
  });

  it('takes only its own network’s waybills, and names them', async () => {
    const fetcher = site(() => reply(fixture('delivered')));
    await expect(adapter(environment(fetcher)).track({ number: PERUVIAN, phoneDigits: DIGITS })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(peru(environment(fetcher)).track({ number: NUMBER, phoneDigits: DIGITS })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'j-and-t-co', confidence: 'high', origins: ['360lion'] });
    expect(detectCarrierMatch(PERUVIAN)).toMatchObject({ carrier: 'j-and-t-pe', confidence: 'high' });
    const answer = await createTracker({ providers: [], fetcher }).track({ number: NUMBER, phoneDigits: DIGITS });
    expect(answer).toMatchObject({ carrier: 'j-and-t-co', source: 'j-and-t-co', result: { current_stage: 'delivered' } });
  });

  it('stages the labels and sentences of its sister trackers, and leaves the rest to the shared wording rules', () => {
    for (const { wording, stage } of statuses.entries) {
      expect(J_AND_T_CO.stage(wording), wording).toEqual({ stage, source: 'carrier_map' });
      for (const carrier of ['j-and-t-co', 'j-and-t-pe'] as const) {
        expect(statusMapAnswer({ carrier, description: wording }), wording).toEqual({ kind: 'mapped', stage });
      }
    }
    expect(J_AND_T_CO.stage('Paquete en reparto')).toMatchObject({ stage: 'out_for_delivery', source: 'wording:language' });
    expect(J_AND_T_CO.stage('Etiqueta de ejemplo')).toBeNull();
  });
});
