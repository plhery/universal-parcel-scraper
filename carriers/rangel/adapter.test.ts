import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusGapNote } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, FULL_HISTORY, REDIRECT, SHIPMENT } from './adapter.js';
import { normalizeRangelNumber, parseRangelShipment, readFullHistory, readRedirect, readShipment, statusMap } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const shipment: Record<string, unknown> = reply.responseObject;
const history: Record<string, unknown>[] = reply.responseObject.history;
const NUMBER = 'TEST0000000001';
const FEDEX = '799000000005';
const CORREOS_EXPRESS = '3230000000000017';
const withShipment = (fields: Record<string, unknown>) => ({ ...shipment, ...fields });
const body = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, responseObject: withShipment(fields) });
const redirect = (target: string) => JSON.stringify({ responseCode: 200, responseObject: target, hasError: false });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
/** A transport answering each of the tracker's routes. */
const routes = (answers: { shipment?: Response; redirect?: Response; history?: Response }) => vi.fn<typeof fetch>().mockImplementation(async (input) => {
  const url = String(input);
  const answer = url.startsWith(SHIPMENT) ? answers.shipment : url.startsWith(REDIRECT) ? answers.redirect
    : url.startsWith(FULL_HISTORY) ? answers.history : undefined;
  if (!answer) throw new Error(`unexpected request ${url}`);
  return answer.clone();
});

describe('Rangel', () => {
  it('takes letters and digits, upper case and without spaces', () => {
    expect(normalizeRangelNumber(' test 0000 000001 ')).toBe(NUMBER);
    for (const number of ['TEST-0000', 'ABCDEFGH', '1234', 'TEST000000000/1']) {
      expect(() => normalizeRangelNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('reads the history newest first, worded by state, at its platforms, and the shipment state', () => {
    const result = parseRangelShipment(readShipment(found)!, 'test0000000001');
    expect(result.events!.map(({ time, location, provider_code, description, stage }) => [time, location, provider_code, description, stage])).toEqual([
      ['2026-03-14T12:35:00.000Z', undefined, '1441', 'POD Disponível', undefined],
      ['2026-03-14T12:31:00.000Z', 'Porto', '5', 'Entregue', 'delivered'],
      ['2026-03-14T08:10:00.000Z', 'Porto', '1377', 'Em Distribuição', 'out_for_delivery'],
      ['2026-03-13T06:55:00.000Z', 'Porto', '1439', 'Na Plataforma de Destino', 'in_transit'],
      ['2026-03-13T02:40:00.000Z', undefined, '1394', 'Em Trânsito', 'in_transit'],
      ['2026-03-12T18:02:00.000Z', 'Lisboa', '1389', 'Na Plataforma Origem', 'accepted'],
      ['2026-03-12T09:14:00.000Z', 'Lisboa', '1', 'Criado', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Entregue', provider_code: '5', last_update: '2026-03-14T12:35:00.000Z', expected_delivery: null });
    expect(result).not.toHaveProperty('delivery_carrier');
    expect(result).toMatchObject({ receiver_address: 'Porto', destination_country: 'PT', weight_kg: 12.5 });
    expect(JSON.stringify(result)).not.toMatch(/receiverName|reason|Portugal/);
    const named = structuredClone(readShipment(found)!);
    expect(parseRangelShipment(named, 'TEST0000000001')).not.toHaveProperty('signed_by');
    Object.assign(named, { shipperName: 'Loja Exemplo', receptor: 'Pessoa Exemplo' });
    expect(parseRangelShipment(named, 'TEST0000000001')).toMatchObject({ sender_name: 'Loja Exemplo', signed_by: 'Pessoa Exemplo' });
    Object.assign(named, { receptor: null });
    const rowOf = (state: number) => (named.history as Record<string, unknown>[]).find((row) => Number(row.stateId) === state)!;
    // A name beside an earlier row is not the delivery's.
    rowOf(1377).receiverName = 'Outra Pessoa';
    expect(parseRangelShipment(named, 'TEST0000000001')).not.toHaveProperty('signed_by');
    rowOf(5).receiverName = 'Vizinha Exemplo';
    expect(parseRangelShipment(named, 'TEST0000000001').signed_by).toBe('Vizinha Exemplo');
    expect(viewerText(parseRangelShipment(named, 'TEST0000000001'))).not.toContain('Vizinha');
  });

  it('takes the stage from the shipment state, else the delivered step, else the history; and keeps a time without an offset as a wall clock', () => {
    const read = (fields: Record<string, unknown>) => parseRangelShipment(withShipment(fields), NUMBER);
    expect(read({ stateId: 1381 })).toMatchObject({ current_stage: 'failed_attempt', last_status_text: 'Não Entregue - Destinatário Encerrado' });
    expect(read({ stateId: 3, trackingStateCode: 4 })).toMatchObject({ current_stage: 'delivered', last_status_text: 'Encerrado' });
    expect(read({ stateId: 3, trackingStateCode: 2 })).toMatchObject({ current_stage: 'delivered', provider_code: '3' });
    expect(read({ stateId: 0, trackingStateCode: null, history: history.slice(0, 5) }))
      .toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'Em Distribuição' });
    expect(read({ stateId: 9999, trackingStateCode: null, history: [{ stateId: 9999, effectiveDate: '2026-03-14T12:31:00', localOccurrence: 'null' }] })).toEqual({
      status: 'unknown', last_status_text: '9999', provider_code: '9999', last_update: null, last_update_local: '2026-03-14T12:31:00',
      expected_delivery: null, receiver_address: 'Porto', destination_country: 'PT', weight_kg: 12.5,
      events: [{ local_time: '2026-03-14T12:31:00', description: '9999', provider_code: '9999' }],
    });
    expect(read({ history: [] })).toMatchObject({ current_stage: 'delivered', summary_only: true, events: [] });
    expect(() => read({ stateId: 3, trackingStateCode: 2, history: [] })).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('reads the fuller history in place of the shipment\'s when it has rows, without the signatures', () => {
    const rows = [{ schDateTime: '2026-03-14T12:31:00+00:00', status: 1353, signature: 'A NAME' }, { schDateTime: '2026-03-13T07:00:00', status: '1352' }];
    const full = readFullHistory(JSON.stringify({ responseCode: 200, responseObject: rows, hasError: false }));
    expect(full).toEqual([
      { time: '2026-03-14T12:31:00.000Z', description: 'Entregue', provider_code: '1353', stage: 'delivered', stage_source: 'carrier_map' },
      { local_time: '2026-03-13T07:00:00', description: 'Em Distribuição', provider_code: '1352', stage: 'out_for_delivery', stage_source: 'carrier_map' },
    ]);
    expect(parseRangelShipment(shipment, NUMBER, full).events!.map((event) => event.provider_code)).toEqual(['1353', '1352']);
    expect(parseRangelShipment(shipment, NUMBER, []).events).toHaveLength(7);
    for (const answer of ['<html>', '{}', JSON.stringify({ responseObject: rows, hasError: true }), JSON.stringify({ responseObject: [{ status: 5 }], hasError: false })]) {
      expect(readFullHistory(answer), answer).toBeNull();
    }
  });

  it('hands the shipment to the carrier it names when its own number is one of that carrier\'s', () => {
    const carried = { carrier: { name: 'Correos Express', trackingUrl: 'https://s.correosexpress.com/c?n={carrierCode}' },
      references: [{ referenceTypeId: 90, reference: CORREOS_EXPRESS }] };
    expect(parseRangelShipment(withShipment(carried), NUMBER)).toMatchObject({ delivery_carrier: 'correos-express', delivery_tracking_number: CORREOS_EXPRESS });
    expect(parseRangelShipment(withShipment({ ...carried, carrier: { name: 'Transportes Exemplo' } }), NUMBER)).not.toHaveProperty('delivery_carrier');
    expect(parseRangelShipment(withShipment({ ...carried, references: [{ referenceTypeId: 90, reference: 'AB12' }] }), NUMBER)).not.toHaveProperty('delivery_carrier');
    expect(() => parseRangelShipment(withShipment({ ...carried, stateId: 3, trackingStateCode: 2, history: [] }), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', deliveryCarrier: 'correos-express', deliveryTrackingNumber: CORREOS_EXPRESS }));
  });

  it('reads the empty shipment as none, and what the redirect says of it as not found or FedEx\'s', () => {
    expect(readShipment(missing)).toBeNull();
    expect(() => readRedirect(redirect(''), 'ZZ0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => readRedirect(redirect(`https://www.fedex.com/apps/fedextrack/?tracknumbers=${FEDEX}`), FEDEX))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', deliveryCarrier: 'fedex', deliveryTrackingNumber: FEDEX }));
    for (const target of [`https://www.fedex.com/apps/fedextrack/?tracknumbers=${FEDEX}`, 'https://example.com/track?n=ZZ0000000001']) {
      expect(() => readRedirect(redirect(target), 'ZZ0000000001'), target).toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'IndeterminateError' }));
    }
    expect(() => readRedirect(JSON.stringify({ responseObject: null, hasError: true }), FEDEX)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads another shipment or a refusal as inconclusive, and refuses replies it cannot read', () => {
    expect(() => parseRangelShipment(withShipment({ trackingNumber: 'TEST0000000002' }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseRangelShipment(withShipment({ trackingNumber: 'TEST0000000002', clientReference: 'test0000000001' }), NUMBER)).toMatchObject({ current_stage: 'delivered' });
    expect(() => readShipment(JSON.stringify({ responseCode: 1, responseObject: null, hasError: true }))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const answer of ['<html></html>', '[]', JSON.stringify({ hasError: false, responseObject: [] }), body({ shippingId: null })]) {
      expect(() => readShipment(answer), answer.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    for (const fields of [{ history: {} }, { history: ['x'] }, { history: [{ ...history[0], effectiveDate: '14/03/2026 12:31' }] },
      { history: [{ ...history[0], effectiveDate: '2026-02-30T10:00:00' }] }, { history: [{ ...history[0], stateId: null }] }]) {
      expect(() => parseRangelShipment(withShipment(fields), NUMBER), JSON.stringify(fields).slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('stages each state as its statuses.json records, and lists the states that keep the stage before them', () => {
    for (const entry of statuses.entries) {
      const stage = 'stage' in entry ? entry.stage : undefined;
      expect(statusMap.stage(entry.code, entry.wording.toLowerCase()), entry.code).toBe(stage ?? undefined);
      expect(statusGapNote(statusMap, entry.code, entry.wording.toLowerCase()) !== undefined, entry.code).toBe(stage === null);
    }
  });

  it('asks as the tracking page does, follows its redirect for a number without a shipment, and reads the fuller history where it applies', async () => {
    const json = { 'Content-Type': 'application/json; charset=utf-8' };
    const unknown = routes({ shipment: new Response(missing, { status: 200, headers: json }), redirect: new Response(redirect(''), { status: 200, headers: json }) });
    const tracker = adapter(environment(unknown));
    await expect(tracker.track({ number: 'zz 0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('ZZ0000000001')).resolves.toEqual({ known: false });
    const [url, init] = unknown.mock.calls[0]!;
    expect(String(url)).toBe(`${SHIPMENT}ZZ0000000001`);
    expect(String(unknown.mock.calls[1]![0])).toBe(`${REDIRECT}ZZ0000000001`);
    expect(init).toMatchObject({ method: 'GET', headers: { Authorization: 'Bearer null' } });

    const fedex = routes({ shipment: new Response(missing, { status: 200, headers: json }),
      redirect: new Response(redirect(`https://www.fedex.com/apps/fedextrack/?tracknumbers=${FEDEX}`), { status: 200, headers: json }) });
    await expect(adapter(environment(fedex)).track({ number: FEDEX })).rejects.toMatchObject({ name: 'NoHistoryError', deliveryCarrier: 'fedex' });
    await expect(adapter(environment(fedex)).recognize!(FEDEX)).resolves.toEqual({ known: false });

    const answered = routes({ shipment: new Response(found, { status: 200, headers: json }) });
    await expect(adapter(environment(answered)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    expect(answered).toHaveBeenCalledTimes(1);

    const integrated = body({ integrationSystemID: 3, entityId: null, intSysClientId: 501, shippingOperationId: 'D' });
    const rows = JSON.stringify({ responseCode: 200, responseObject: [{ schDateTime: '2026-03-14T12:31:00+00:00', status: 1353, signature: null }], hasError: false });
    const fuller = routes({ shipment: new Response(integrated, { status: 200, headers: json }), history: new Response(rows, { status: 200, headers: json }) });
    await expect(adapter(environment(fuller)).track({ number: NUMBER })).resolves.toMatchObject({ events: [{ provider_code: '1353' }] });
    expect(String(fuller.mock.calls[1]![0])).toBe(`${FULL_HISTORY}?clientId=501&EntityId=0&shippingId=1000001&Operation=D`);
    const unanswered = routes({ shipment: new Response(integrated, { status: 200, headers: json }), history: new Response('', { status: 404 }) });
    expect((await adapter(environment(unanswered)).track({ number: NUMBER })).events).toHaveLength(7);

    for (const number of ['TEST-0000', '1234']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login' } }));
    await expect(adapter(environment(moved)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });
});
