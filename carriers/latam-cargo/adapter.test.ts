import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LATAM_LOOKUP } from './adapter.js';
import { normalizeLatamNumber, parseLatam } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };
import { statusMap } from './status.js';

// The public sample in numbers.json, and an invented number the tracker does not know.
const SAMPLE = '957-52555440';
const UNKNOWN = '957-00000011';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const DELIVERED = fixture('delivered-domestic');
const NOT_FOUND = fixture('not-found');
const EMPTY_TAB = fixture('empty-tab');
// The tracker serves ISO-8859-1, as its header says.
const page = (body: string, init: ResponseInit = {}) => new Response(Buffer.from(body, 'latin1'), {
  ...init, headers: { 'Content-Type': 'text/html;charset=ISO-8859-1', ...init.headers },
});
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const sentBody = (fetcher: ReturnType<typeof vi.fn<typeof fetch>>, call: number) => JSON.parse(String(fetcher.mock.calls[call]![1]!.body));

describe('LATAM Cargo numbers', () => {
  it('takes a three-digit prefix and an eight-digit serial, with or without a hyphen or spaces', () => {
    expect(normalizeLatamNumber('957-52555440')).toEqual({ prefix: '957', serial: '52555440', label: '957-52555440' });
    expect(normalizeLatamNumber(' 957 5255 5440 ')).toMatchObject({ label: '957-52555440' });
    expect(normalizeLatamNumber('95752555440')).toMatchObject({ label: '957-52555440' });
    for (const raw of ['52555440', '957-5255544', '957-525554400', 'LA-52555440', '']) {
      expect(() => normalizeLatamNumber(raw)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('LATAM Cargo replies', () => {
  it('reads the public sample: events newest first on station wall clocks, delivered at the destination', () => {
    const result = parseLatam(DELIVERED, SAMPLE);
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Shipment Delivered', last_update: null, last_update_local: '2024-08-12T13:59',
    });
    expect(result.events).toHaveLength(11);
    // A departure the table files after the delivery stays in the history without reopening it.
    expect(result.events![0]).toMatchObject({ local_time: '2024-08-14T09:15', description: 'Flight Departed', location: 'SJK', provider_code: 'DEP', stage: 'in_transit' });
    expect(result.events![1]).toMatchObject({ local_time: '2024-08-12T13:59', description: 'Shipment Delivered', location: 'MAO', stage: 'delivered' });
    expect(result.events!.find((event) => event.provider_code === 'HLD03')).toMatchObject({
      description: 'LIBERADO PELA FISCALIZAÇÃO (LOTE COMPLETO)', stage: 'in_transit', location: 'MAO',
    });
    expect(result.events!.at(-1)).toMatchObject({ local_time: '2024-07-26T18:24', description: 'Shipment Received', location: 'SJK', stage: 'accepted' });
    expect(result.events!.some((event) => event.time)).toBe(false);
    expect(result).toMatchObject({ weight_kg: 21.75, service_name: 'ESTANDAR 5 BASICO' });
    // Brazil keeps several clocks; an airport whose clock is one country's alone gives the country of destination.
    expect(result).not.toHaveProperty('destination_country');
    expect(parseLatam(DELIVERED.replace('id="shipment_destination">MAO<', 'id="shipment_destination">BOG<'), SAMPLE)).toMatchObject({ destination_country: 'CO' });
    // The delivery row's last column names who received the goods.
    expect(result.signed_by).toBe('RECIPIENT NAME');
    const unnamed = DELIVERED.replace('> RECIPIENT NAME</td>', '></td>');
    expect(parseLatam(unnamed, SAMPLE)).not.toHaveProperty('signed_by');
    expect(parseLatam(DELIVERED.replace('<th>Additional</th>', '<th>Notes</th>'), SAMPLE)).not.toHaveProperty('signed_by');
  });

  it('keeps a delivery of fewer pieces than the shipment in transit', () => {
    const split = DELIVERED.replace('<td id="totalPieces">1</td>', '<td id="totalPieces">2</td>');
    expect(parseLatam(split, SAMPLE)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Flight Departed' });
    expect(parseLatam(split, SAMPLE)).not.toHaveProperty('signed_by');
  });

  it('requires the document asked in the reply', () => {
    expect(() => parseLatam(DELIVERED, '957-12345675')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads a changed event table or a missing time as a malformed reply', () => {
    expect(() => parseLatam(DELIVERED.replace('<th>Actual Time</th>', '<th>Time</th>'), SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseLatam(DELIVERED.replace('26-Jul-2024 18:24', '26/07/2024'), SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseLatam(DELIVERED.replace('txt-bold', 'txt-strong'), SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    // A tab that holds words is no empty one: a notice, or a page changed throughout.
    for (const tab of [EMPTY_TAB.replace('<div class="clearFloat"></div>', '<p>Sample notice</p>'), DELIVERED.replaceAll('txt-bold', 'txt-strong').replaceAll('statusTable', 'eventsTable')]) {
      expect(() => parseLatam(tab, SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('maps every recorded code', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(entry.code, entry.wording)).toBe(entry.stage);
  });
});

describe('LATAM Cargo adapter', () => {
  it('asks for an international air waybill, then a domestic service order, and reads the one that answers', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(page(NOT_FOUND))
      .mockResolvedValueOnce(page(DELIVERED));
    const result = await carrier(fetcher).track({ number: SAMPLE });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(String(fetcher.mock.calls[0]![0])).toBe(LATAM_LOOKUP);
    expect(fetcher.mock.calls[0]![1]!.method).toBe('POST');
    expect(sentBody(fetcher, 0)).toEqual({ cargoTrackingRequestSOs: [{ documentPrefix: '957', documentNumber: '52555440', documentType: 'MAWB' }] });
    expect(sentBody(fetcher, 1)).toEqual({ cargoTrackingRequestSOs: [{ documentPrefix: '957', documentNumber: '52555440', documentType: 'SO' }] });
    expect(result).toMatchObject({ current_stage: 'delivered', last_update_local: '2024-08-12T13:59' });
    expect(result.events!.find((event) => event.provider_code === 'HLD03')!.description).toBe('LIBERADO PELA FISCALIZAÇÃO (LOTE COMPLETO)');
  });

  it('reads not found only when both document types get the lookup\'s own answer', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => page(NOT_FOUND));
    await expect(carrier(fetcher).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('reads a browser check, a refusal or a rate limit as such, never as not found', async () => {
    const check = vi.fn<typeof fetch>().mockResolvedValue(page('<html><title>Just a moment...</title></html>'));
    await expect(carrier(check).track({ number: SAMPLE })).rejects.toMatchObject({ kind: 'challenge' });
    const refused = vi.fn<typeof fetch>().mockResolvedValue(page('<html><title>403 Forbidden</title></html>', { status: 403 }));
    await expect(carrier(refused).track({ number: SAMPLE })).rejects.toMatchObject({ kind: 'challenge' });
    const limited = vi.fn<typeof fetch>().mockResolvedValue(page('Too many requests', { status: 429 }));
    await expect(carrier(limited).track({ number: SAMPLE })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('asks once more when the tracking tab comes empty, and says nothing about the document when it does again', async () => {
    const again = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(page(NOT_FOUND)).mockResolvedValueOnce(page(EMPTY_TAB))
      .mockResolvedValueOnce(page(NOT_FOUND)).mockResolvedValueOnce(page(DELIVERED));
    await expect(carrier(again).track({ number: SAMPLE })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(again).toHaveBeenCalledTimes(4);
    const empty = vi.fn<typeof fetch>().mockImplementation(async () => page(EMPTY_TAB));
    await expect(carrier(empty).track({ number: SAMPLE })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'empty_reply' });
    expect(empty).toHaveBeenCalledTimes(2);
  });

  it('reads an unexpected page as a malformed reply', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(page('<html><body>Maintenance window</body></html>'));
    await expect(carrier(fetcher).track({ number: SAMPLE })).rejects.toMatchObject({ kind: 'schema' });
  });

  it('rejects a number without a prefix before any request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(carrier(fetcher).track({ number: '52555440' })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('LATAM Cargo recognition', () => {
  it('is offered its own 957 waybills whose check digit passes, first from its countries', () => {
    const offered = (number: string, countryHint?: string) =>
      recognitionCandidates(number, { countryHint }).find(({ carrier }) => carrier === 'latam-cargo');
    expect(detectCarrierMatch('957-52555440')).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(recognitionCandidates('95752555440', { countryHint: 'BR' })[0]).toMatchObject({ carrier: 'latam-cargo', countryMatch: 'home' });
    expect(offered('95752555440', 'CL')).toMatchObject({ countryMatch: 'served' });
    // Elsewhere the GLS networks and the others that take eleven digits are asked first.
    expect(offered('95752555440', 'DE')).toMatchObject({ lastResort: true });
    for (const number of ['95752555441', '95852555440', '0459525554', '957525554400', '9575255544']) {
      expect(detectCarrierMatch(number).candidates, number).not.toContain('latam-cargo');
    }
  });

  it('confirms a waybill the tracker knows and answers unknown for one it does not', async () => {
    const found = vi.fn<typeof fetch>().mockResolvedValueOnce(page(NOT_FOUND)).mockResolvedValueOnce(page(DELIVERED));
    await expect(carrier(found).recognize!(SAMPLE)).resolves.toMatchObject({ known: true, finished: true });
    const missing = vi.fn<typeof fetch>().mockImplementation(async () => page(NOT_FOUND));
    await expect(carrier(missing).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const check = vi.fn<typeof fetch>().mockResolvedValue(page('<html><title>Just a moment...</title></html>'));
    await expect(carrier(check).recognize!(SAMPLE)).rejects.toMatchObject({ kind: 'challenge' });
    const none = vi.fn<typeof fetch>();
    await expect(carrier(none).recognize!('52555440')).resolves.toEqual({ known: false });
    expect(none).not.toHaveBeenCalled();
  });
});
