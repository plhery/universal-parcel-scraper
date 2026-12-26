import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter } from './adapter.js';
import { parseGlsCanada } from './parser.js';
import { statusMap } from './status.js';
import delivered from './fixtures/delivered.json' with { type: 'json' };

const text = (filename: string) => readFileSync(new URL(`./fixtures/${filename}.json`, import.meta.url), 'utf8');
const number = 'P66776054';

describe('GLS Canada guest tracking', () => {
  it('reads the canonical parcel timeline and keeps its terminal clocks local', () => {
    const result = parseGlsCanada(text('delivered'), number);
    expect(result).toMatchObject({ current_stage: 'delivered', service_name: 'Ground', destination_country: 'CA',
      receiver_address: 'Aurora, ON', weight_kg: 0.816, dimensions_text: '129.5 × 17.8 × 12.7 cm',
      last_update: null, last_update_local: '2026-10-13T15:21:01' });
    expect(viewerText(result)).not.toContain('Aurora');
    expect(result.events?.map(scan => [scan.provider_code, scan.stage])).toEqual([
      ['69D', 'delivered'], ['68', 'out_for_delivery'], ['34', 'in_transit'], ['33', 'in_transit'], ['NU', 'registered'],
    ]);
    expect(result.events?.[0]).toMatchObject({ location: 'Toronto', local_time: '2026-10-13T15:21:01' });
  });

  it('reads the pickup, a notice left at the door and a signed delivery by their codes', () => {
    expect([statusMap.stage('90', 'any wording'), statusMap.stage('64', 'any wording'), statusMap.stage('OK', 'any wording')])
      .toEqual(['accepted', 'failed_attempt', 'delivered']);
  });

  it('keeps no weight or sides without the units they are in, and the town without its province', () => {
    const data = structuredClone(delivered) as { shipments: Record<string, unknown>[] };
    Object.assign(data.shipments[0]!, { unitOfMeasurement: 'kg', consignee: { city: 'Exampleton', provinceCode: 7 } });
    const result = parseGlsCanada(JSON.stringify(data), number);
    expect(result).toMatchObject({ current_stage: 'delivered', receiver_address: 'Exampleton' });
    for (const field of ['weight_kg', 'dimensions_text', 'destination_country']) expect(result).not.toHaveProperty(field);
    Object.assign(data.shipments[0]!, { unitOfMeasurement: 'lb | inch', totalWeight: 'heavy', consignee: [] });
    expect(parseGlsCanada(JSON.stringify(data), number)).not.toHaveProperty('weight_kg');
  });

  it('uses the shipment summary when a shipment has more than one parcel', () => {
    const data = structuredClone(delivered);
    const shipment = data.shipments[0]!;
    shipment.currentStatus.name = 'In Transit';
    shipment.parcels.push({ ...shipment.parcels[0]!, parcelId: 2, activities: [] });
    expect(parseGlsCanada(JSON.stringify(data), number)).toMatchObject({ current_stage: 'in_transit', summary_only: true, weight_kg: 0.816, events: [] });
    expect(parseGlsCanada(JSON.stringify(data), number)).not.toHaveProperty('dimensions_text');
  });

  it('distinguishes a matching no-record reply from the wrong number and invalid data', () => {
    expect(() => parseGlsCanada(text('no-record'), 'W99000007')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseGlsCanada(text('no-record'), number)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseGlsCanada('[]', number)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseGlsCanada('<title>Just a moment...</title>', number)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('uses the supplied transport for one number with the locale read by the parser', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(text('delivered')));
    const tracker = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null,
      browserExecutablePath: null, userAgent: 'Test/1.0' });
    await expect(tracker.track({ number: 'p66776054' })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(`https://web.gls-canada.com/api/tracking/${number}`,
      expect.objectContaining({ redirect: 'manual', signal: expect.any(AbortSignal),
        headers: expect.objectContaining({ 'Accept-Language': 'en-CA', 'User-Agent': 'Test/1.0' }) }));
  });

  it('recognizes a number its tracker holds and not one it has no record of', async () => {
    const recognizer = (name: string) => adapter({ fetcher: async () => new Response(text(name)), recorder: NOOP_RECORDER, env: {}, trawl: null,
      browserExecutablePath: null });
    await expect(recognizer('delivered').recognize!(number)).resolves.toMatchObject({ known: true, finished: true });
    await expect(recognizer('no-record').recognize!('W99000007')).resolves.toEqual({ known: false });
    await expect(recognizer('delivered').recognize!('P-1')).resolves.toEqual({ known: false });
  });

  it('is suggested for P or W and eight digits, and asked first for a lookup from Canada', () => {
    for (const parcel of [number, 'W99000007']) {
      expect(detectCarrierMatch(parcel), parcel).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: expect.arrayContaining(['gls-ca']) });
      expect(recognitionAskedCarriers(parcel, { countryHint: 'CA' })[0], parcel).toBe('gls-ca');
    }
    for (const other of ['X99000007', 'P6677605', 'P667760540']) expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('gls-ca');
  });
});
