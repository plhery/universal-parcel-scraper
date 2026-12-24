import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter } from './adapter.js';
import { parseMteXpress } from './parser.js';

// The public sample's reply, with an invented sender, recipient and delivery window.
const found: { shipments: Record<string, unknown>[] } = JSON.parse(readFileSync(new URL('./fixtures/found.json', import.meta.url), 'utf8'));
const number = 'UAMTDR3FB';

describe('MTE Xpress', () => {
  it('reads the shipment-level scans and retains the stated clock', () => {
    const result = parseMteXpress(found, number);
    expect(result.events).toHaveLength(10);
    expect(result.current_stage).toBe('delivered');
    expect(result.delivered_at).toBe('2026-04-10T09:52:18.882Z');
    expect(result.expected_delivery).toBeNull();
    // The delivery driver collects the parcel at the hub after the transit scans: that leg moves it on.
    expect(result.events!.map(event => `${event.provider_code} ${event.stage}`)).toEqual([
      'delivered delivered', 'out-for-delivery out_for_delivery', 'out-for-delivery out_for_delivery', 'collected in_transit',
      'collection-assigned in_transit', 'in-transit in_transit', 'at-hub in_transit', 'collected accepted',
      'collection-assigned registered', 'submitted registered',
    ]);
  });

  it('names the recipient to the parcel’s owner alone, and leaves out a locker, a masked name and a stock word', () => {
    const read = (delivery_to: string) => parseMteXpress({ shipments: [{ ...found.shipments[0], delivery_to }] }, number);
    const result = read('Sample Recipient');
    expect(result.receiver_name).toBe('Sample Recipient');
    expect(viewerText(result)).not.toContain('Sample Recipient');
    for (const other of ['Sample Locker 12', 'Sample Mall Locker', 'Sample Kiosk', 'Sample Counter', 'Sample Street Door', 'S***** R*****', 'Customer', '']) expect(read(other), other).not.toHaveProperty('receiver_name');
  });

  it('reads the delivery window while the shipment is on its way, until a later scan', () => {
    // The sample's shipment as it stood at the hub, the day before its delivery.
    const shipment = found.shipments[0]!;
    const atHub = (shipment.tracking_events as unknown[]).slice(6);
    const read = (window: Record<string, unknown> = {}) => parseMteXpress({ shipments: [{ ...shipment, status: 'at-hub', tracking_events: atHub, ...window }] }, number);
    expect(read()).toMatchObject({ current_stage: 'in_transit',
      expected_delivery_from: '2026-04-10T06:00:00Z', expected_delivery: '2026-04-10T15:00:00Z' });
    const ended = read({ shipment_estimated_delivery_from: '2026-04-09T06:00:00Z', shipment_estimated_delivery_to: '2026-04-09T15:00:00Z' });
    // The window stays on a shipment that waits for its recipient, who collects it when they like.
    const waiting = read({ status: 'ready-for-pickup', tracking_events: [{ parcel_id: 0, date: '2026-04-09T10:00:00Z', status: 'ready-for-pickup' }, ...atHub] });
    expect(waiting.current_stage).toBe('ready_for_pickup');
    for (const result of [ended, waiting]) {
      expect(result.expected_delivery).toBeNull();
      expect(result).not.toHaveProperty('expected_delivery_from');
    }
  });

  it('reads Ship Logic codes as Internet Express does, and leaves out the operational events the portal hides', () => {
    const shipment = found.shipments[0]!;
    const latest = { parcel_id: 0, date: '2026-04-10T12:00:00Z' };
    const rows = [{ ...latest, status: 'delivery-failed-attempt' }, { ...latest, date: '2026-04-10T12:30:00Z', status: 'on-hold-internal' },
      ...(shipment.tracking_events as unknown[])];
    const result = parseMteXpress({ shipments: [{ ...shipment, status: 'on-hold-internal', tracking_events: rows }] }, number);
    expect(result).toMatchObject({ current_stage: 'failed_attempt', last_status_text: 'Delivery failed attempt' });
    expect(result.events?.[0]).toMatchObject({ description: 'Delivery failed attempt', provider_code: 'delivery-failed-attempt', stage: 'failed_attempt' });
    expect(result.events).toHaveLength(11);
  });

  it('requires both the whole reference and the correct tenant', () => {
    expect(() => parseMteXpress(found, 'ZZZZZZZZZ')).toThrow();
    const other = { shipments: [{ ...found.shipments[0], provider_id: 9 }] };
    expect(() => parseMteXpress(other, number)).toThrow();
  });

  it('distinguishes the reference-bound negative from a generic 404', async () => {
    const track = (body: string) => adapter({ trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {},
      fetcher: async () => new Response(body, { status: 404 }) }).track({ number: 'ZZZZZZZZZ' });
    await expect(track('could not find shipment or parcel with reference ZZZZZZZZZ')).rejects.toMatchObject({ kind: 'not_found' });
    await expect(track('page not found')).rejects.toMatchObject({ kind: 'indeterminate' });
  });
});
