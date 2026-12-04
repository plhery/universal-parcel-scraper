import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { FREIGHT_AERO_LOOKUP, freightAeroPageUrl } from '../biman-bangladesh/freightAero.js';
import { adapter, TAROM } from './adapter.js';

// A made-up TAROM air waybill whose serial passes the check digit, and a synthetic reply in the tracker's shape.
const WAYBILL = '281-40404044';
const shipment = (carrier = 'RO') => [{ responseCode: 'OK', awbNumber: WAYBILL, carrier, origin: 'Bucharest Henri Coanda (OTP)',
  destination: 'Sample City (ZZZ)', totalPieces: 2, status: 'Departed', events: [
    { eventSequenceNumber: 1, status: 'Booked', eventTime: '01-Dec-2026 10:15', flightNumber: 'RO391',
      detail: 'Total shipment of 2 pieces at 30.0 KG <b>booked</b>  on flight <b>RO391</b> / <b>02DEC26</b> from <b>Bucharest Henri Coanda (OTP)</b> to <b>Sample City (ZZZ)</b>.' },
    { eventSequenceNumber: 2, status: 'Received from shipper', eventTime: '01-Dec-2026 16:40', flightNumber: null,
      detail: 'Total shipment of 2 pieces at 30.0 KG <b>received from shipper</b>.' },
    { eventSequenceNumber: 3, status: 'Departed', eventTime: '02-Dec-2026 07:05', flightNumber: 'RO391',
      detail: 'Total shipment of 2 pieces at 30.0 KG <b>departed</b> on flight <b>RO391</b> / <b>02DEC26</b> from <b>Bucharest Henri Coanda (OTP)</b> to <b>Sample City (ZZZ)</b>.' },
  ] }];

function harness(reply: unknown) {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify({ url: freightAeroPageUrl(WAYBILL), html: '',
    statusCode: 200, tier: 3, cookies: [], timings: [{ tier: 3, reason: 'freight-aero-reply' }], capturedResponses: [{ url: FREIGHT_AERO_LOOKUP,
      status: 200, trackingNumberSubmitted: WAYBILL.replace('-', ''), headers: {}, body: JSON.stringify(reply) }] }),
  { headers: { 'content-type': 'application/json' } }));
  const environment = { fetcher, recorder: NOOP_RECORDER, env: {}, browserExecutablePath: null, trawl: new TrawlClient('https://trawl.invalid') };
  return { fetcher, tracker: adapter(environment) };
}

describe('TAROM Cargo on freight.aero', () => {
  it('asks the browser service for the whole waybill and reads the reply on station clocks', async () => {
    const h = harness(shipment());
    expect(h.tracker).toMatchObject({ id: 'tarom-cargo', steps: ['trawl'] });
    const result = await h.tracker.track({ number: '28140404044' });
    expect(result).toMatchObject({ current_stage: 'in_transit', last_update: null, last_update_local: '2026-12-02T07:05:00' });
    expect(result.events!.map((event) => [event.provider_code, event.stage, event.location ?? null])).toEqual([
      ['Departed', 'in_transit', 'Bucharest Henri Coanda (OTP)'],
      ['Received from shipper', 'accepted', null],
      ['Booked', 'registered', 'Bucharest Henri Coanda (OTP)'],
    ]);
    expect(h.fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(h.fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({
      url: `https://www.freight.aero/tracking.asp#${WAYBILL}`, skipHttp: true, captureResponses: [FREIGHT_AERO_LOOKUP] });
  });

  it('keeps another airline\'s reply apart and refuses another prefix or check digit before asking', async () => {
    await expect(harness(shipment('BG')).tracker.track({ number: WAYBILL })).rejects.toMatchObject({ kind: 'indeterminate' });
    const h = harness(shipment());
    for (const number of ['997-40404044', '281-40404045', '4040404']) {
      await expect(h.tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(h.fetcher).not.toHaveBeenCalled();
  });

  it('claims no shape, since every airline\'s waybills share it, and stages the tracker\'s labels', () => {
    expect(detectCarrierMatch(WAYBILL).candidates ?? []).not.toContain('tarom-cargo');
    expect(TAROM).toMatchObject({ code: 'RO', prefix: '281' });
    expect(statusMapAnswer({ carrier: 'tarom-cargo', providerCode: 'Delivered', description: 'Delivered' })).toEqual({ kind: 'mapped', stage: 'delivered' });
  });
});
