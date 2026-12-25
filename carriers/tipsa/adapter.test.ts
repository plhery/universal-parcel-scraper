// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { resolveResult } from '../../core/result/resolve.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { normalizeTipsaNumber, parseTipsaDetail, tipsaDetailUrl, tipsaLookupNotFound } from './parser.js';
import { tipsaStatus } from './status.js';
import { viewerText } from '../../testing/viewerText.js';
import statuses from './statuses.json' with { type: 'json' };
import { InvalidInputError } from '../../core/errors/index.js';

const NUMBER = '0990010990010000000017';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const DETAIL = fixture('delivered.html');
const UNKNOWN = fixture('unknown.html');
const DETAIL_URL = 'https://dinapaqweb.tipsa-dinapaq.com/dinapaqweb/detalle_envio.php?servicio=00000000-0000-4000-8000-000000000017&fecha=26/03/26';
const LOOKUP_URL = `https://aplicaciones.tip-sa.com/cliente/datos_env.php?id=${NUMBER}`;
const environment = (fetcher: typeof fetch) => ({ fetcher, env: {}, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER });
const redirect = (target: string) => new Response(null, { status: 302, headers: { Location: target } });
const lookup = (input: RequestInfo | URL) => String(input) === LOOKUP_URL
  ? redirect(DETAIL_URL) : new Response(Buffer.from(DETAIL, 'latin1'), { headers: { 'Content-Type': 'text/html' } });

describe('TIPSA shipment page', () => {
  it('takes only the full 22-digit reference', () => {
    expect(normalizeTipsaNumber(' 099001 099001 0000000017 ')).toBe(NUMBER);
    for (const number of ['0000000017', `${NUMBER}0`, 'AB0010990010000000017', '9'.repeat(65)]) {
      expect(() => normalizeTipsaNumber(number)).toThrow(InvalidInputError);
    }
  });

  it('follows only the lookup redirect to its own shipment page', () => {
    expect(tipsaDetailUrl(DETAIL_URL)).toBe(DETAIL_URL);
    for (const location of [
      '',
      DETAIL_URL.replace('dinapaqweb.tipsa-dinapaq.com', 'example.test'),
      DETAIL_URL.replace('detalle_envio', 'otra'),
      `${DETAIL_URL}&extra=1`,
      DETAIL_URL.replace('000000000017', 'x'),
      DETAIL_URL.replace('26/03/26', '2026-03-26'),
      DETAIL_URL.replace('servicio=00000000-0000-4000-8000-000000000017', 'servicio='),
      'https://dinapaqweb.tipsa-dinapaq.com/dinapaqweb/detalle_envio.php?servicio=&fecha=',
    ]) expect(() => tipsaDetailUrl(location)).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads only the not-located refresh as an unknown reference', () => {
    expect(tipsaLookupNotFound(UNKNOWN)).toBe(true);
    // The postcode-gated shop link and other pages are not answers about the shipment.
    for (const html of ['<html></html>', "<h1 align='center'>No ha proporcionado el CP</h1>",
      UNKNOWN.replace('error_env.html', 'https://example.test/error_env.html')]) expect(tipsaLookupNotFound(html)).toBe(false);
  });

  it('reads the history table once per cell, on Madrid time across the clock change', () => {
    const result = normalizeCarrierResult(parseTipsaDetail(DETAIL, NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'ENTREGADO (Dejado en portería)',
      last_update: '2026-03-30T18:40:00+02:00', timezone: 'Europe/Madrid', sender_name: 'EJEMPLO ENVIOS S.L.', weight_kg: 3,
      // Masked as the page shows them.
      receiver_name: 'JANE EX*****', receiver_address: 'CALLE EJ*****\n99999 VILLA EJEMPLO', signed_by: 'CONSERJE EJ*****',
      delivery_note: 'Dejado en portería', delivered_at: '2026-03-30T18:40:00+02:00' });
    expect(viewerText(result)).not.toMatch(/portería|EX\*|EJ\*/);
    expect(result.events?.map(({ time, description, location, stage }) => [time, description, location, stage])).toEqual([
      ['2026-03-30T18:40:00+02:00', 'ENTREGADO (Dejado en portería)', undefined, 'delivered'],
      ['2026-03-30T09:05:00+02:00', 'REPARTO', undefined, 'out_for_delivery'],
      ['2026-03-30T09:05:00+02:00', 'LECTURA EN AGENCIA DESTINO EJEMPLO 01', 'VILLA EJEMPLO', 'in_transit'],
      ['2026-03-28T20:11:00+01:00', 'Ausente', undefined, 'failed_attempt'],
      ['2026-03-28T08:30:00+01:00', 'REPARTO', undefined, 'out_for_delivery'],
      ['2026-03-27T19:10:00+01:00', 'LECTURA EN AGENCIA DESTINO EJEMPLO 01', 'VILLA EJEMPLO', 'in_transit'],
      ['2026-03-27T19:10:00+01:00', 'LEIDO EN DESTINO', undefined, 'in_transit'],
      ['2026-03-26T22:24:00+01:00', 'TRANSITO', undefined, 'in_transit'],
      ['2026-03-26T17:50:00+01:00', 'PENDIENTE DE ENTREGAR A TIPSA', undefined, 'registered'],
    ]);
    // The reference and the contact person stay out, and the agency's address on a parcel brought to the door.
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_SYNTHETIC|Receptor|Observaciones|0\.01|AGENCIA 1/);
    for (const entry of statuses.entries) expect(tipsaStatus(entry.wording)?.stage).toBe(entry.stage);
  });

  it('reads the delivery data only on a delivery, whose stage the note does not change', () => {
    expect(tipsaStatus('ENTREGADO (Ausente, dejado en vecino)')?.stage).toBe('delivered');
    const page = (receiver: string, note: string) => DETAIL.replace('CONSERJE EJ*****', receiver).replace('Dejado en portería', note);
    for (const [receiver, note] of [[' ', ' '], ['*****', '-'], ['.', 'Entregado']]) {
      const result = parseTipsaDetail(page(receiver!, note!), NUMBER);
      expect(result).toMatchObject({ current_stage: 'delivered', last_status_text: 'ENTREGADO' });
      expect(result).not.toHaveProperty('signed_by');
    }
    const waiting = parseTipsaDetail(DETAIL.replace(/<tr><td class="mdl-data-table__cell--non-numeric">30\/03\/26 18:40<\/td>.*?<\/tr>/, ''), NUMBER);
    expect(waiting).toMatchObject({ current_stage: 'out_for_delivery', receiver_name: 'JANE EX*****' });
    for (const key of ['signed_by', 'delivered_at', 'delivery_note']) expect(waiting).not.toHaveProperty(key);
    expect(JSON.stringify(waiting)).not.toContain('portería');
  });

  it('gives the remark the parcel was sent with as the delivery note, until the delivery has its own', () => {
    const page = (remark: string, left: string) => parseTipsaDetail(DETAIL.replace("<div class='mdl-cell mdl-cell--3-col'>0.01</div>",
      `$&<div class='mdl-cell mdl-cell--6-col color-accent'>Observaciones</div><div class='mdl-cell mdl-cell--6-col'>${remark}</div>`)
      .replace('Dejado en portería', left), NUMBER);
    const remarked = page('Casa del fondo, tocar el timbre', ' ');
    expect(remarked).toMatchObject({ delivery_note: 'Casa del fondo, tocar el timbre', last_status_text: 'ENTREGADO' });
    expect(viewerText(remarked)).not.toContain('timbre');
    expect(page('Casa del fondo, tocar el timbre', 'Dejado en portería').delivery_note).toBe('Dejado en portería');
    for (const remark of ['', '.', '123', 'Llamar al 000 000 000']) expect(page(remark, ' ')).not.toHaveProperty('delivery_note');
  });

  it('tells Spain and Portugal by the recipient\'s postcode, not the agency\'s', () => {
    const bound = (postcode: string) => parseTipsaDetail(DETAIL.replace('>99999 </div>', `>${postcode} </div>`), NUMBER);
    expect(bound('28999')).toMatchObject({ receiver_address: 'CALLE EJ*****\n28999 VILLA EJEMPLO', destination_country: 'ES' });
    expect(bound('09999').destination_country).toBe('ES');
    // Portugal's four digits behind a 6.
    expect(bound('64999')).toMatchObject({ receiver_address: 'CALLE EJ*****\n4999 VILLA EJEMPLO', destination_country: 'PT' });
    for (const postcode of ['', '99999', '00999', '53999', '60999', '4999']) expect(bound(postcode)).not.toHaveProperty('destination_country');
  });

  it('declares the destination agency read as a gap, since its stage comes from the scans before it', () => {
    expect(statusMapAnswer({ carrier: 'tipsa', description: 'LECTURA EN AGENCIA DESTINO EXAMPLE' }).kind).toBe('intentional_gap');
    expect(statusMapAnswer({ carrier: 'tipsa', description: 'TRANSITO' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  });

  it('reads the weight with either decimal mark and skips a masked or missing sender', () => {
    const page = (kilos: string, sender: string) => DETAIL.replace('>3 </div>', `>${kilos} </div>`)
      .replace('EJEMPLO ENVIOS S.L.', sender);
    expect(parseTipsaDetail(page('2,5', 'EJEMPLO ENVIOS S.L.'), NUMBER)).toMatchObject({ weight_kg: 2.5, sender_name: 'EJEMPLO ENVIOS S.L.' });
    for (const [kilos, sender] of [['0', 'NOMBRE E*****'], ['', ''], ['1 kg', ' ']]) {
      const result = parseTipsaDetail(page(kilos!, sender!), NUMBER);
      expect(result.weight_kg).toBeUndefined();
      expect(result.sender_name).toBeUndefined();
    }
  });

  it("places a hub read at the hub it names when its place is the central agency's town", () => {
    const row = (index: number, description: string, place: string) => (page: string) => page
      .replace(new RegExp(`(for="est_traz_des_${index}">)[^<]*(</span><span id="est_traz_des_${index}">)[^<]*`), `$1${description}$2${description}`)
      .replace(new RegExp(`(for="est_traz_pob_${index}">)[^<]*(</span><span id="est_traz_pob_${index}">)[^<]*`), `$1${place}$2${place}`);
    const read = (...rows: ((page: string) => string)[]) => parseTipsaDetail(rows.reduce((page, edit) => edit(page), DETAIL), NUMBER)
      .events!.slice(-4, -1).map(({ description, location }) => [description, location]);
    expect(read(row(8, 'LECTURA EN HUB MADRID', 'SAN FERNANDO DE HENARES'), row(7, 'LECTURA EN HUB BARBERA', 'SAN FERNANDO DE HENARES'),
      row(6, 'LECTURA EN HUB BAILEN', 'San Fernando de Henares'))).toEqual([
      ['LECTURA EN HUB BAILEN', 'BAILEN'],
      ['LECTURA EN HUB BARBERA', 'BARBERA DEL VALLES'],
      ['LECTURA EN HUB MADRID', 'SAN FERNANDO DE HENARES'],
    ]);
    // A hub read placed elsewhere, and another row at the central's town, keep their place.
    expect(read(row(8, 'LECTURA EN HUB MURCIA', 'ALCANTARILLA'), row(7, 'LECTURA EN HUB BAILEN', 'BAILEN'),
      row(6, 'LECTURA EN OTRA AGENCIA TIPSA CENTRAL 00', 'SAN FERNANDO DE HENARES'))).toEqual([
      ['LECTURA EN OTRA AGENCIA TIPSA CENTRAL 00', 'SAN FERNANDO DE HENARES'],
      ['LECTURA EN HUB BAILEN', 'BAILEN'],
      ['LECTURA EN HUB MURCIA', 'ALCANTARILLA'],
    ]);
  });

  it("keeps the round's stage on the agency's reads after it, on its day, as notices", () => {
    const loading = (minute: string, description: string) => `<tr><td class="mdl-data-table__cell--non-numeric">30/03/26 09:${minute}</td>`
      + `<td class="mdl-data-table__cell--non-numeric ellipsis"><span id="est_traz_des_0">${description}</span></td>`
      + '<td class="mdl-data-table__cell--non-numeric ellipsis"><span id="est_traz_pob_0">VILLA EJEMPLO</span></td></tr>';
    const page = (...rows: string[]) => DETAIL.replace(/<tr><td class="mdl-data-table__cell--non-numeric">30\/03\/26 18:40<\/td>.*?<\/tr>/, rows.join(''));
    const read = parseTipsaDetail(page(loading('06', 'LEIDO EN DESTINO'), loading('06', 'LECTURA EN AGENCIA DESTINO EJEMPLO 01')), NUMBER);
    expect(read).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'LEIDO EN DESTINO' });
    expect(read.events?.slice(0, 4).map(({ description, stage, stage_source }) => [description, stage, stage_source])).toEqual([
      ['LEIDO EN DESTINO', 'out_for_delivery', 'none'],
      ['LECTURA EN AGENCIA DESTINO EJEMPLO 01', 'out_for_delivery', 'none'],
      ['REPARTO', 'out_for_delivery', undefined],
      ['LECTURA EN AGENCIA DESTINO EJEMPLO 01', 'in_transit', undefined],
    ]);
    // The reads keep the round's stage without reading it: the wording itself reads one stage, transit.
    const stated = resolveResult(read).events?.slice(0, 4).map(({ stage, stage_source }) => [stage, stage_source]);
    expect(stated).toEqual([['out_for_delivery', 'none'], ['out_for_delivery', 'none'], ['out_for_delivery', 'carrier_map'], ['in_transit', 'carrier_map']]);
    // Any other activity between them ends the round, whether the status map knows it or not.
    for (const interruption of ['FIN DE REPARTO', 'ACTIVIDAD DESCONOCIDA']) {
      const ended = page(loading('45', 'LEIDO EN DESTINO'), loading('20', interruption));
      expect(parseTipsaDetail(ended, NUMBER).current_stage).toBe('in_transit');
    }
    // A read later that day, before the round's outcome, is still part of the round; the read before the round stays in transit.
    expect(parseTipsaDetail(page(loading('25', 'LECTURA EN AGENCIA DESTINO EJEMPLO 01')), NUMBER))
      .toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    // On a later day, with no outcome between, the agency holds the parcel before its next round.
    const nextDay = loading('25', 'LECTURA EN AGENCIA DESTINO EJEMPLO 01').replace('30/03/26', '31/03/26');
    expect(parseTipsaDetail(page(nextDay), NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
  });

  it('reads the agency handing out a parcel that waited there as its collection, not a round', () => {
    const row = (clock: string, description: string) => `<tr><td class="mdl-data-table__cell--non-numeric">31/03/26 ${clock}</td>`
      + `<td class="mdl-data-table__cell--non-numeric ellipsis"><span id="est_traz_des_0">${description}</span></td>`
      + '<td class="mdl-data-table__cell--non-numeric ellipsis"><span id="est_traz_pob_0">VILLA EJEMPLO</span></td></tr>';
    const page = (...rows: string[]) => DETAIL.replace(/<tr><td class="mdl-data-table__cell--non-numeric">30\/03\/26 18:40<\/td>.*?<\/tr>/, rows.join(''));
    const waiting = row('14:35', 'Pendiente de recoger en Tipsa');
    const collected = parseTipsaDetail(page(row('15:56', 'ENTREGADO'), row('15:55', 'REPARTO'),
      row('15:55', 'LECTURA EN AGENCIA DESTINO EJEMPLO 01'), waiting), NUMBER);
    expect(collected).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(collected.events?.slice(0, 4).map(({ stage, stage_source }) => [stage, stage_source])).toEqual([
      ['delivered', undefined], ['ready_for_pickup', 'none'], ['ready_for_pickup', 'none'], ['ready_for_pickup', undefined]]);
    // The destination agency is the pickup point, while the parcel waits there and once it was collected.
    const agency = 'TIPSA EJEMPLO 01\nCALLE AGENCIA 1\n99998 VILLA AGENCIA';
    expect(collected.pickup_point).toBe(agency);
    expect(parseTipsaDetail(page(waiting), NUMBER)).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: agency,
      receiver_address: 'CALLE EJ*****\n99999 VILLA EJEMPLO' });
    // A Portuguese agency's postcode, without TIPSA's 6 before it.
    expect(parseTipsaDetail(page(waiting).replace('>99998', '>64998'), NUMBER).pickup_point).toBe('TIPSA EJEMPLO 01\nCALLE AGENCIA 1\n4998 VILLA AGENCIA');
    // A round that delivers hours later is a round.
    const round = parseTipsaDetail(page(row('18:56', 'ENTREGADO'), row('15:55', 'REPARTO'), waiting), NUMBER);
    expect(round.events?.[1]).toMatchObject({ description: 'REPARTO', stage: 'out_for_delivery' });
    expect(round).not.toHaveProperty('pickup_point');
  });

  it('reads a delivery asked for at another address as the parcel rerouted', () => {
    const result = parseTipsaDetail(DETAIL.replaceAll('>ENTREGADO<', '>Solicitada en otra dirección<'), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Solicitada en otra dirección' });
  });

  it('reads a wrong address found on the round as a failed attempt', () => {
    const result = parseTipsaDetail(DETAIL.replaceAll('>ENTREGADO<', '>Dirección incorrecta<'), NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', last_status_text: 'Dirección incorrecta' });
    expect(result.events?.[0]).toMatchObject({ stage: 'failed_attempt' });
  });

  it('leaves unknown labels to the shared wording rules', () => {
    expect(tipsaStatus('DEVUELTO')).toEqual({ status: 'exception', stage: 'returned' });
    expect(tipsaStatus('Devolver a Origen')).toEqual({ status: 'exception', stage: 'exception' });
    expect(tipsaStatus('NUEVO REPARTO')).toBeUndefined();
    const page = DETAIL.replaceAll('>ENTREGADO<', '>NUEVO REPARTO<');
    const result = parseTipsaDetail(page, NUMBER);
    expect(result).toMatchObject({ status: 'unknown', last_status_text: 'NUEVO REPARTO' });
    expect(result.current_stage).toBeUndefined();
    expect(result.events?.[0]?.stage).toBeUndefined();
  });

  it('binds the page to the requested reference', () => {
    expect(() => parseTipsaDetail(DETAIL, '0990010990010000000025')).toThrowError(expect.objectContaining({ kind: 'schema' }));
    for (const page of [
      DETAIL.replace('value="0990010990010000000017"', 'value="0990010990010000000025"'),
      DETAIL.replace("id='Albaran' value='0000000017'", "id='Albaran' value='0000000025'"),
      DETAIL.replace(/<input type='hidden'[^\n]*\n/, ''),
    ]) expect(() => parseTipsaDetail(page, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });

  it('rejects changed or unusable pages', () => {
    expect(() => parseTipsaDetail('<html><head><title>Just a moment...</title></head></html>', NUMBER))
      .toThrowError(expect.objectContaining({ kind: 'challenge' }));
    for (const page of [
      DETAIL.replace('POBLACIÓN', 'LUGAR'),
      DETAIL.replace('30/03/26 18:40', '30-03-2026 18:40'),
      DETAIL.replace('<td class="mdl-data-table__cell--non-numeric">30/03/26 18:40</td>', ''),
    ]) expect(() => parseTipsaDetail(page, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    const empty = DETAIL.replace(/<tbody>[\s\S]*<\/tbody>/, '<tbody></tbody>');
    expect(() => parseTipsaDetail(empty, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
  });
});

describe('TIPSA adapter', () => {
  it('looks the reference up, then reads the Latin-1 shipment page', async () => {
    const fetcher = vi.fn<typeof fetch>(async (input) => lookup(input));
    const result = await adapter(environment(fetcher)).track({ number: NUMBER });
    expect(result.events).toHaveLength(9);
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.redirect])).toEqual([
      [LOOKUP_URL, 'manual'], [DETAIL_URL, 'manual'],
    ]);
  });

  it('answers an unknown reference as not found after one request, and recognizes it as unknown', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(UNKNOWN));
    const tipsa = adapter(environment(fetcher));
    await expect(tipsa.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(tipsa.recognize?.(NUMBER)).resolves.toEqual({ known: false });
    await expect(tipsa.recognize?.('0000000017')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('recognizes a known reference with its newest scan', async () => {
    const fetcher = vi.fn<typeof fetch>(async (input) => lookup(input));
    await expect(adapter(environment(fetcher)).recognize?.(NUMBER))
      .resolves.toEqual({ known: true, lastActivityAt: '2026-03-30T16:40:00.000Z', finished: true });
  });

  it('treats a moved or unexpected lookup as a changed page and a blocked one as a challenge', async () => {
    for (const answer of [() => redirect('https://example.test/'), () => new Response("<h1 align='center'>No ha proporcionado el CP</h1>")]) {
      await expect(adapter(environment(vi.fn<typeof fetch>(async () => answer()))).track({ number: NUMBER }))
        .rejects.toMatchObject({ kind: 'schema' });
    }
    const moved = vi.fn<typeof fetch>(async (input) => String(input) === LOOKUP_URL ? redirect(DETAIL_URL) : redirect('https://example.test/'));
    await expect(adapter(environment(moved)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
    const blocked = vi.fn<typeof fetch>(async (input) => String(input) === LOOKUP_URL
      ? redirect(DETAIL_URL) : new Response('Forbidden', { status: 403 }));
    await expect(adapter(environment(blocked)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
  });
});
