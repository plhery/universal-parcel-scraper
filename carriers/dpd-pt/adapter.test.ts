import { readFileSync } from 'node:fs';
import { load } from 'cheerio';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { dpdParcelNumber } from '../../core/detection/dpd.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { askedOnlyWhenNamed } from '../../core/testing/recognition.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { IndeterminateError, NotFoundError } from '../../core/errors/index.js';
import { adapter, DPD_PT_TRACKER, dpdPtLookupUrl, type DpdPtGroupLookup, DpdPtTracker } from './adapter.js';
import { normalizeDpdPtNumber, parseDpdPt } from './parser.js';
import { DPD_PT_POINTS, DpdPtPoints, readDpdPtPoints, sharedDpdPtPoints } from './points.js';
import { dpdPtMappedStage, dpdPtStage, isDpdPtNotice, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = '09990000000101';
const AT_POINT = '09990000000202';
const IN_TRANSIT = '09990000000303';
const UNKNOWN = '09990000000404';
const REDIRECTED = '09990000000505';
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const delivered = page('delivered');
const edit = (change: (document: ReturnType<typeof load>) => void, body = delivered) => { const $ = load(body); change($); return $.html(); };
type Row = readonly [code: string, day: string, time: string, wording: string, comment?: string];
// Rows newest first, as the page lists them.
const history = (...rows: Row[]) => edit($ => $('tbody').html(rows.map(([code, day, time, wording, comment = '']) =>
  `<tr><td>${code}</td><td>${day}</td><td>${time}</td><td>${wording}</td><td>${comment}</td><td class="map-link"></td></tr>`).join('')));
const reply = (body: string, status = 200, headers: Record<string, string> = {}) => new Response(body,
  { status, headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const CHECK = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';
const stages = (body: string, number = DELIVERED) => parseDpdPt(body, number).events!.map(event => [event.provider_code, event.stage]);

describe('DPD Portugal tracking adapter', () => {
  it('asks the tracker for the parcel number once, as its search form does, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(delivered));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    // Typed with the label's check character, in lower case and with spaces.
    await expect(new DpdPtTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 0999 0000 0001 01z ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${DPD_PT_TRACKER}?reference=${DELIVERED}`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Accept: 'text/html', 'User-Agent': 'SyntheticHost/1.0' } });
  });

  it('asks the page the old address now redirects to, over the global fetch without a fetcher', async () => {
    expect(dpdPtLookupUrl(DELIVERED)).toBe(`https://tracking.dpd.pt/pt?reference=${DELIVERED}`);
    const global = vi.fn<typeof fetch>().mockImplementation(async () => reply(delivered));
    vi.stubGlobal('fetch', global);
    try {
      await expect(new DpdPtTracker().fetch(DELIVERED)).resolves.toMatchObject({ status: 'delivered' });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(String(global.mock.calls[0]![0])).toBe(dpdPtLookupUrl(DELIVERED));
  });

  it('reads a delivered history as wall clocks, newest first, with who took the parcel, without the window, the map or the proof', () => {
    const result = normalizeCarrierResult(parseDpdPt(delivered, DELIVERED));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'PROVA DE ENTREGA', last_update: null, last_update_local: '2026-03-05T11:30:00', expected_delivery: null,
      signed_by: 'ANA EXEMPLO' });
    expect(viewerText(result)).not.toContain('ANA EXEMPLO');
    expect(result.pickup_point).toBeUndefined();
    expect(result.events?.map(event => [event.local_time, event.provider_code, event.description, event.stage, event.stage_source])).toEqual([
      ['2026-03-05T11:30:00', 'POD', 'PROVA DE ENTREGA', 'delivered', 'carrier_map'],
      // Messages to the recipient keep the stage of the scan before them.
      ['2026-03-05T10:51:00', '709', 'MENSAGEM "A PROXIMA ENTREGA" ENVIADA', 'out_for_delivery', 'none'],
      ['2026-03-05T09:01:00', '706', 'HORÁRIO DE ENTREGA ENVIADA AO DESTINATÁRIO', 'out_for_delivery', 'none'],
      // The page lists this van scan twice.
      ['2026-03-05T07:50:00', 'OFD', 'EM DISTRIBUIÇÃO', 'out_for_delivery', 'carrier_map'],
      ['2026-03-04T18:05:00', '402', 'RETORNO ARMAZÉM PARA ENTREGA', 'in_transit', 'carrier_map'],
      ['2026-03-04T14:25:00', '506', 'AUSÊNCIA DO DESTINATÁRIO', 'failed_attempt', 'carrier_map'],
      ['2026-03-04T08:37:00', 'OFD', 'EM DISTRIBUIÇÃO', 'out_for_delivery', 'carrier_map'],
      ['2026-03-03T21:26:00', 'PEC', 'ENTRADA EM ARMAZÉM', 'in_transit', 'carrier_map'],
      ['2026-03-03T02:52:00', 'HUB', 'PASSAGEM POR HUB', 'in_transit', 'carrier_map'],
      ['2026-03-02T19:10:00', 'INB', 'ENTRADA EM ARMAZÉM', 'in_transit', 'carrier_map'],
      // The courier's collection hands on the parcel the pickup point took in from the sender.
      ['2026-03-02T18:40:00', 'COL', 'ENCOMENDA RECOLHIDA', 'in_transit', 'carrier_map'],
      ['2026-03-02T16:20:00', '012', 'ENTREGUE À DPD PELO PONTO DE ENTREGA', 'in_transit', 'carrier_map'],
      ['2026-03-01T18:28:00', '007', 'DEPOSITADO PELO CLIENTE/EXPEDIDOR', 'accepted', 'carrier_map'],
    ]);
    expect(result.events?.every(event => !event.time && !event.location && !event.point)).toBe(true);
    const json = JSON.stringify({ ...result, signed_by: undefined });
    for (const kept of ['ANA EXEMPLO', '10:45', 'REF0000001', '999', '38.7', 'example.invalid']) expect(json, kept).not.toContain(kept);
  });

  it('reads a parcel waiting at a pickup point with the point the pickup point scan names', () => {
    const result = parseDpdPt(page('at-pickup-point'), AT_POINT);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup',
      last_status_text: 'RECEPCIONADO PELO PONTO DE ENTREGA', last_update_local: '2026-10-13T15:30:00', pickup_point: 'PAPELARIA EXEMPLO' });
    expect(result.events?.map(event => [event.provider_code, event.stage])).toEqual([
      ['002', 'ready_for_pickup'], ['001', 'ready_for_pickup'], ['521', 'failed_attempt'], ['OFD', 'out_for_delivery'],
      ['PEC', 'in_transit'], ['HUB', 'in_transit'],
    ]);
    expect(JSON.stringify(result)).not.toContain('PT00001');
    // The recipient's collection there names the point; a door delivery after it does not.
    const collected = history(['POD', '14-10-2026', '15:52', 'PROVA DE ENTREGA', 'Ana Exemplo'], ['706', '14-10-2026', '09:00', 'HORÁRIO DE ENTREGA ENVIADA AO DESTINATÁRIO'],
      ['002', '13-10-2026', '18:45', 'RECEPCIONADO PELO PONTO DE ENTREGA', 'LOJA EXEMPLO'], ['001', '13-10-2026', '18:21', 'ENTREGUE PELA DPD NO PONTO DE ENTREGA', 'PT00002']);
    expect(parseDpdPt(collected, DELIVERED)).toMatchObject({ current_stage: 'delivered', pickup_point: 'LOJA EXEMPLO', signed_by: 'Ana Exemplo' });
    const door = history(['POD', '15-10-2026', '11:00', 'PROVA DE ENTREGA'], ['OFD', '15-10-2026', '08:00', 'EM DISTRIBUIÇÃO'],
      ['002', '13-10-2026', '18:45', 'RECEPCIONADO PELO PONTO DE ENTREGA', 'LOJA EXEMPLO']);
    expect(parseDpdPt(door, DELIVERED).pickup_point).toBeUndefined();
    const unnamed = history(['002', '13-10-2026', '18:45', 'RECEPCIONADO PELO PONTO DE ENTREGA']);
    expect(parseDpdPt(unnamed, DELIVERED)).toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(parseDpdPt(unnamed, DELIVERED).pickup_point).toBeUndefined();
  });

  it('reads the proof of delivery that hands the parcel to its pickup point as no delivery, and the collection after it as one', () => {
    const point: Row[] = [['POD', '13-10-2026', '10:33', 'PROVA DE ENTREGA', 'LOCKER LOJA'], ['002', '13-10-2026', '10:32', 'RECEPCIONADO PELO PONTO DE ENTREGA', 'LOCKER LOJA EXEMPLO']];
    const waiting = parseDpdPt(history(...point), DELIVERED);
    expect(waiting).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'LOCKER LOJA EXEMPLO', last_status_text: 'RECEPCIONADO PELO PONTO DE ENTREGA' });
    expect(waiting).not.toHaveProperty('signed_by');
    expect(waiting).not.toHaveProperty('delivery_note');
    expect(parseDpdPt(history(['POD', '14-10-2026', '17:21', 'PROVA DE ENTREGA', 'Ana Exemplo'], ...point), DELIVERED))
      .toMatchObject({ current_stage: 'delivered', pickup_point: 'LOCKER LOJA EXEMPLO', signed_by: 'Ana Exemplo' });
    // A shop that signs the next day signs for the collection.
    expect(stages(history(['POD', '14-10-2026', '10:33', 'PROVA DE ENTREGA', 'LOCKER LOJA'], point[1]!))).toEqual([['POD', 'delivered'], ['002', 'ready_for_pickup']]);
  });

  it('tells no country code as a signer, and a locker as where the parcel was left', () => {
    const signed = (comment: string) => parseDpdPt(history(['POD', '14-10-2026', '12:00', 'PROVA DE ENTREGA', comment], ['HUB', '12-10-2026', '12:00', 'CHEGADA AO HUB', 'ES']), DELIVERED);
    expect(signed('ES')).not.toHaveProperty('signed_by');
    expect(signed('ES Ana Exemplo').signed_by).toBe('Ana Exemplo');
    // The first two letters of a name that no scan writes as a country.
    expect(signed('JO Exemplo').signed_by).toBe('JO Exemplo');
    const left = signed('LOCKER');
    expect(left).toMatchObject({ current_stage: 'delivered', delivery_note: 'LOCKER' });
    expect(left).not.toHaveProperty('signed_by');
    expect(viewerText(left)).not.toContain('LOCKER');
  });

  it('reads an invalid PIN at the door as a notice, so the proof of delivery after it or at its minute is the delivery', () => {
    const round = ['OFD', '09-12-2026', '08:34', 'EM DISTRIBUIÇÃO'] as const;
    const before = parseDpdPt(history(['POD', '09-12-2026', '13:00', 'PROVA DE ENTREGA'], ['523', '09-12-2026', '12:59', 'PIN INVÁLIDO'], round), DELIVERED);
    expect(before).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map' });
    expect(before.events?.map(event => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['POD', 'delivered', 'carrier_map'], ['523', 'out_for_delivery', 'none'], ['OFD', 'out_for_delivery', 'carrier_map'],
    ]);
    const same = parseDpdPt(history(['523', '07-12-2026', '13:49', 'PIN INVÁLIDO'], ['POD', '07-12-2026', '13:49', 'PROVA DE ENTREGA'], round), DELIVERED);
    expect(same).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'PROVA DE ENTREGA' });
    expect(same.events?.[0]).toMatchObject({ provider_code: '523', stage: 'delivered', stage_source: 'none' });
  });

  it('reads a parcel back at the depot after a failed attempt, keeping a request without a stage', () => {
    const result = parseDpdPt(page('in-transit'), IN_TRANSIT);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'ENVIO EM ARMAZÉM',
      last_update_local: '2026-10-15T18:44:00' });
    expect(result.events?.map(event => [event.provider_code, event.description, event.stage, event.stage_source])).toEqual([
      ['743', 'PEDIDO DE ALTERAÇÃO DE MORADA', 'in_transit', 'none'],
      ['410', 'ENVIO EM ARMAZÉM', 'in_transit', 'carrier_map'],
      ['403', 'RETORNO ARMAZÉM (PÁRA AEP)', 'in_transit', 'carrier_map'],
      // With the driver's note on what the address lacks.
      ['501', 'ENDEREÇO DO DESTINATÁRIO INCOMPLETO OU ILEGÍVEL (FALTA NR PORTA)', 'failed_attempt', 'carrier_map'],
      ['OFD', 'EM DISTRIBUIÇÃO', 'out_for_delivery', 'carrier_map'],
      ['PEC', 'ENTRADA EM ARMAZÉM', 'in_transit', 'carrier_map'],
      ['HUB', 'PASSAGEM POR HUB', 'in_transit', 'carrier_map'],
      ['HUB', 'PASSAGEM POR HUB', 'in_transit', 'carrier_map'],
      ['INB', 'ENTRADA EM ARMAZÉM', 'in_transit', 'carrier_map'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/SAC|"NL"/);
  });

  it("follows a failed attempt's wording with the reason in words, not with a code, a reference or the wording again", () => {
    const attempt = (comment: string) => parseDpdPt(history(['506', '04-03-2026', '14:25', 'AUSÊNCIA DO DESTINATÁRIO', comment]), DELIVERED);
    expect(attempt('Portaria fechada')).toMatchObject({ current_stage: 'failed_attempt', last_status_text: 'AUSÊNCIA DO DESTINATÁRIO (Portaria fechada)' });
    for (const comment of ['', '999', 'SAC', 'PT00001', 'REFER0000001', 'Ausência do destinatário']) {
      expect(attempt(comment).last_status_text, comment).toBe('AUSÊNCIA DO DESTINATÁRIO');
    }
  });

  it("reads the recipient's request for another address during the round as a notice, and the pickup point after it", () => {
    const result = parseDpdPt(page('redirected'), REDIRECTED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update_local: '2026-10-17T12:05:00' });
    expect(result.events?.map(event => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['POD', 'delivered', 'carrier_map'],
      ['002', 'ready_for_pickup', 'carrier_map'],
      ['001', 'ready_for_pickup', 'carrier_map'],
      ['733', 'out_for_delivery', 'none'],
      ['OFD', 'out_for_delivery', 'carrier_map'],
      ['PEC', 'in_transit', 'carrier_map'],
      ['HUB', 'in_transit', 'carrier_map'],
    ]);
    expect(isDpdPtNotice('733')).toBe(true);
    // The request is the newest scan for a while: the parcel stays out for delivery.
    expect(parseDpdPt(edit($ => $('tbody tr').slice(0, 3).remove(), page('redirected')), REDIRECTED))
      .toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
  });

  it('stages collections by the scans before them and a delivery after an ordered return as returned', () => {
    expect(stages(history(['COL', '14-10-2026', '16:11', 'ENCOMENDA RECOLHIDA', 'REF0000002']))).toEqual([['COL', 'accepted']]);
    // The point's hand-over with no drop-off listed before it accepts the parcel, and the collection at the same visit follows.
    const handedOver = history(['HUB', '15-10-2026', '02:00', 'PASSAGEM POR HUB', 'ZZ'], ['COL', '14-10-2026', '17:05', 'ENCOMENDA RECOLHIDA'],
      ['012', '14-10-2026', '17:04', 'ENTREGUE À DPD PELO PONTO DE ENTREGA']);
    expect(stages(handedOver)).toEqual([['HUB', 'in_transit'], ['COL', 'in_transit'], ['012', 'accepted']]);
    // Nobody collected the parcel at the point, so it went back to the sender.
    const returned = history(['POD', '14-08-2026', '15:33', 'PROVA DE ENTREGA', 'SENDER'], ['OFD', '14-08-2026', '08:24', 'EM DISTRIBUIÇÃO'],
      ['424', '13-08-2026', '10:58', 'DEVOLUÇÃO AO EXPEDIDOR'], ['012', '12-08-2026', '10:16', 'ENTREGUE À DPD PELO PONTO DE ENTREGA'],
      ['008', '11-08-2026', '00:05', 'DATA DE PERMANÊNCIA EM LOJA EXPIRADA'], ['002', '04-08-2026', '10:28', 'RECEPCIONADO PELO PONTO DE ENTREGA', 'LOJA EXEMPLO']);
    expect(parseDpdPt(returned, DELIVERED)).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'PROVA DE ENTREGA' });
    expect(parseDpdPt(returned, DELIVERED).pickup_point).toBeUndefined();
    // The proof of a return's delivery to the sender names no one who took the parcel for its recipient.
    expect(parseDpdPt(returned, DELIVERED).signed_by).toBeUndefined();
    expect(stages(returned)).toEqual([['POD', 'returned'], ['OFD', 'exception'], ['424', 'exception'], ['012', 'in_transit'],
      ['008', 'exception'], ['002', 'ready_for_pickup']]);
    const sentBack = history(['611', '18-09-2026', '09:44', 'ENCOMENDA DEVOLVIDA AO EXPEDIDOR', 'PT00'], ['POD', '09-09-2026', '17:13', 'PROVA DE ENTREGA']);
    expect(parseDpdPt(sentBack, DELIVERED)).toMatchObject({ current_stage: 'returned', last_status_text: 'ENCOMENDA DEVOLVIDA AO EXPEDIDOR' });
    // A code the map does not know falls to the wording rules, else has no stage.
    const unmapped = history(['999', '15-10-2026', '10:00', 'ENTREGUE'], ['998', '15-10-2026', '09:00', 'SAMPLE EVENT'],
      ['706', '15-10-2026', '08:30', 'HORÁRIO DE ENTREGA ENVIADA AO DESTINATÁRIO']);
    const result = parseDpdPt(unmapped, DELIVERED);
    expect(result.events?.[0]).toMatchObject({ stage: 'delivered', stage_source: expect.stringMatching(/^wording:/) });
    expect(result.events?.[1]?.stage).toBeUndefined();
    expect(result.events?.[2]).toMatchObject({ stage: 'registered', stage_source: 'none' });
    expect(result).toMatchObject({ current_stage: 'delivered', current_stage_source: expect.stringMatching(/^wording:/) });
    expect(parseDpdPt(history(['998', '15-10-2026', '09:00', 'SAMPLE EVENT']), DELIVERED)).toMatchObject({ status: 'unknown',
      last_status_text: 'SAMPLE EVENT', last_update_local: '2026-10-15T09:00:00' });
    expect(parseDpdPt(history(['998', '5-1-2026', '9:00', 'SAMPLE EVENT']), DELIVERED).last_update_local).toBe('2026-01-05T09:00:00');
  });

  it("reads an operational problem of DPD's own at a depot or a hub as an exception, until later scans move the parcel on", () => {
    const stopped = history(['413', '20-10-2026', '07:00', 'ANOMALIA OPERACIONAL'], ['PEC', '20-10-2026', '07:00', 'ENTRADA EM ARMAZÉM']);
    expect(parseDpdPt(stopped, DELIVERED)).toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map' });
    const waiting = history(['419', '25-11-2026', '11:03', 'ANOMALIA OPERACIONAL'], ['PEC', '19-11-2026', '18:11', 'ENTRADA EM ARMAZÉM']);
    expect(parseDpdPt(waiting, DELIVERED)).toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map' });
    const later = history(['411', '9-10-2026', '14:00', 'ANOMALIA OPERACIONAL'], ['PEC', '5-10-2026', '21:00', 'ENTRADA EM ARMAZÉM']);
    expect(parseDpdPt(later, DELIVERED)).toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map' });
    const moved = history(['PEC', '23-10-2026', '20:00', 'ENTRADA EM ARMAZÉM'], ['420', '21-10-2026', '02:00', 'ANOMALIA OPERACIONAL', 'ZZ'],
      ['HUB', '21-10-2026', '02:00', 'PASSAGEM POR HUB', 'ZZ'], ['COL', '20-10-2026', '09:00', 'ENCOMENDA RECOLHIDA']);
    expect(stages(moved)).toEqual([['PEC', 'in_transit'], ['420', 'exception'], ['HUB', 'in_transit'], ['COL', 'accepted']]);
    expect(parseDpdPt(moved, DELIVERED)).toMatchObject({ current_stage: 'in_transit' });
    // A round that a breakdown or damage ends, then the depot that keeps the parcel for its wrong postcode.
    const kept = history(['743', '17-12-2026', '13:00', 'PEDIDO DE ALTERAÇÃO DE MORADA'], ['401', '16-12-2026', '10:00', 'PROBLEMA NO ENDEREÇO PARA ENTREGA', 'CP ERRADO'],
      ['402', '15-12-2026', '19:00', 'RETORNO ARMAZÉM PARA ENTREGA'], ['515', '15-12-2026', '16:00', 'ANOMALIA OPERACIONAL', 'AVARIA'], ['OFD', '15-12-2026', '08:00', 'EM DISTRIBUIÇÃO']);
    expect(stages(kept)).toEqual([['743', 'exception'], ['401', 'exception'], ['402', 'in_transit'], ['515', 'failed_attempt'], ['OFD', 'out_for_delivery']]);
  });

  it('reads a proof of delivery later scans take back as no step, and a parcel sent back as a return under way', () => {
    const returning = [
      ['611', '30-10-2026', '08:40', 'ENCOMENDA DEVOLVIDA AO EXPEDIDOR'], ['410', '23-10-2026', '09:00', 'ENVIO EM ARMAZÉM'],
      ['403', '22-10-2026', '18:30', 'RETORNO ARMAZÉM (PÁRA AEP)'], ['506', '22-10-2026', '15:00', 'AUSÊNCIA DO DESTINATÁRIO'],
      ['OFD', '22-10-2026', '08:30', 'EM DISTRIBUIÇÃO'], ['402', '21-10-2026', '19:10', 'RETORNO ARMAZÉM PARA ENTREGA'],
      ['POD', '21-10-2026', '12:50', 'PROVA DE ENTREGA'], ['OFD', '21-10-2026', '08:20', 'EM DISTRIBUIÇÃO'],
      ['PEC', '21-10-2026', '06:00', 'ENTRADA EM ARMAZÉM'],
    ] as const;
    const onTheWay = history(['HUB', '31-10-2026', '06:10', 'PASSAGEM POR HUB'], ['PEC', '30-10-2026', '19:00', 'ENTRADA EM ARMAZÉM'], ...returning);
    expect(parseDpdPt(onTheWay, DELIVERED)).toMatchObject({ status: 'exception', current_stage: 'exception',
      current_stage_source: 'carrier_map', last_status_text: 'PASSAGEM POR HUB', expected_delivery: null });
    expect(parseDpdPt(onTheWay, DELIVERED).events?.map(event => event.return_state).slice(0, 4)).toEqual(['under_way', 'under_way', 'under_way', undefined]);
    expect(parseDpdPt(onTheWay, DELIVERED).events?.map(event => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['HUB', 'exception', 'carrier_map'], ['PEC', 'exception', 'carrier_map'], ['611', 'exception', 'carrier_map'],
      ['410', 'in_transit', 'carrier_map'], ['403', 'in_transit', 'carrier_map'], ['506', 'failed_attempt', 'carrier_map'],
      ['OFD', 'out_for_delivery', 'carrier_map'], ['402', 'in_transit', 'carrier_map'], ['POD', 'out_for_delivery', 'none'],
      ['OFD', 'out_for_delivery', 'carrier_map'], ['PEC', 'in_transit', 'carrier_map'],
    ]);
    // With no later scan, the parcel is back with the sender; so it is after the delivery back to the sender.
    expect(parseDpdPt(history(...returning), DELIVERED)).toMatchObject({ current_stage: 'returned' });
    const back = history(['POD', '03-11-2026', '11:00', 'PROVA DE ENTREGA'], ['HUB', '31-10-2026', '06:10', 'PASSAGEM POR HUB'], ...returning);
    expect(parseDpdPt(back, DELIVERED)).toMatchObject({ current_stage: 'returned', last_status_text: 'PROVA DE ENTREGA' });
    expect(stages(back).slice(0, 3)).toEqual([['POD', 'returned'], ['HUB', 'exception'], ['611', 'exception']]);
  });

  it("places a depot's scan by its map link or its country, and never the recipient's door", () => {
    const link = (at: string) => `https://www.google.com/maps/search/?api=1&query=${at}`;
    const body = edit($ => $('tbody').html(([
      ['POD', 'PROVA DE ENTREGA', 'ANA EXEMPLO', '38.817974%2C-9.178996'], ['506', 'AUSÊNCIA DO DESTINATÁRIO', '', '38.817974%2C-9.178996'],
      ['OFD', 'EM DISTRIBUIÇÃO', '', '38.602583%2C-9.058444'], ['PEC', 'ENTRADA EM ARMAZÉM', '', '40.628165%2C-7.883411'],
      ['402', 'RETORNO ARMAZÉM PARA ENTREGA', '', '37.100000%2C-8.100000'], ['410', 'ENVIO EM ARMAZÉM', 'SAC', ''],
      ['HUB', 'PASSAGEM POR HUB', 'NL', ''], ['INB', 'ENTRADA EM ARMAZÉM', '276', ''], ['HUB', 'PASSAGEM POR HUB', '955', ''],
      ['402', 'RETORNO ARMAZÉM PARA ENTREGA', '', '41.241470%2C-8.525650'], ['PEC', 'ENTRADA EM ARMAZÉM', '', '40.202520%2C-8.508446'],
      ['INB', 'ENTRADA EM ARMAZÉM', 'TR', ''],
    ] as const).map(([code, wording, comment, at], index) => `<tr><td>${code}</td><td>${20 - index}-10-2026</td><td>08:00</td><td>${wording}</td>
      <td>${comment}</td><td class="map-link">${at ? `<a href="${link(at)}">Ver Mapa</a>` : ''}</td></tr>`).join('')));
    const { events } = normalizeCarrierResult(parseDpdPt(body, DELIVERED));
    expect(events?.map(event => [event.provider_code, event.location, event.point])).toEqual([
      ['POD', undefined, undefined], ['506', undefined, undefined],
      ['OFD', 'Seixal', { latitude: 38.6026, longitude: -9.0584 }], ['PEC', 'Viseu', { latitude: 40.6282, longitude: -7.8834 }],
      // A depot the table doesn't know, the department that holds the parcel, and a number that is no country's.
      ['402', undefined, undefined], ['410', undefined, undefined],
      ['HUB', 'Netherlands', undefined], ['INB', 'Germany', undefined], ['HUB', undefined, undefined],
      ['402', 'Alfena', { latitude: 41.2415, longitude: -8.5256 }], ['PEC', 'Taveiro', { latitude: 40.2025, longitude: -8.5084 }],
      ['INB', expect.stringMatching(/^T[uü]rk/), undefined],
    ]);
  });

  it("dates a hub scan abroad on Lisbon's clock, and leaves the others to their places", () => {
    const body = edit($ => $('tbody').html([
      ['PEC', '05-07-2026', '07:10', '', 'https://www.google.com/maps/search/?api=1&query=40.628165%2C-7.883411'],
      ['HUB', '02-07-2026', '19:45', 'DE', ''], ['INB', '10-12-2026', '19:45', '056', ''], ['HUB', '01-07-2026', '09:20', 'PT', ''],
    ].map(([code, day, time, comment, at]) => `<tr><td>${code}</td><td>${day}</td><td>${time}</td><td>PASSAGEM POR HUB</td>
      <td>${comment}</td><td class="map-link">${at ? `<a href="${at}">Ver Mapa</a>` : ''}</td></tr>`).join('')));
    expect(parseDpdPt(body, DELIVERED).events?.map(event => [event.location, event.local_time, event.time, event.time_zone_basis])).toEqual([
      ['Viseu', '2026-07-05T07:10:00', undefined, undefined],
      ['Germany', '2026-07-02T19:45:00', '2026-07-02T19:45:00+01:00', 'carrier'],
      ['Belgium', '2026-12-10T19:45:00', '2026-12-10T19:45:00+00:00', 'carrier'],
      ['Portugal', '2026-07-01T09:20:00', undefined, undefined],
    ]);
  });

  it('leaves out the expected delivery day, which is dated when DPD set it', () => {
    const forecast = history(['714', '20-10-2026', '16:25', 'DATA PREVISTA DE ENTREGA'], ['INB', '20-10-2026', '16:09', 'ENTRADA EM ARMAZÉM']);
    expect(parseDpdPt(forecast, DELIVERED)).toMatchObject({ last_status_text: 'ENTRADA EM ARMAZÉM', last_update_local: '2026-10-20T16:09:00' });
    expect(stages(forecast)).toEqual([['INB', 'in_transit']]);
    expect(() => parseDpdPt(history(['714', '20-10-2026', '16:25', 'DATA PREVISTA DE ENTREGA']), DELIVERED))
      .toThrowError(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('gives the hour the delivery-day message names as the expected delivery, while that delivery is ahead', () => {
    const window = ['706', '20-10-2026', '08:55', 'HORÁRIO DE ENTREGA ENVIADA AO DESTINATÁRIO', '10:45 - 11:45'] as const;
    const van = ['OFD', '20-10-2026', '07:40', 'EM DISTRIBUIÇÃO'] as const;
    const depot = ['PEC', '19-10-2026', '21:10', 'ENTRADA EM ARMAZÉM'] as const;
    expect(parseDpdPt(history(window, van, depot), DELIVERED)).toMatchObject({ status: 'out_for_delivery', expected_delivery: '2026-10-20 10:45–11:45' });
    expect(parseDpdPt(history(['709', '20-10-2026', '10:20', 'MENSAGEM "A PROXIMA ENTREGA" ENVIADA'], window, depot), DELIVERED))
      .toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-10-20 10:45–11:45' });
    for (const ended of [
      // A failed attempt, a return to the depot, a later day, the delivery itself.
      history(['506', '20-10-2026', '11:50', 'AUSÊNCIA DO DESTINATÁRIO'], window, van),
      history(['403', '20-10-2026', '18:00', 'RETORNO ARMAZÉM (PÁRA AEP)'], window, van),
      history(['OFD', '21-10-2026', '07:40', 'EM DISTRIBUIÇÃO'], window, van),
      history(['POD', '20-10-2026', '11:30', 'PROVA DE ENTREGA'], window, van),
      // No hours, or hours that do not make a window.
      history(['706', '20-10-2026', '08:55', 'HORÁRIO DE ENTREGA ENVIADA AO DESTINATÁRIO'], van),
      history(['706', '20-10-2026', '08:55', 'HORÁRIO DE ENTREGA ENVIADA AO DESTINATÁRIO', '11:45 - 10:45'], van),
    ]) expect(parseDpdPt(ended, DELIVERED).expected_delivery).toBeNull();
  });

  it('reads the page’s notice for an unknown number as not found, and an empty table as no history', async () => {
    expect(() => parseDpdPt(page('not-found'), UNKNOWN)).toThrowError(expect.objectContaining({ kind: 'not_found' }));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(page('not-found')));
    await expect(carrier(fetcher).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(() => parseDpdPt(page('not-found').replace('No results were found', 'Erro'), UNKNOWN))
      .toThrowError(expect.objectContaining({ kind: 'schema' }));
    // The notice in Portuguese, under the heading without its colon, as the page wrote both before.
    const portuguese = page('not-found').replace('No results were found for', 'Não encontrámos resultados para')
      .replace('Nº de encomenda: ', 'Nº de encomenda');
    expect(() => parseDpdPt(portuguese, UNKNOWN)).toThrowError(expect.objectContaining({ kind: 'not_found' }));
    // Its later wording ends with a full stop; the same words about another number say nothing of this one.
    const later = page('not-found').replace(`No results were found for ${UNKNOWN}`, `Não foram encontrados resultados para ${UNKNOWN}.`);
    expect(later).toContain('Não foram encontrados');
    expect(() => parseDpdPt(later, UNKNOWN)).toThrowError(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseDpdPt(later.replace(`${UNKNOWN}.`, `${UNKNOWN}7.`), UNKNOWN)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    // The page answers some references with an empty table and neither scans nor a notice.
    expect(() => parseDpdPt(history(), DELIVERED)).toThrowError(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
  });

  it('reads a bot check, whatever its status, as a challenge', async () => {
    expect(() => parseDpdPt(CHECK, DELIVERED)).toThrowError(expect.objectContaining({ kind: 'challenge' }));
    for (const status of [200, 403]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(CHECK, status));
      await expect(carrier(fetcher).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'challenge' });
    }
  });

  it('binds the page to the whole number asked', () => {
    for (const other of [IN_TRANSIT, `${DELIVERED}Z`, DELIVERED.slice(1), '']) {
      for (const heading of [`Nº de encomenda: ${other}`, `Nº de encomenda${other}`]) {
        const body = edit($ => $('.reference-label span').text(heading));
        expect(() => parseDpdPt(body, DELIVERED), heading).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
      }
    }
    expect(parseDpdPt(edit($ => $('.reference-label span').text(`Nº de encomenda${DELIVERED}`)), DELIVERED).status).toBe('delivered');
    const notice = page('not-found').replace(`found for ${UNKNOWN}`, `found for ${IN_TRANSIT}`);
    expect(() => parseDpdPt(notice, UNKNOWN)).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });

  it('rejects changed pages and bounds the history', () => {
    for (const body of [
      edit($ => $('.reference-label').remove()), edit($ => $('.reference-label').clone().appendTo('body')),
      edit($ => $('.reference-label span').text(`Reference ${DELIVERED}`)), edit($ => $('table').clone().appendTo('.trace')),
      edit($ => $('table').remove()), edit($ => $('thead th').eq(1).text('Day')), edit($ => $('tbody tr').first().children('td').last().remove()),
      history(['POD', '31-02-2026', '11:30', 'PROVA DE ENTREGA']), history(['POD', '2026-03-05', '11:30', 'PROVA DE ENTREGA']),
      history(['POD', '05-03-2026', '24:00', 'PROVA DE ENTREGA']), history(['', '05-03-2026', '11:30', 'PROVA DE ENTREGA']),
      history(['P-D', '05-03-2026', '11:30', 'PROVA DE ENTREGA']), history(['POD', '05-03-2026', '11:30', '']),
      history(...Array.from({ length: 501 }, (_, index) => ['HUB', '05-03-2026', `1${index % 10}:${String(index % 60).padStart(2, '0')}`, 'PASSAGEM POR HUB'] as const)),
      '<html><body><p>Site em manutenção</p></body></html>', '',
    ]) {
      expect(() => parseDpdPt(body, DELIVERED)).toThrowError(expect.objectContaining({ kind: expect.stringMatching(/^(?:schema|indeterminate)$/) }));
    }
    const long = history(...Array.from({ length: 150 }, (_, index) => ['HUB', `${String(28 - Math.floor(index / 60)).padStart(2, '0')}-02-2026`,
      `${String(23 - Math.floor((index % 60) / 10)).padStart(2, '0')}:${String(59 - (index % 10)).padStart(2, '0')}`, 'PASSAGEM POR HUB'] as const));
    const result = parseDpdPt(long, DELIVERED);
    expect(result.events).toHaveLength(100);
    expect(result).toMatchObject({ history_truncated: true, last_update_local: '2026-02-28T23:59:00' });
  });

  it('takes DPD parcel numbers, with or without a matching check character, and nothing else, without a request', async () => {
    expect(normalizeDpdPtNumber(' 0999-0000-0001-01 ')).toBe(DELIVERED);
    expect(normalizeDpdPtNumber(`${AT_POINT}r`)).toBe(AT_POINT);
    const fetcher = vi.fn<typeof fetch>();
    for (const number of [`${DELIVERED}A`, DELIVERED.slice(1), `${DELIVERED}0`.repeat(2), '1050174241169U', 'ZZ000000014PT', '', '0'.repeat(80)]) {
      expect(() => normalizeDpdPtNumber(number), number).toThrowError(expect.objectContaining({ kind: 'invalid_input' }));
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
      await expect(carrier(fetcher).recognize!(number), number).resolves.toEqual({ known: false });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('recognizes a known parcel and an unknown number from plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(delivered)).mockResolvedValueOnce(reply(page('not-found')))
      .mockResolvedValueOnce(reply(history()));
    // A local clock dates the last activity without an instant.
    await expect(carrier(fetcher).recognize!(DELIVERED)).resolves.toEqual({ known: true, lastActivityAt: null, lastActivityLocal: '2026-03-05T11:30:00', finished: true });
    await expect(carrier(fetcher).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(carrier(fetcher).recognize!(DELIVERED)).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('gives the day the interactive message names as the expected delivery, while it still stands', () => {
    const message = (day: string) => ['700', '19-10-2026', '20:05', 'INFORMAÇÃO INTERACTIVA DE PREVISÃO DE ENTREGA', day] as const;
    const depot = ['PEC', '19-10-2026', '19:10', 'ENTRADA EM ARMAZÉM'] as const;
    const van = ['OFD', '20-10-2026', '07:40', 'EM DISTRIBUIÇÃO'] as const;
    const expected = (...rows: Parameters<typeof history>) => parseDpdPt(history(...rows), DELIVERED).expected_delivery;
    expect(expected(message('20261020'), depot)).toBe('2026-10-20');
    expect(expected(['HUB', '20-10-2026', '03:10', 'PASSAGEM POR HUB'], message('20261020'), depot)).toBe('2026-10-20');
    expect(expected(van, message('20261020'), depot)).toBe('2026-10-20');
    // The window of the delivery-day message says more.
    expect(expected(['706', '20-10-2026', '08:55', 'HORÁRIO DE ENTREGA ENVIADA AO DESTINATÁRIO', '12:20 - 13:20'], van, message('20261020'), depot))
      .toBe('2026-10-20 12:20–13:20');
    for (const rows of [
      // A round on another day, a failed attempt, a depot scan past the day, a request for another delivery, the delivery itself.
      [van, message('20261021'), depot],
      [['402', '20-10-2026', '18:30', 'RETORNO ARMAZÉM PARA ENTREGA'], ['506', '20-10-2026', '11:50', 'AUSÊNCIA DO DESTINATÁRIO'], van, message('20261020'), depot],
      [['PEC', '21-10-2026', '03:00', 'ENTRADA EM ARMAZÉM'], message('20261020'), depot],
      [['741', '19-10-2026', '21:00', 'PEDIDO DE NOVA ENTREGA'], message('20261020'), depot],
      [['POD', '20-10-2026', '11:30', 'PROVA DE ENTREGA'], van, message('20261020'), depot],
      // No day, no real day, or one already past when the message was sent.
      [message(''), depot], [message('20261320'), depot], [message('20261018'), depot],
    ] satisfies Parameters<typeof history>[]) expect(expected(...rows), JSON.stringify(rows[0])).toBeNull();
  });

  it('keeps the tracker’s rate limit with its retry window', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('Too many requests',
      { status: 429, headers: { 'Content-Type': 'text/plain', 'Retry-After': '30' } }));
    await expect(carrier(fetcher).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 30_000 });
    await expect(carrier(fetcher).recognize!(DELIVERED)).rejects.toMatchObject({ kind: 'rate_limited' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([[403, 'challenge'], [302, 'transport'], [404, 'indeterminate'], [410, 'indeterminate'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'keeps HTTP %s as %s during retrieval and recognition, without a retry', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(page('not-found'), status));
      await expect(carrier(fetcher).track({ number: UNKNOWN })).rejects.toMatchObject({ kind });
      await expect(carrier(fetcher).recognize!(UNKNOWN)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

  it('tries once more after a failed connection, inside the caller’s budget', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(reply(delivered));
    await expect(carrier(flaky).track({ number: DELIVERED })).resolves.toMatchObject({ status: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const immediate = vi.fn<typeof fetch>().mockResolvedValue(reply(delivered));
    await expect(carrier(immediate).track({ number: DELIVERED }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    await expect(carrier(immediate).track({ number: DELIVERED }, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
    expect(immediate).not.toHaveBeenCalled();
    const slow = vi.fn<typeof fetch>((_input, init) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    }));
    // The first try's timeout and the budget's end come close together; either is a correct answer.
    await expect(carrier(slow).track({ number: DELIVERED }, { budgetMs: 20.5 }))
      .rejects.toMatchObject({ kind: expect.stringMatching(/^(?:transport|budget)$/) });
    expect(slow.mock.calls.length).toBeLessThanOrEqual(2);
    expect(slow.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
    const large = vi.fn<typeof fetch>().mockResolvedValue(new Response(new Uint8Array(1_100_000)));
    await expect(carrier(large).track({ number: DELIVERED })).rejects.toThrow('unexpectedly large');
  });

  it('asks DPD’s group service about a number from its own depots that the page does not know yet', async () => {
    // A synthetic number from one of DPD Portugal's depots, before its first scan.
    const own = '09700000000505';
    const ordered = { status: 'registered', current_stage: 'registered', events: [{ description: 'Order created' }] } as never;
    const group = vi.fn<DpdPtGroupLookup>(async () => ordered);
    const steps: string[] = [];
    const recorder = { ...NOOP_RECORDER, step: (record: { step: string; outcome: string }) => { steps.push(`${record.step}:${record.outcome}`); } };
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(page('not-found').replaceAll(UNKNOWN, own)));
    await expect(new DpdPtTracker({ fetcher, recorder, group }).fetch(own, { budgetMs: 10_000 })).resolves.toBe(ordered);
    expect(group).toHaveBeenCalledTimes(1);
    expect(group.mock.calls[0]![0]).toBe(own);
    expect(group.mock.calls[0]![1]).toMatchObject({ signal: expect.any(AbortSignal), budgetMs: expect.any(Number) });
    expect(steps).toEqual(['direct:not_found', 'group:ok']);
    // A number the group service does not hold either keeps the page's answer.
    group.mockRejectedValueOnce(new NotFoundError('DPD', 'DPD could not find the parcel'));
    await expect(new DpdPtTracker({ fetcher, group }).fetch(own)).rejects.toMatchObject({ kind: 'not_found', provider: 'DPD Portugal' });
    // A group service that cannot answer leaves the parcel unknown rather than missing.
    group.mockRejectedValueOnce(new IndeterminateError('DPD', 'DPD returned no shipment activity'));
    await expect(new DpdPtTracker({ fetcher, group }).fetch(own)).rejects.toMatchObject({ kind: 'indeterminate' });
    // Another network's number is left to the page, as is any answer but the page's not-found.
    await expect(new DpdPtTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(reply(page('not-found'))), group }).fetch(UNKNOWN))
      .rejects.toMatchObject({ kind: 'not_found' });
    await expect(new DpdPtTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(reply(history().replaceAll(DELIVERED, own))), group })
      .fetch(own)).rejects.toMatchObject({ kind: 'indeterminate', name: 'NoHistoryError' });
    expect(group).toHaveBeenCalledTimes(3);
  });

  it('reads and recognizes an order DPD’s group service holds before DPD Portugal’s page shows it', async () => {
    const own = '09700000000505';
    const order = { parcelNumber: own, status: { description: 'ORDER_CREATED', countryCode: 'PT' }, shipmentBUCode: '017',
      parcelHistory: [{ description: 'ORDER_CREATED', eventDateAndTime: '2026-03-10T19:56:00', eventDateAndTimeZoneId: '+00:00' }] };
    const notFound = reply(page('not-found').replaceAll(UNKNOWN, own));
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(notFound.clone())
      .mockResolvedValueOnce(Response.json({ fid: 'unit-test-fid', authToken: { token: 'installation-token', expiresIn: '604800s' } }))
      .mockResolvedValueOnce(Response.json({ entries: { basic_dpd_token: 'dW5pdDp0ZXN0' } }))
      .mockResolvedValueOnce(Response.json({ access_token: 'unit-test-access-token', expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json(order));
    await expect(carrier(fetcher).track({ number: own }, { budgetMs: 10_000 })).resolves.toMatchObject({ current_stage: 'registered' });
    expect(fetcher).toHaveBeenCalledTimes(5);
    // DPD's group recognition leaves an order placed in Portugal to DPD Portugal, which asks the group itself.
    const asked = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(notFound.clone())
      .mockResolvedValueOnce(Response.json({ fid: 'unit-test-fid', authToken: { token: 'installation-token', expiresIn: '604800s' } }))
      .mockResolvedValueOnce(Response.json({ entries: { basic_dpd_token: 'dW5pdDp0ZXN0' } }))
      .mockResolvedValueOnce(Response.json({ access_token: 'unit-test-access-token', expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json(order));
    await expect(carrier(asked).recognize!(own, { budgetMs: 10_000 })).resolves.toMatchObject({ known: true });
    expect(asked).toHaveBeenCalledTimes(5);
    // Another network's number the page does not know stays unknown: the group is asked only about DPD Portugal's own depots.
    const other = '01500000000000', elsewhere = vi.fn<typeof fetch>().mockResolvedValue(reply(page('not-found').replaceAll(UNKNOWN, other)));
    await expect(carrier(elsewhere).recognize!(other, { budgetMs: 10_000 })).resolves.toEqual({ known: false });
    expect(elsewhere).toHaveBeenCalledTimes(1);
  });

  it('offers another network’s depot numbers, asked with a Portuguese hint, after its own depots', () => {
    const checked = (digits: string) => `${digits}${[...'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'].find(character => dpdParcelNumber(`${digits}${character}`))!}`;
    for (const number of ['01500000000000', '28840000000000', checked('01500000000000')]) {
      const match = detectCarrierMatch(number);
      expect(match.candidates, number).toContain('dpd-pt');
      expect(match.preferred, number).not.toContain('dpd-pt');
      expect(recognitionAskedCarriers(number, { countryHint: 'PT' }).slice(0, 2), number).toContain('dpd-pt');
      expect(recognitionAskedCarriers(number, { countryHint: 'IT' }).slice(0, 2), number).not.toContain('dpd-pt');
      // Elsewhere they are other networks' parcels: DPD Portugal is asked about them only when a provider names it.
      for (const countryHint of [undefined, 'IT', 'DE', 'BR']) {
        expect(askedOnlyWhenNamed(number, 'dpd-pt', { countryHint }), `${number} ${countryHint}`).toBe(true);
      }
    }
    for (const countryHint of [undefined, 'DE', 'ES', 'FR', 'GB', 'NL']) {
      expect(recognitionAskedCarriers('01500000000000', { countryHint }), countryHint).not.toContain('dpd-pt');
    }
    expect(detectCarrierMatch('09600000000000')).toMatchObject({ preferred: ['dpd-pt'] });
    expect(recognitionAskedCarriers('09600000000000')[0]).toBe('dpd-pt');
  });

  it('routes a parcel filed under DPD Portugal to the adapter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(delivered));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED, carrier: 'dpd-pt' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'dpd-pt', source: 'dpd-pt', result: { current_stage: 'delivered' } });
    expect(fetcher.mock.calls.every(([url]) => String(url) === dpdPtLookupUrl(DELIVERED))).toBe(true);
  });
});

describe('DPD Portugal pickup points', () => {
  const point = (name: string, address: string, postalCode = '0000-001', postalCodeLocation = 'EXEMPLO') =>
    ({ number: '00001', country: 'PT', name, address, postalCode, postalCodeLocation });
  const LIST = { ProcessingMessage: 'OK', B2CPointsArr: [point('Papelaria  Exemplo', 'RUA EXEMPLO 1 '), point('LOJA EXEMPLO', 'RUA EXEMPLO 2'),
    point('INTER EXEMPLO', 'RUA EXEMPLO 3'), point('INTER EXEMPLO', 'RUA EXEMPLO 4'), point('SEM MORADA', ' ')] };
  /** The tracker's page and the list of points, which answers as `list` says each time it is asked. */
  const service = (body: string, list: () => Promise<Response>) => vi.fn<typeof fetch>().mockImplementation((input) =>
    String(input) === DPD_PT_POINTS ? list() : Promise.resolve(reply(body)));
  const asked = (fetcher: ReturnType<typeof service>) => fetcher.mock.calls.filter(([url]) => String(url) === DPD_PT_POINTS).length;
  const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });

  it('adds the address the list gives for the name on the page, for a parcel that waits there or was collected there', async () => {
    const fetcher = service(page('at-pickup-point'), async () => json(LIST));
    await expect(carrier(fetcher).track({ number: AT_POINT })).resolves
      .toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'PAPELARIA EXEMPLO\nRUA EXEMPLO 1\n0000-001 EXEMPLO' });
    // The process reads the list once, for every adapter over the same transport.
    await carrier(fetcher).track({ number: AT_POINT });
    expect(asked(fetcher)).toBe(1);
    expect(sharedDpdPtPoints({ fetcher })).toBe(sharedDpdPtPoints({ fetcher }));
    await expect(carrier(service(page('redirected'), async () => json(LIST))).track({ number: REDIRECTED })).resolves
      .toMatchObject({ current_stage: 'delivered', pickup_point: 'LOJA EXEMPLO\nRUA EXEMPLO 2\n0000-001 EXEMPLO' });
  });

  it('asks for no list for a parcel at no point, nor to recognize a number', async () => {
    const elsewhere = service(delivered, async () => json(LIST));
    await carrier(elsewhere).track({ number: DELIVERED });
    const waiting = service(page('at-pickup-point'), async () => json(LIST));
    await carrier(waiting).recognize!(AT_POINT, {});
    expect([asked(elsewhere), asked(waiting)]).toEqual([0, 0]);
  });

  it('gives no address for a name several points share, one without an address or one the list lacks', () => {
    const points = readDpdPtPoints(LIST);
    expect([...points]).toEqual([['papelaria exemplo', { address: 'RUA EXEMPLO 1\n0000-001 EXEMPLO', hours: null }], ['loja exemplo', { address: 'RUA EXEMPLO 2\n0000-001 EXEMPLO', hours: null }],
      ['inter exemplo', null], ['sem morada', null]]);
    for (const reply of [null, [], {}, { B2CPointsArr: {} }, { B2CPointsArr: [null, 'x', { name: 1 }] }]) expect(readDpdPtPoints(reply).size).toBe(0);
  });

  it("reads the point's week, for a parcel that waits there alone", async () => {
    const readAt = new Date('2026-01-05T09:00:00Z');
    const day = (key: string, ...hours: string[]) => Object.fromEntries(['morningOpen', 'morningClose', 'afterNoonOpen', 'afterNoonClose']
      .map((field, index) => [`${field}Hour${key}`, hours[index] ?? '0000']));
    const open = (...days: Record<string, unknown>[]) => Object.assign(point('PAPELARIA EXEMPLO', 'RUA EXEMPLO 1'), ...days) as Record<string, unknown>;
    const week = open(day('2', '0900', '1300', '1500', '1900'), day('3', '0800', '1200', '1200', '2100'), day('4', '0001', '2359'), day('5', '0900', '1300', '1200', '1900'),
      day('6', '0900', '9900'), day('S', '0000', '1300'), day('D'));
    const hours = (...listed: unknown[]) => readDpdPtPoints({ B2CPointsArr: listed }, readAt).get('papelaria exemplo')?.hours;
    expect(hours(week)).toEqual({ time_zone: 'Europe/Lisbon', read_at: '2026-01-05T09:00:00Z',
      week: [[['09:00', '13:00'], ['15:00', '19:00']], [['08:00', '21:00']], [['00:00', '24:00']], null, null, null, []] });
    expect(hours(open(day('2', '0000', '2359'), day('3', '0900', '0000')))?.week).toEqual([[['00:00', '24:00']], null, null, null, null, null, null]);
    expect(hours({ ...week, postalCode: '9500-001' })?.time_zone).toBe('Atlantic/Azores');
    // Listed twice at one address with other hours, without an opening, or with values of another kind.
    for (const none of [[week, open(day('2', '1000', '1200'))], [open(...['2', '3', '4', '5', '6', 'S', 'D'].map(key => day(key)))],
      [open({ morningOpenHour2: 900, morningCloseHour2: null, afterNoonOpenHour2: {}, afterNoonCloseHour2: [] })]]) expect(hours(...none)).toBeNull();
    const parcel = (name: string, number: string) => carrier(service(page(name), async () => json({ B2CPointsArr: [week, { ...week, name: 'LOJA EXEMPLO' }] }))).track({ number });
    await expect(parcel('at-pickup-point', AT_POINT)).resolves.toMatchObject({ current_stage: 'ready_for_pickup', pickup_hours: { time_zone: 'Europe/Lisbon' } });
    const collected = await parcel('redirected', REDIRECTED);
    expect(collected).toMatchObject({ current_stage: 'delivered', pickup_point: 'LOJA EXEMPLO\nRUA EXEMPLO 1\n0000-001 EXEMPLO' });
    expect(collected).not.toHaveProperty('pickup_hours');
  });

  it('keeps the name alone when the list fails, and asks it again only later', async () => {
    for (const list of [async () => new Response('', { status: 404 }), async () => json({ B2CPointsArr: [] }), async () => reply(CHECK), () => Promise.reject(new TypeError('fetch failed'))]) {
      await expect(carrier(service(page('at-pickup-point'), list)).track({ number: AT_POINT })).resolves.toMatchObject({ pickup_point: 'PAPELARIA EXEMPLO' });
    }
    let now = 0;
    const fetcher = service('', async () => (asked(fetcher) === 1 ? new Response('', { status: 404 }) : json(LIST)));
    const points = new DpdPtPoints({ fetcher, now: () => now });
    const loja = () => points.find('Loja Exemplo', { timeoutMs: 1_000 });
    await expect(loja()).resolves.toBeUndefined();
    await expect(loja()).resolves.toBeUndefined();
    expect(asked(fetcher)).toBe(1);
    now = 11 * 60_000;
    await expect(loja()).resolves.toMatchObject({ address: 'RUA EXEMPLO 2\n0000-001 EXEMPLO' });
    now += 23 * 60 * 60_000;
    await loja();
    expect(asked(fetcher)).toBe(2);
    now += 2 * 60 * 60_000;
    await loja();
    expect(asked(fetcher)).toBe(3);
  });

  it('answers without the address when the list takes too long, and has it for the next lookup', async () => {
    let give!: (response: Response) => void;
    const fetcher = service('', () => new Promise(resolve => { give = resolve; }));
    const points = new DpdPtPoints({ fetcher });
    await expect(points.find('LOJA EXEMPLO', { timeoutMs: 5 })).resolves.toBeUndefined();
    await expect(points.find('LOJA EXEMPLO', { timeoutMs: 1_000, signal: AbortSignal.abort() })).resolves.toBeUndefined();
    await expect(points.find('LOJA EXEMPLO', { timeoutMs: 0 })).resolves.toBeUndefined();
    give(json(LIST));
    await expect(points.find('LOJA EXEMPLO', { timeoutMs: 1_000 })).resolves.toMatchObject({ address: 'RUA EXEMPLO 2\n0000-001 EXEMPLO' });
    expect(asked(fetcher)).toBe(1);
  });
});

describe('DPD Portugal status vocabulary', () => {
  it('maps every code it recorded to the stage recorded for it, and leaves notices without one', () => {
    for (const entry of statuses.entries) {
      const stage = (entry as { stage?: string }).stage;
      expect(dpdPtMappedStage(entry.code), entry.code).toBe(stage);
      expect(isDpdPtNotice(entry.code), entry.code).toBe(stage === undefined);
      const answer = statusMapAnswer({ carrier: 'dpd-pt', providerCode: entry.code, description: entry.wording });
      if (stage === undefined) expect(answer, entry.code).toMatchObject({ kind: 'intentional_gap' });
      // A collection, a point's hand-over and a delivery take their stage from the scans before them, a parcel sent back from the scans after it.
      else if (['COL', '012', 'POD', '611'].includes(entry.code)) expect(answer, entry.code).toMatchObject({ kind: 'intentional_gap' });
      else expect(answer, entry.code).toEqual({ kind: 'mapped', stage });
    }
    expect(statusMap.stage(null, 'prova de entrega')).toBeUndefined();
    expect(dpdPtStage('pod', 'PROVA DE ENTREGA')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(dpdPtStage('706', 'ENTREGUE')).toBeNull();
    for (const code of ['constructor', 'toString', '']) expect(dpdPtMappedStage(code), code).toBeUndefined();
  });
});
