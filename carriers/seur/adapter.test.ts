import { describe, expect, it, vi } from 'vitest';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { withReturnStates } from '../../core/status/returnState.js';
import { SeurTracker, adapter } from './adapter.js';
import { accepted } from '../../core/adapter/index.js';
import { CARRIER_DEFINITIONS } from '../../core/catalog/definitions.js';
import { recognitionAskedCarriers, recognitionCandidates } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeSeurNumber, normalizeSeurRecognitionNumber, parseSeur } from './parser.js';
import { classifySeurStatus, seurStatusGroup } from './status.js';
import fixture from './fixtures/history.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };
import { InvalidInputError } from '../../core/errors/index.js';
import { universalCarrierHints } from '../../providers/shared/hints.js';
import { viewerText } from '../../testing/viewerText.js';

const NUMBER = '9900002';
const copy = () => structuredClone(fixture);
const response = (body: unknown = fixture) => Response.json(body);
const environment = (fetcher: typeof fetch) => ({ fetcher, env: {}, trawl: null, browserExecutablePath: null, recorder: { step() {}, lookup() {} } });
const noHistory = { codigo_error: 'ERR_CNSPLI_002', identificador_busqueda: null, clave_envio: null, situaciones: null };

describe('SEUR simplified anonymous tracking', () => {
  it('projects observed scan semantics, Spanish wall clocks and explicitly labelled kilogram weight', () => {
    const result = normalizeCarrierResult(parseSeur(fixture, NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'EL ENVÍO HA SIDO ENTREGADO A UN VECINO. (JOHN EXAMPLE, 2B)',
      last_update: null, last_update_local: '2026-01-23T13:13:05', weight_kg: 1.2 });
    expect(result.delivered_at).toBeUndefined();
    expect(result.events).toHaveLength(6);
    expect(result.events?.map(e => e.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'in_transit', 'accepted', 'registered']);
    expect(result.events?.[0]).toMatchObject({ provider_code: 'LL020', provider_status: 'EL ENVÍO HA SIDO ENTREGADO A UN VECINO.', local_time: '2026-01-23T13:13:05' });
    expect(result.events?.every(e => e.time === undefined)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('PRIVATE_SYNTHETIC');
    expect(result.events?.every(e => !e.location)).toBe(true);
    for (const entry of statuses.entries) {
      // A scan's comment follows its label in brackets.
      expect(classifySeurStatus(entry.code, seurStatusGroup(entry.code)!, entry.wording.replace(/ \(.*\)$/, ''))?.stage).toBe(entry.stage);
    }
  });

  it("names the recipient and who took the parcel, and adds a scan's comment to its label", () => {
    expect(parseSeur(fixture, NUMBER)).toMatchObject({ receiver_name: 'JANE EXAMPLE', signed_by: 'JOHN EXAMPLE', delivery_note: 'JOHN EXAMPLE, 2B' });
    const shop = parseSeur({ ...fixture, remitente: { nombre_contacto: 'EXAMPLE SHOP S.L.', direccion: 'PRIVATE_SYNTHETIC_ADDRESS' } }, NUMBER);
    expect(shop.sender_name).toBe('EXAMPLE SHOP S.L.');
    // Whom it was left with is for the parcel's owner alone.
    expect(viewerText(shop)).not.toMatch(/JOHN|JANE|2B/);
    expect(statusMapAnswer({ carrier: 'seur', providerCode: 'LL020', description: 'EL ENVÍO HA SIDO ENTREGADO A UN VECINO. (JOHN EXAMPLE, 2B)' }))
      .toEqual({ kind: 'mapped', stage: 'delivered' });
    // Without a name, the label says who took it; a dash or a link names nobody.
    for (const value of [null, '', '-', 'https://example.invalid/firma.png']) {
      const [delivery, ...before] = copy().situaciones;
      const result = parseSeur({ ...copy(), receptor: value, destinatario: { nombre: value }, situaciones: [{ ...delivery, comentario: value }, ...before] }, NUMBER);
      expect(result).toMatchObject({ signed_by: 'UN VECINO', last_status_text: 'EL ENVÍO HA SIDO ENTREGADO A UN VECINO.' });
      expect(result).not.toHaveProperty('receiver_name');
    }
    const attempt = { fecha: '2026-01-23T13:13:05Z', cod_situacion: 'LI523', grupo_situacion: 'EN INCIDENCIA',
      descripcion_situacion: statuses.entries.find(entry => entry.code === 'LI523')!.wording, comentario: 'PORTAL CERRADO' };
    const missed = parseSeur({ ...copy(), situaciones: [attempt, ...copy().situaciones.slice(1)] }, NUMBER);
    expect(missed).toMatchObject({ current_stage: 'failed_attempt',
      last_status_text: 'EL ENVÍO NO SE HA ENTREGADO POR AUSENCIA O CIERRE. SE PUEDE REPROGRAMAR UNA NUEVA ENTREGA. (PORTAL CERRADO)' });
    expect(missed).not.toHaveProperty('signed_by');
  });

  it('keeps the stage a parcel had through each delay notice', () => {
    // LI533 and LI599 stand for a code SEUR files the notice under that the map does not list.
    for (const code of ['LI300', 'LI582', 'LI557', 'LI587', 'LI533', 'LI599']) {
      const body = copy();
      const delay = { fecha: '2026-01-24T10:00:00Z', cod_situacion: code, grupo_situacion: 'EN DEMORA',
        descripcion_situacion: statuses.entries.find(entry => entry.code === code)?.wording ?? statuses.entries.find(entry => entry.code === 'LI300')!.wording };
      body.situaciones = [delay, ...body.situaciones.slice(3)] as typeof body.situaciones;
      const result = parseSeur(body, NUMBER);
      expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update_local: '2026-01-24T10:00:00' });
      expect(result.events?.[0]).toMatchObject({ provider_code: code, stage: 'in_transit', stage_source: 'none' });
      // A delay that is all SEUR lists is a shipment on its way.
      body.situaciones = [delay] as typeof body.situaciones;
      expect(parseSeur(body, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
      expect(parseSeur(body, NUMBER).events?.[0]).toMatchObject({ stage: 'in_transit', stage_source: 'none' });
    }
  });

  it('ends a round with the delay notice SEUR files after it', () => {
    const row = (code: string, grupo: string, texto: string, fecha: string) => ({ fecha, cod_situacion: code, grupo_situacion: grupo, descripcion_situacion: texto });
    const round = row('LC006', 'EN REPARTO', 'EL ENVÍO ESTÁ EN REPARTO.', '2030-01-24T08:00:00Z');
    const delay = (fecha: string) => row('LI533', 'EN DEMORA', 'EL ENVÍO HA SUFRIDO UN RETRASO PROVOCANDO UNA POSIBLE DEMORA EN LA ENTREGA. DISCULPA LAS MOLESTIAS.', fecha);
    const read = (...situaciones: Array<ReturnType<typeof row>>) => parseSeur({ ...copy(), situaciones }, NUMBER);
    const late = read(delay('2030-01-24T17:00:00Z'), round);
    expect(late).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(late.events?.map(({ stage, stage_source }) => [stage, stage_source])).toEqual([['in_transit', 'carrier_map'], ['out_for_delivery', undefined]]);
    // A second notice keeps that, and the next round starts again.
    const again = read({ ...round, fecha: '2030-01-26T08:00:00Z' }, delay('2030-01-25T17:00:00Z'), delay('2030-01-24T17:00:00Z'), round);
    expect(again).toMatchObject({ current_stage: 'out_for_delivery' });
    expect(again.events?.map(({ stage, stage_source }) => [stage, stage_source])).toEqual([['out_for_delivery', undefined], ['in_transit', 'none'],
      ['in_transit', 'carrier_map'], ['out_for_delivery', undefined]]);
  });

  it('reads a parcel pending arrival at its destination as in transit', () => {
    const body = copy();
    body.situaciones = [{ fecha: '2026-01-24T10:00:00Z', cod_situacion: 'LI511', grupo_situacion: 'EN DEMORA',
      descripcion_situacion: statuses.entries.find(entry => entry.code === 'LI511')!.wording }, ...body.situaciones.slice(4)] as typeof body.situaciones;
    expect(parseSeur(body, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
  });

  it('stages pickup points, failed attempts, agreed days and customs', () => {
    const scan = (code: string, fecha: string) => ({ fecha, cod_situacion: code, grupo_situacion: seurStatusGroup(code)!,
      descripcion_situacion: statuses.entries.find(entry => entry.code === code)!.wording });
    const body = copy();
    body.situaciones = [scan('LI530', '2026-01-24T10:00:00Z'), scan('LJ105', '2026-01-23T18:00:00Z'), scan('LI523', '2026-01-23T12:00:00Z'),
      scan('LJ100', '2026-01-22T18:00:00Z'), scan('LD223', '2026-01-22T09:00:00Z'), scan('LD221', '2026-01-21T09:00:00Z')] as typeof body.situaciones;
    const result = parseSeur(body, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup', last_update_local: '2026-01-24T10:00:00' });
    expect(result.events?.map(e => e.stage)).toEqual(['ready_for_pickup', 'in_transit', 'failed_attempt', 'in_transit', 'in_transit', 'customs']);
    body.situaciones.unshift(scan('LL010', '2026-01-25T11:00:00Z') as never);
    expect(parseSeur(body, NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered',
      last_status_text: 'EL DESTINATARIO HA RETIRADO EL ENVÍO DE LA TIENDA SEUR PICKUP SELECCIONADA.' });
  });

  it('keeps a parcel ready for pickup through a notice of its coming arrival filed after the arrival', () => {
    const scan = (code: string, fecha: string) => ({ fecha, cod_situacion: code, grupo_situacion: seurStatusGroup(code)!,
      descripcion_situacion: statuses.entries.find(entry => entry.code === code)!.wording });
    const read = (...rows: ReturnType<typeof scan>[]) => parseSeur({ ...copy(), situaciones: rows }, NUMBER);
    for (const [notice, arrival] of [['LI569', 'LI574'], ['LI577', 'LI574'], ['LI589', 'LI590']] as const) {
      const late = read(scan(notice, '2026-01-24T10:04:00Z'), scan(arrival, '2026-01-24T10:00:00Z'), scan('LC009', '2026-01-24T08:00:00Z'));
      expect(late, notice).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup' });
      expect(late.events?.[0], notice).toMatchObject({ provider_code: notice, stage: 'ready_for_pickup', stage_source: 'none' });
      // In the usual order, and before a second arrival after a new round, it is on its way.
      expect(read(scan(notice, '2026-01-24T10:00:00Z'), scan('LC009', '2026-01-24T08:00:00Z')), notice).toMatchObject({ current_stage: 'in_transit' });
      expect(read(scan(notice, '2026-01-25T10:00:00Z'), scan('LC009', '2026-01-25T08:00:00Z'), scan(arrival, '2026-01-24T10:00:00Z')), notice)
        .toMatchObject({ current_stage: 'in_transit' });
    }
  });

  it('reads the return scheduled as under way and then made as returned, and a collection the recipient still makes at the shop as delivered', () => {
    const scan = (code: string, fecha: string) => ({ fecha, cod_situacion: code, grupo_situacion: seurStatusGroup(code)!,
      descripcion_situacion: statuses.entries.find(entry => entry.code === code)!.wording });
    const body = copy();
    body.situaciones = [scan('LL300', '2026-01-26T09:54:00Z'), scan('LJ300', '2026-01-26T06:07:00Z'),
      scan('LI507', '2026-01-24T15:24:00Z'), scan('LC003', '2026-01-24T10:04:00Z')] as typeof body.situaciones;
    expect(parseSeur(body, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'ENVÍO DEVUELTO' });
    expect(parseSeur(body, NUMBER).events?.map(e => e.stage)).toEqual(['returned', 'exception', 'failed_attempt', 'out_for_delivery']);
    body.situaciones.shift();
    expect(parseSeur(body, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception' });
    body.situaciones.unshift(scan('LL010', '2026-01-26T10:30:00Z') as never);
    body.situaciones.splice(1, 0, scan('LJ100', '2026-01-26T10:29:00Z') as never);
    expect(parseSeur(body, NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
  });

  it('reads the trip after a return is scheduled as the way back, until a day agreed again ends the return', () => {
    const scan = (code: string, fecha: string) => ({ fecha, cod_situacion: code, grupo_situacion: seurStatusGroup(code)!,
      descripcion_situacion: statuses.entries.find(entry => entry.code === code)?.wording
        ?? 'EL ENVÍO HA SUFRIDO UN RETRASO PROVOCANDO UNA POSIBLE DEMORA EN LA ENTREGA. DISCULPA LAS MOLESTIAS.' });
    const read = (...situaciones: ReturnType<typeof scan>[]) => withReturnStates(normalizeCarrierResult(parseSeur({ ...copy(), situaciones }, NUMBER)));
    const scheduled = [scan('LJ300', '2026-02-10T06:00:35Z'), scan('LI524', '2026-02-04T14:03:00Z'), scan('SW189', '2026-02-02T19:16:31Z')];
    const trip = [scan('LI582', '2026-02-14T07:18:45Z'), scan('LO001', '2026-02-11T06:21:13Z'), scan('SX001', '2026-02-11T06:06:55Z')];
    const back = read(...trip, ...scheduled);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(back.events?.map(({ stage, return_state }) => [stage, return_state])).toEqual([['exception', 'under_way'], ['exception', 'under_way'],
      ['exception', 'under_way'], ['exception', 'under_way'], ['exception', undefined], ['in_transit', undefined]]);
    const handed = read(scan('LL001', '2026-02-16T10:00:00Z'), ...trip, ...scheduled);
    expect(handed).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(handed).not.toHaveProperty('signed_by');
    // A day agreed again before the parcel leaves: it still goes to its recipient.
    expect(read(...trip.slice(1), scan('LJ100', '2026-02-10T09:00:00Z'), ...scheduled)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    // The same trip without a return is the way to the recipient.
    expect(read(...trip.slice(1))).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
  });

  it('reads a parcel nobody collected at the shop in time as a problem, its return to come', () => {
    const scan = (code: string, fecha: string) => ({ fecha, cod_situacion: code, grupo_situacion: seurStatusGroup(code)!,
      descripcion_situacion: statuses.entries.find(entry => entry.code === code)!.wording });
    const body = copy();
    body.situaciones = [scan('LI572', '2026-01-31T00:05:09Z'), scan('LI530', '2026-01-24T08:00:16Z')] as typeof body.situaciones;
    expect(parseSeur(body, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception' });
  });

  it("reads the shop's notice that the parcel can soon be collected as transit, and its release as ready for pickup", () => {
    const scan = (code: string, fecha: string) => ({ fecha, cod_situacion: code, grupo_situacion: seurStatusGroup(code)!,
      descripcion_situacion: statuses.entries.find(entry => entry.code === code)!.wording });
    const body = copy();
    body.situaciones = [scan('LI569', '2026-01-24T10:00:00Z'), scan('LJ105', '2026-01-23T18:00:00Z')] as typeof body.situaciones;
    expect(parseSeur(body, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    body.situaciones.unshift(scan('LI574', '2026-01-24T10:00:30Z') as never);
    const result = parseSeur(body, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup' });
    expect(result.events?.map(e => e.stage)).toEqual(['ready_for_pickup', 'in_transit', 'in_transit']);
  });

  it('reads a delivery the shop\'s wait follows as the hand-over to the shop, and the collection after it as the delivery', () => {
    const scan = (code: string, fecha: string) => ({ fecha, cod_situacion: code, grupo_situacion: seurStatusGroup(code)!,
      descripcion_situacion: statuses.entries.find(entry => entry.code === code)!.wording });
    const read = (...rows: ReturnType<typeof scan>[]) => parseSeur({ ...copy(), situaciones: rows }, NUMBER);
    const rows = [scan('LL003', '2026-01-24T12:00:00Z'), scan('LI523', '2026-01-24T11:55:00Z'), scan('LC003', '2026-01-24T08:00:00Z')];
    expect(read(...rows)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    const waiting = read(scan('LI574', '2026-01-24T15:00:00Z'), ...rows);
    expect(waiting).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup' });
    expect(waiting.events?.map(e => e.stage)).toEqual(['ready_for_pickup', 'in_transit', 'failed_attempt', 'out_for_delivery']);
    const collected = read(scan('LL010', '2026-01-25T10:00:00Z'), scan('LI574', '2026-01-24T15:00:00Z'), ...rows);
    expect(collected).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(collected.events?.map(e => e.stage)).toEqual(['delivered', 'ready_for_pickup', 'in_transit', 'failed_attempt', 'out_for_delivery']);
  });

  it('reads a parcel left in a Citibox locker as ready for pickup, and its recipient collecting it as the delivery', () => {
    const scan = (code: string, fecha: string) => ({ fecha, cod_situacion: code, grupo_situacion: seurStatusGroup(code)!,
      descripcion_situacion: statuses.entries.find(entry => entry.code === code)!.wording });
    const body = copy();
    body.situaciones = [scan('LI590', '2026-01-24T14:03:00Z'), scan('LI589', '2026-01-24T13:59:00Z'),
      scan('LC003', '2026-01-24T11:05:00Z')] as typeof body.situaciones;
    expect(parseSeur(body, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup' });
    body.situaciones.unshift(scan('LL040', '2026-01-24T19:25:00Z') as never);
    const result = normalizeCarrierResult(parseSeur(body, NUMBER));
    // The top-level status follows the collection, not the round before the locker (#25).
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update_local: '2026-01-24T19:25:00' });
    expect(result.events?.map(e => e.stage)).toEqual(['delivered', 'ready_for_pickup', 'in_transit', 'out_for_delivery']);
  });

  it('reads the pickup SEUR makes on a pickup reference as the parcel accepted', () => {
    const scan = (code: string, fecha: string) => ({ fecha, cod_situacion: code, grupo_situacion: seurStatusGroup(code)!,
      descripcion_situacion: statuses.entries.find(entry => entry.code === code)!.wording });
    const body = copy();
    body.situaciones = [scan('SX001', '2026-01-21T21:46:02Z'), scan('SX605', '2026-01-21T12:47:02Z')] as typeof body.situaciones;
    const result = parseSeur(body, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
    expect(result.events?.map(e => e.stage)).toEqual(['accepted', 'accepted']);
  });

  it("reads a collection from the sender as registered until it is made or dropped at a SEUR Pickup point, a failed one included, and a collection from the point as no step back", () => {
    const scan = (code: string, fecha: string) => ({ fecha, cod_situacion: code, grupo_situacion: seurStatusGroup(code)!,
      descripcion_situacion: statuses.entries.find(entry => entry.code === code)!.wording });
    const body = copy();
    body.situaciones = [scan('GI650', '2026-01-22T15:37:00Z'), scan('GC002', '2026-01-22T07:46:00Z'), scan('GO003', '2026-01-21T12:12:00Z')] as typeof body.situaciones;
    expect(parseSeur(body, NUMBER)).toMatchObject({ status: 'pending', current_stage: 'registered' });
    expect(parseSeur(body, NUMBER).events?.map(e => e.stage)).toEqual(['registered', 'registered', 'registered']);
    body.situaciones = [scan('GL001', '2026-01-23T11:46:00Z'), scan('GC002', '2026-01-23T04:18:00Z'), scan('GO001', '2026-01-22T23:44:00Z'),
      scan('GO002', '2026-01-21T16:25:00Z'), scan('GO008', '2026-01-21T16:24:00Z')] as typeof body.situaciones;
    const collected = parseSeur(body, NUMBER);
    expect(collected).toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
    // The drop at the point hands the parcel over; the collection booked from the point moves nothing.
    expect(collected.events?.map(e => [e.provider_code, e.stage, e.stage_source ?? null])).toEqual([
      ['GL001', 'accepted', null], ['GC002', 'accepted', 'none'], ['GO001', 'accepted', 'none'],
      ['GO002', 'accepted', 'none'], ['GO008', 'accepted', null]]);
    // Before the courier collects it from the point, the parcel stays accepted, not registered again.
    body.situaciones = body.situaciones.slice(1);
    const waiting = parseSeur(body, NUMBER);
    expect(waiting).toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_status_text: 'LA RECOGIDA HA SIDO CONFIRMADA POR EL REPATIDOR.' });
    expect(waiting.events?.map(e => e.stage)).toEqual(['accepted', 'accepted', 'accepted', 'accepted']);
    // A booking before the drop is still the sender's: registered.
    body.situaciones = [...body.situaciones, scan('GO003', '2026-01-21T10:35:00Z')] as typeof body.situaciones;
    expect(parseSeur(body, NUMBER).events?.at(-1)).toMatchObject({ provider_code: 'GO003', stage: 'registered' });
    for (const [code, stage] of [['GO003', 'registered'], ['GO002', 'registered'], ['GO001', 'registered'], ['GC002', 'registered'],
      ['GI650', 'registered'], ['GI642', 'registered'], ['GL001', 'accepted'], ['GO008', 'accepted']] as const) {
      const description = statuses.entries.find(entry => entry.code === code)!.wording.toLowerCase();
      expect(statusMapAnswer({ carrier: 'seur', providerCode: code, description }), code).toEqual({ kind: 'mapped', stage });
    }
  });

  it('reads a delivery held by customs for its invoice through the codes SEUR scans it with', () => {
    const scan = (code: string, fecha: string) => ({ fecha, cod_situacion: code, grupo_situacion: seurStatusGroup(code)!,
      descripcion_situacion: statuses.entries.find(entry => entry.code === code)!.wording });
    const body = copy();
    body.situaciones = [scan('LL001', '2026-01-24T18:15:00Z'), scan('LC001', '2026-01-24T15:54:00Z'), scan('LI580', '2026-01-24T12:54:08Z'),
      scan('LI717', '2026-01-24T10:42:56Z'), scan('LT859', '2026-01-22T23:08:15Z'), scan('SC999', '2026-01-22T23:05:10Z')] as typeof body.situaciones;
    const result = parseSeur(body, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered' });
    expect(result.events?.map(e => e.stage)).toEqual(['delivered', 'out_for_delivery', 'customs', 'exception', 'in_transit', 'registered']);
    body.situaciones = body.situaciones.slice(3);
    expect(parseSeur(body, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception' });
  });

  it('reads an incomplete or wrong address after the delivery round as a failed attempt', () => {
    const scan = (code: string, fecha: string) => ({ fecha, cod_situacion: code, grupo_situacion: seurStatusGroup(code)!,
      descripcion_situacion: statuses.entries.find(entry => entry.code === code)!.wording });
    const body = copy();
    body.situaciones = [scan('LI521', '2026-01-23T15:00:00Z'), scan('LC003', '2026-01-23T08:00:00Z')] as typeof body.situaciones;
    expect(parseSeur(body, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
    expect(parseSeur(body, NUMBER).events?.map(e => e.stage)).toEqual(['failed_attempt', 'out_for_delivery']);
    body.situaciones = [scan('LC006', '2026-01-24T08:00:00Z'), ...body.situaciones] as typeof body.situaciones;
    expect(parseSeur(body, NUMBER)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    // The round to a SEUR Pickup point, in SEUR's "EN ENVÍO" wording.
    body.situaciones = [scan('LC009', '2026-01-25T08:00:00Z'), ...body.situaciones] as typeof body.situaciones;
    expect(parseSeur(body, NUMBER).events?.[0]).toMatchObject({ provider_code: 'LC009', stage: 'out_for_delivery' });
    // The adapter shows the plain delivery label as "Delivered", which no other code means.
    for (const description of ['Delivered', 'Delivered (JOHN EXAMPLE, 2B)']) {
      expect(statusMapAnswer({ carrier: 'seur', providerCode: 'LL003', description }), description).toEqual({ kind: 'mapped', stage: 'delivered' });
    }
    expect(statusMapAnswer({ carrier: 'seur', providerCode: 'LC003', description: 'Delivered' })).toEqual({ kind: 'unknown' });
    expect(statusMapAnswer({ carrier: 'seur', providerCode: 'LC009', description: 'en envío está en reparto.' })).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
  });

  it('reads a SEUR Pickup point that could not take the parcel on the round as a failed attempt, and the new point after it as transit', () => {
    const scan = (code: string, fecha: string) => ({ fecha, cod_situacion: code, grupo_situacion: seurStatusGroup(code)!,
      descripcion_situacion: statuses.entries.find(entry => entry.code === code)!.wording });
    const body = copy();
    body.situaciones = [scan('LI503', '2026-01-23T09:57:00Z'), scan('LC003', '2026-01-23T08:52:00Z')] as typeof body.situaciones;
    expect(parseSeur(body, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
    body.situaciones.unshift(scan('LJ105', '2026-01-23T09:58:00Z') as never);
    expect(parseSeur(body, NUMBER).events?.map(e => e.stage)).toEqual(['in_transit', 'failed_attempt', 'out_for_delivery']);
    // The same notice on a parcel from abroad, after its international round.
    body.situaciones = [scan('LI570', '2026-01-23T10:38:00Z'), scan('LC860', '2026-01-23T03:08:00Z')] as typeof body.situaciones;
    expect(parseSeur(body, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
  });

  it('requires exact identity, nonempty history and the supported numeric shapes', () => {
    for (const n of ['9900002', '990000000002', '99000000000002', '990000000000000000002', '9900000000000000000002']) expect(normalizeSeurNumber(n)).toBe(n);
    expect(normalizeSeurNumber('990 0002')).toBe(NUMBER);
    // A pickup's reference, which a provider can name SEUR for.
    expect(normalizeSeurNumber('rec990000000001')).toBe('REC990000000001');
    for (const n of ['', '123', '99000002', 'AA9900002', 'REC99000000001', 'RE990000000001', NUMBER + '?', NUMBER + '/']) expect(() => normalizeSeurNumber(n)).toThrow(InvalidInputError);
    for (const bad of [{ ...fixture, identificador_busqueda: '9900003' }, { ...fixture, identificador_busqueda: fixture.clave_envio },
      { ...fixture, clave_envio: '' }, { ...fixture, clave_envio: null }, { ...fixture, situaciones: {} }, {}, null, [fixture]]) {
      expect(() => parseSeur(bad, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    for (const pieces of [undefined, null, 0, 1.5, '1', '2']) {
      expect(() => parseSeur({ ...fixture, num_bultos: pieces }, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate', reason: undefined }));
    }
    // Several pieces have one history, the shipment's; the weight may be one piece's.
    for (const pieces of [2, 5]) {
      const { weight_kg, ...single } = parseSeur(fixture, NUMBER);
      expect(weight_kg).toBeGreaterThan(0);
      expect(parseSeur({ ...fixture, num_bultos: pieces }, NUMBER)).toEqual(single);
      expect(parseSeur({ ...fixture, num_bultos: pieces, bultos: [{ peso: 1 }, { peso: 2 }] }, NUMBER)).toEqual(single);
    }
    // Some of the pieces delivered is no delivery. Synthetic: SEUR's code and sentence for it are not seen yet.
    const partial = { ...fixture.situaciones[0], cod_situacion: 'LL099', grupo_situacion: 'ENTREGADO', descripcion_situacion: 'EL ENVÍO HA SIDO ENTREGADO PARCIALMENTE.' };
    expect(parseSeur({ ...fixture, num_bultos: 2, situaciones: [partial, ...fixture.situaciones] }, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    for (const pieces of [{}, [null], [{ peso: 1 }, { peso: 2 }]]) expect(() => parseSeur({ ...fixture, bultos: pieces }, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    for (const pieces of [null, [], [{ peso: 1.2 }]]) expect(parseSeur({ ...fixture, bultos: pieces }, NUMBER).status).toBe('delivered');
    expect(() => parseSeur({ ...fixture, situaciones: [] }, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it("finds a shipment by its sender's twenty-two-digit reference, which the lookup names as searched", async () => {
    // Synthetic: a sender's reference dated 15 October 2026, day before month, and SEUR's own number.
    const reference = '2026151099999999999980';
    const body = { ...copy(), identificador_busqueda: reference, clave_envio: '990000000000000000002' };
    expect(parseSeur(body, reference).status).toBe('delivered');
    expect(await adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(response(body)))).recognize!(reference))
      .toEqual({ known: true, lastActivityAt: null, lastActivityLocal: '2026-01-23T13:13:05', finished: true });
    expect(() => parseSeur({ ...body, identificador_busqueda: body.clave_envio }, reference)).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });

  it('finds an El Corte Inglés order SEUR delivers by its dated twenty-nine-digit number, and asks recognition about it', async () => {
    // Synthetic: El Corte Inglés's prefix, eleven digits and an order time, and SEUR's own number.
    const order = '00100909000000120261120101010';
    expect(normalizeSeurNumber(order)).toBe(order);
    expect(normalizeSeurRecognitionNumber(order)).toBe(order);
    for (const other of ['00100909000000120261320101010', '00110909000000120261120101010', '0010090900000012026112010101']) {
      expect(() => normalizeSeurNumber(other), other).toThrow(InvalidInputError);
    }
    const body = { ...copy(), identificador_busqueda: order, clave_envio: '990000000000000000002' };
    expect(parseSeur(body, order).status).toBe('delivered');
    expect(await adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(response(body)))).recognize!(order)).toMatchObject({ known: true });
    expect(recognitionCandidates(order, { countryHint: 'ES' }).map(({ carrier }) => carrier)).toContain('seur');
  });

  it('reads a pickup reference whose collection is booked for several pieces', async () => {
    // Synthetic: a pickup booked for two pieces that the sender did not have ready.
    const number = 'REC990000000001';
    const body = { ...copy(), identificador_busqueda: number, clave_envio: '99000000000002', num_bultos: 2, bultos: null,
      situaciones: [
        { fecha: '2026-11-30T12:58:44Z', cod_situacion: 'GI642', grupo_situacion: 'EN INCIDENCIA', descripcion_situacion: 'NO TIENEN MERCANCÍA.' },
        { fecha: '2026-11-27T14:19:33Z', cod_situacion: 'GO003', grupo_situacion: 'SOLICITUD REGISTRADA', descripcion_situacion: 'LA RECOGIDA HA SIDO REGISTRADA.' },
      ] };
    expect(await adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(response(body)))).recognize!(number)).toMatchObject({ known: true });
    const result = await adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(response(body)))).track({ number });
    expect(result).toMatchObject({ current_stage: 'registered' });
    expect(result.events?.map(event => event.stage)).toEqual(['registered', 'registered']);
  });

  it('is asked about fourteen digits from Spain and Portugal beside the others, and from elsewhere once they miss them', () => {
    // Synthetic: fourteen digits are the DPD network's parcel numbers too.
    const seur = (number: string, countryHint: string | null) =>
      recognitionCandidates(number, { countryHint }).find(({ carrier }) => carrier === 'seur');
    for (const countryHint of ['ES', 'PT']) expect(seur('07999999999999', countryHint), countryHint).not.toHaveProperty('lastResort');
    expect(seur('07999999999999', 'FR')).toMatchObject({ outsideCountry: true, lastResort: true });
    expect(seur('REC999999999999', 'FR')).not.toHaveProperty('lastResort');
  });

  it('confirms twelve digits a provider names SEUR for, which recognition never asks it about', async () => {
    // Synthetic: twelve digits fit many carriers' rules, none of them SEUR's.
    const number = '990000000002';
    expect(universalCarrierHints(['Seur'], number).discovered_carrier).toBe('seur');
    expect(detectCarrierMatch(number).candidates).not.toContain('seur');
    expect(recognitionCandidates(number, { countryHint: 'ES' }).map(({ carrier }) => carrier)).not.toContain('seur');
    const body = { ...copy(), identificador_busqueda: number };
    const result = await adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(response(body)))).track({ number });
    expect(result.status).toBe('delivered');
  });

  it('keeps absent, recent and out-of-range lookup errors inconclusive', () => {
    for (const body of [noHistory, { ...noHistory, codigo_error: 'NEW_ERROR' }, { ...fixture, codigo_error: 'ERR_CNSPLI_002' }, { ...noHistory, codigo_error: '' }]) {
      expect(() => parseSeur(body, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
      expect(() => parseSeur(body, NUMBER)).not.toThrowError(expect.objectContaining({ kind: 'not_found' }));
    }
  });

  it('names only the lookup errors the page words as no shipment located as a number the portal does not know', () => {
    for (const code of ['ERR_CNSPLI_000', 'ERR_CNSPLI_002', 'ERR_CNSPLI_003', 'ERR_CNSPLI_004']) {
      expect(() => parseSeur({ ...noHistory, codigo_error: code }, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found',
        message: `SEUR did not locate usable shipment history (${code})` }));
    }
    // Only a code of SEUR's own form is repeated.
    expect(() => parseSeur({ ...noHistory, codigo_error: 'No shipment 01234' }, NUMBER)).toThrowError(/usable shipment history$/);
    for (const body of [{ ...noHistory, codigo_error: 'NEW_ERROR' }, { ...noHistory, codigo_error: 'ERR_CNSPLI_005' }, { ...fixture, codigo_error: 'ERR_CNSPLI_002' }, { ...noHistory, codigo_error: '' }]) {
      expect(() => parseSeur(body, NUMBER)).not.toThrowError(expect.objectContaining({ reason: 'portal_not_found' }));
    }
  });

  it('does not infer completed delivery from planned wording, changed groups or arbitrary codes', () => {
    for (const change of [{ cod_situacion: 'ZZ999' }, { descripcion_situacion: 'EL ENVÍO SERÁ ENTREGADO MAÑANA.' },
      { grupo_situacion: 'ENTREGA PREVISTA' }, { descripcion_situacion: 'EL ENVÍO NO HA SIDO ENTREGADO.' }]) {
      const body = copy(); Object.assign(body.situaciones[0]!, change);
      expect(parseSeur(body, NUMBER)).toMatchObject({ status: 'unknown' });
      expect(parseSeur(body, NUMBER).current_stage).toBeUndefined();
      expect(parseSeur(body, NUMBER).delivered_at).toBeUndefined();
    }
    for (const code of ['constructor', 'toString', 'ZZ999']) expect(classifySeurStatus(code, 'ENTREGADO', fixture.situaciones[0]!.descripcion_situacion)).toBeUndefined();
  });

  it('retains the newest unresolved clock and never borrows older delivery or freshness', () => {
    for (const date of ['', '2026-01-23', '2026-02-30T13:00:00Z', '2026-01-23T25:00:00Z', '2026-01-23T13:00:00+24:00', '2026-01-23T13:00:00+01:60', 'future morning']) {
      const body = copy(); body.situaciones[0]!.fecha = date; body.situaciones[1] = { ...body.situaciones[0]!, fecha: '2026-01-22T13:00:00+01:00' };
      const result = parseSeur(body, NUMBER);
      expect(result.status).toBe('delivered'); expect(result.last_update).toBeNull(); expect(result.delivered_at).toBeUndefined();
      expect(result.events?.[0]!.time).toBeUndefined(); expect(result.events?.[0]!.provider_time_text).toBe(date || undefined);
      expect(result.events?.[1]!.time).toBe('2026-01-22T13:00:00+01:00');
    }
    const marked = copy(); marked.situaciones[0]!.fecha = '2026-07-23T13:13:05.120Z';
    expect(parseSeur(marked, NUMBER)).toMatchObject({ last_update: null, last_update_local: '2026-07-23T13:13:05.120' });
    const naive = copy(); naive.situaciones[0]!.fecha = '2026-01-23T13:13:05';
    expect(parseSeur(naive, NUMBER)).toMatchObject({ last_update: null, last_update_local: '2026-01-23T13:13:05' });
    expect(parseSeur(naive, NUMBER).delivered_at).toBeUndefined();
    const offset = copy(); offset.situaciones[0]!.fecha = '2026-01-23T13:13:05+01:00';
    expect(parseSeur(offset, NUMBER)).toMatchObject({ last_update: '2026-01-23T13:13:05+01:00', delivered_at: '2026-01-23T13:13:05+01:00' });
  });

  it('preserves source position for repeated scans and validates the whole bounded feed', () => {
    const body = copy(); body.situaciones.splice(1, 0, { ...body.situaciones[1]!, fecha: body.situaciones[0]!.fecha }, { ...body.situaciones[0]! });
    expect(parseSeur(body, NUMBER).events?.slice(0, 3).map(e => e.stage)).toEqual(['delivered', 'out_for_delivery', 'delivered']);
    for (const change of [{ cod_situacion: '' }, { grupo_situacion: '' }, { descripcion_situacion: '' }, { descripcion_situacion: 'X'.repeat(501) }, { fecha: 'X'.repeat(65) }]) {
      const bad = copy(); Object.assign(bad.situaciones[0]!, change);
      expect(() => parseSeur(bad, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseSeur({ ...fixture, situaciones: [...fixture.situaciones, null] }, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseSeur({ ...fixture, situaciones: Array(501).fill(fixture.situaciones[0]) }, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(parseSeur({ ...fixture, situaciones: Array(110).fill(fixture.situaciones[0]) }, NUMBER).events).toHaveLength(100);
  });

  it('omits unsupported, zero or invalid weights without losing tracking', () => {
    for (const weight of [undefined, null, -1, 0, NaN, Infinity, 100001, '1.2', '1 lb']) expect(parseSeur({ ...fixture, peso: weight }, NUMBER).weight_kg).toBeUndefined();
  });

  it('uses the exact official simplified POST through the full factory without recipient credentials', async () => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe('https://www.seur.com/miseur/backend/consultarEnvioLTSimple');
      expect(init).toMatchObject({ method: 'POST', cache: 'no-store', redirect: 'manual' });
      expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
      expect(new Headers(init?.headers).has('authorization')).toBe(false); expect(new Headers(init?.headers).has('cookie')).toBe(false);
      expect(JSON.parse(String(init?.body))).toEqual({ telefono: null, email: null, identificador_busqueda: NUMBER,
        idioma: 'es', cod_postal: '', tipo_actor: 'DST', cipher: false, origen_mkt: false });
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return response();
    });
    expect(await adapter(environment(fetcher)).track({ number: NUMBER, postcode: 'PRIVATE_SYNTHETIC' })).toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('recognizes matching activity, skips unsupported formats and reads SEUR\'s no-history answer as unknown', async () => {
    // Recognition asks about SEUR's longer numbers only.
    const long = '99000000000002'; const asked = (body = copy()) => ({ ...body, identificador_busqueda: long });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(asked())); const instance = adapter(environment(fetcher));
    expect(await instance.recognize!('unsupported')).toEqual({ known: false }); expect(fetcher).not.toHaveBeenCalled();
    expect(await instance.recognize!(long)).toEqual({ known: true, lastActivityAt: null, lastActivityLocal: '2026-01-23T13:13:05', finished: true });
    const body0 = copy(); body0.situaciones[0]!.fecha = '2026-01-23T13:13:05+01:00';
    const offset = vi.fn<typeof fetch>().mockResolvedValue(response(asked(body0)));
    expect(await adapter(environment(offset)).recognize!(long)).toEqual({ known: true, lastActivityAt: '2026-01-23T12:13:05.000Z', finished: true });
    const unresolved = vi.fn<typeof fetch>().mockResolvedValue(response(noHistory));
    expect(await adapter(environment(unresolved)).recognize!(long)).toEqual({ known: false });
    const body = copy(); body.situaciones.forEach(scan => { scan.fecha = ''; }); const undated = vi.fn<typeof fetch>().mockResolvedValue(response(asked(body)));
    expect(await adapter(environment(undated)).recognize!(long)).toEqual({ known: true, lastActivityAt: null, finished: true });
  });

  it('tracks a seven-digit expedition number but never asks recognition about one, since SEUR reuses them', async () => {
    const short = '0000007';
    expect(detectCarrierMatch(short).candidates).toContain('seur');
    expect(recognitionAskedCarriers(short)).not.toContain('seur');
    expect(recognitionCandidates(short, { hint: 'seur', countryHint: 'ES' }).map(({ carrier }) => carrier)).not.toContain('seur');
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response());
    expect(await adapter(environment(fetcher)).recognize!(short)).toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
    // The catalog asks recognition about exactly the numbers the adapter's recognition accepts.
    const pattern = new RegExp(CARRIER_DEFINITIONS.seur.tracking.recognitionPattern!);
    for (const number of [short, '0'.repeat(14), '0'.repeat(21), '2026010100000000000001', NUMBER]) {
      expect(pattern.test(number), number).toBe(accepted(() => normalizeSeurRecognitionNumber(number)));
    }
  });

  it('keeps generic HTTP failures distinct from shipment absence and bounds response bytes', async () => {
    for (const [status, kind] of [[302, 'indeterminate'], [404, 'indeterminate'], [410, 'indeterminate'], [403, 'challenge'], [429, 'rate_limited'], [503, 'maintenance']] as const) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(noHistory), { status }));
      await expect(new SeurTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind }); expect(fetcher).toHaveBeenCalledTimes(1);
    }
    const oversized = vi.fn<typeof fetch>().mockResolvedValue(new Response(new Uint8Array(1_000_001)));
    await expect(new SeurTracker({ fetcher: oversized }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
    const invalid = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Challenge</html>'));
    await expect(new SeurTracker({ fetcher: invalid }).fetch(NUMBER)).rejects.toThrow('invalid tracking response');
    const firewall = '<html>\r\n<head>\r\n<META NAME="robots" CONTENT="noindex,nofollow">\r\n<script src="/_Incapsula_Resource?SYNTHETIC=1"></script>\r\n</head></html>';
    const held = vi.fn<typeof fetch>().mockResolvedValue(new Response(firewall, { headers: { 'content-type': 'text/html' } }));
    await expect(new SeurTracker({ fetcher: held }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('preserves caller cancellation and rejects delayed positive responses beyond a fractional deadline', async () => {
    const immediate = vi.fn<typeof fetch>().mockResolvedValue(response());
    await expect(new SeurTracker({ fetcher: immediate }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toBeInstanceOf(Error);
    await expect(new SeurTracker({ fetcher: immediate }).fetch(NUMBER, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
    expect(immediate).not.toHaveBeenCalled();
    const controller = new AbortController();
    const waiting = vi.fn<typeof fetch>(async (_url, init) => {
      await new Promise((_resolve, reject) => { init?.signal?.throwIfAborted(); init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true }); });
      return response();
    });
    const active = new SeurTracker({ fetcher: waiting }).fetch(NUMBER, { signal: controller.signal }); controller.abort();
    await expect(active).rejects.toMatchObject({ kind: 'transport' }); expect(waiting).toHaveBeenCalledTimes(1);
    const late = vi.fn<typeof fetch>(async () => { await new Promise(resolve => setTimeout(resolve, 35)); return response(); });
    await expect(new SeurTracker({ fetcher: late }).fetch(NUMBER, { budgetMs: 20.5 })).rejects.toMatchObject({ kind: 'budget' });
  });
});
