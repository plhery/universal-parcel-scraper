import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, CAPTCHA, LOOKUP } from './adapter.js';
import { parseDominaReply } from './parser.js';
import { viewerText } from '../../testing/viewerText.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withShipment = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, tracking: { ...reply.tracking, ...fields } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The service's picture comes with its answer, base64-encoded, in the `captcha` cookie.
const picture = () => new Response(JSON.stringify({ data: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' }), { status: 200,
  headers: { 'Set-Cookie': 'captcha=QWJDZDEy; Max-Age=300; Path=/; Secure; SameSite=None' } });
const service = (lookup: () => Response) => vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url) === CAPTCHA ? picture() : lookup()));

describe('Domina', () => {
  it('reads the history newest first at its wall clocks, once each, staged by the shared wording rules and the status', () => {
    const result = parseDominaReply(found, ' 99000000123 ');
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-03-16T11:05:12', 'TU ENVIO FUE ENTREGADO', 'delivered'],
      ['2026-03-16T07:40:00', 'TU ENVIO ESTA EN REPARTO', 'out_for_delivery'],
      ['2026-03-14T18:02:31', 'TU ENVIO ESTA EN TRANSITO', 'in_transit'],
      ['2026-03-13T15:20:09', 'GUIA GENERADA', undefined],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'TU ENVIO FUE ENTREGADO', last_update: null, last_update_local: '2026-03-16T11:05:12', expected_delivery: null });
    expect(result).toMatchObject({ sender_name: 'REMITENTE DE PRUEBA S.A.S.', receiver_name: 'DESTINATARIO DE PRUEBA', receiver_address: 'BOGOTA' });
    expect(viewerText(result)).not.toMatch(/DESTINATARIO|BOGOTA/);
    expect(JSON.stringify(result)).not.toMatch(/MEDELLIN/);
  });

  it('reads day-first and twelve-hour times as wall clocks, and a time with its offset as an instant', () => {
    const at = (date: string) => parseDominaReply(withShipment({ tracking: [{ date, status: 'TU ENVIO ESTA EN TRANSITO' }] }), '99000000123').events![0];
    expect(at('14/03/2026 06:02:31 p. m.')).toEqual(expect.objectContaining({ local_time: '2026-03-14T18:02:31' }));
    expect(at('14/03/2026 12:02 AM')).toEqual(expect.objectContaining({ local_time: '2026-03-14T00:02:00' }));
    expect(at('2026-03-14T18:02:31')).toEqual(expect.objectContaining({ local_time: '2026-03-14T18:02:31' }));
    expect(at('2026-03-14T23:02:31.000Z')).toEqual(expect.objectContaining({ time: '2026-03-14T23:02:31.000Z' }));
    expect(at('2026-03-14T18:02:31-05:00')).not.toHaveProperty('local_time');
  });

  it('reads the unknown message as not found, a shipment without history as a summary or no history, and a refusal or another guía as inconclusive', () => {
    expect(() => parseDominaReply(missing, '99000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(parseDominaReply(withShipment({ tracking: [], sender: null, recipient: '', destination: {} }), '99000000123')).toEqual({ status: 'delivered', current_stage: 'delivered',
      current_stage_source: 'wording:language', last_status_text: 'TU ENVIO FUE ENTREGADO', last_update: null, expected_delivery: null,
      summary_only: true, events: [] });
    for (const destination of [11001, '11001', 'CO-11']) expect(parseDominaReply(withShipment({ destination }), '99000000123')).not.toHaveProperty('receiver_address');
    expect(() => parseDominaReply(withShipment({ tracking: [], status: '' }), '99000000123')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const message of ['CAPTCHA incorrecto. Intente de nuevo.', 'CAPTCHA expirado. Solicita uno nuevo.']) {
      expect(() => parseDominaReply(JSON.stringify({ success: false, message }), '99000000123')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    expect(() => parseDominaReply(found, '99000000124')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseDominaReply(withShipment({ trackingId: 'A1B2C3' }), '99000000123').events).toHaveLength(4);
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ success: true }), withShipment({ tracking: {} }), withShipment({ tracking: ['x'] }),
      withShipment({ tracking: [{ date: '14 de marzo', status: 'TU ENVIO ESTA EN TRANSITO' }] }),
      withShipment({ tracking: [{ date: '2026-02-30 10:00:00', status: 'TU ENVIO ESTA EN TRANSITO' }] })]) {
      expect(() => parseDominaReply(body, '99000000123'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for a CAPTCHA, then posts the guía with the answer and cookie the picture came with, as a browser', async () => {
    const fetcher = service(() => new Response(missing, { status: 404 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '9900 0000 001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('99000000001')).resolves.toEqual({ known: false });
    const [[captchaUrl, captchaInit], [url, init]] = fetcher.mock.calls as [[string, RequestInit], [string, RequestInit]];
    expect(String(captchaUrl)).toBe(CAPTCHA);
    expect(captchaInit).toMatchObject({ method: 'GET' });
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST' });
    expect(JSON.parse(String(init.body))).toEqual({ captcha: 'AbCd12', trackingId: '99000000001' });
    const headers = new Headers(init.headers);
    expect(headers.get('cookie')).toBe('captcha=QWJDZDEy');
    expect(headers.get('user-agent')).toMatch(/Chrome\//);
    await expect(adapter(environment(service(() => new Response(found, { status: 200 })))).recognize!('99000000123')).resolves.toMatchObject({ known: true });
    for (const number of ['12345', 'ABCDEFGH', '9900;0000001']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
  });

  it('treats a missing CAPTCHA as inconclusive, a 404 without the message or a firewall page as an unavailable tracker, and 429 as a rate limit', async () => {
    const bare = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { status: 200 }));
    await expect(adapter(environment(bare)).track({ number: '99000000123' })).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(adapter(environment(service(() => new Response('Not Found', { status: 404 })))).track({ number: '99000000123' }))
      .rejects.toMatchObject({ kind: 'transport' });
    const blocked = vi.fn<typeof fetch>().mockResolvedValue(new Response('<title>Attention Required! | Cloudflare</title>', { status: 403 }));
    await expect(adapter(environment(blocked)).track({ number: '99000000123' })).rejects.toMatchObject({ kind: 'transport' });
    await expect(adapter(environment(service(() => new Response('', { status: 429 })))).track({ number: '99000000123' }))
      .rejects.toMatchObject({ kind: 'rate_limited' });
  });
});
