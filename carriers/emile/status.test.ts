import { describe, expect, it, vi } from 'vitest';
import { createTracker } from '../../facade/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };
import { scanTemplate } from '../../core/status/templates.js';
import { emileStage, statusMap } from './status.js';

const number = 'EM000000000001CA';

/** Emile's answer whose milestones are `labels`, newest first. */
async function track(labels: readonly string[]) {
  const scans = labels.map((label, index) => `<track><date>2026-01-0${9 - index} 12:00:00</date><time_zone>GMT-05:00</time_zone>`
    + `<status_desc>${label}</status_desc></track>`).reverse();
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(
    `<root><status>0</status><tracks barcode="${number}" recipient_country="CA">${scans.join('')}</tracks></root>`));
  return (await createTracker({ providers: [], fetcher }).track({ number, carrier: 'emile' })).result;
}

describe('Emile status vocabulary', () => {
  it('stages every recorded status text in any case', () => {
    for (const entry of statuses.entries) {
      const stage = entry.stage ?? 'pending';
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(stage);
      const relayed = entry.wording.charAt(0) + entry.wording.slice(1).toLowerCase();
      expect(emileStage(relayed), relayed).toBe(stage);
    }
    expect(emileStage('ORDER SORTED AT THE HUB')).toBeUndefined();
  });

  it('keeps a parcel handed over or picked up after customs in transit', async () => {
    const result = await track(['PICKED UP', 'HANDED OVER', 'CUSTOMS RELEASED', 'CBSA HAS PUT THE FOLLOWING SHIPMENTS ON HOLD']);
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.events.map((event) => [event.description, event.stage, event.stage_source])).toEqual([
      ['PICKED UP', 'in_transit', 'carrier_map'],
      ['HANDED OVER', 'in_transit', 'carrier_map'],
      ['CUSTOMS RELEASED', 'in_transit', 'carrier_map'],
      ['CBSA HAS PUT THE FOLLOWING SHIPMENTS ON HOLD', 'customs', 'carrier_map'],
    ]);
  });

  it('keeps the stage before a clearance only forecast', async () => {
    const result = await track(['CUSTOMS CLEARANCE FORECAST', 'PICKED UP']);
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.events.map((event) => [event.description, event.stage])).toEqual([['CUSTOMS CLEARANCE FORECAST', 'pending'], ['PICKED UP', 'in_transit']]);
  });

  it('reads a new delivery round, a destroyed parcel and a notice to the sender as Emile files them', async () => {
    expect(await track(['RE-DELIVERY ATTEMPT', 'OUT FOR DELIVERY'])).toMatchObject({ current_stage: 'out_for_delivery' });
    expect(await track(['ORDER DESTROYED', 'ARRIVE TRANSITHUB'])).toMatchObject({ current_stage: 'exception' });
    expect(await track(['EXCEPTION NOTIFIED TO SENDER', 'ARRIVE TRANSITHUB'])).toMatchObject({ current_stage: 'exception' });
    expect(await track(['Task assigned', 'Waybill generated'])).toMatchObject({
      current_stage: 'in_transit', events: [{ description: 'Delivery task assigned' }, { description: 'Waybill generated', stage: 'registered' }],
    });
    const delivered = await track(['DELIVERED', 'OUT FOR DELIVERY']);
    expect(delivered.events[0]).toMatchObject({ description: 'DELIVERED', stage: 'delivered', stage_source: 'carrier_map' });
  });

  it('reads a visit that found the door closed as a failed attempt, and any other delivery exception as an exception', () => {
    for (const label of ['DELIVERY EXCEPTION (Exampleville; APARTMENT ENTRY FAILED)', 'DELIVERY EXCEPTION (Exampleville; BUSINESS CLOSED)',
      'DELIVERY EXCEPTION (BUSINESS CLOSED)', 'DELIVERY EXCEPTION (Exampleville; Meuble fermé)']) {
      expect(emileStage(label), label).toBe('failed_attempt');
      expect(scanTemplate('emile', { providerCode: null, description: label, stage: 'failed_attempt' })?.id, label).toBe('delivery_failed');
    }
    expect(scanTemplate('emile', { providerCode: '60', description: 'DELIVERY EXCEPTION', stage: 'exception' })?.id).toBe('delivery_problem');
    expect(scanTemplate('emile', { providerCode: '69', description: 'DELIVERY MAY BE DELAYED DUE (processing)', stage: 'in_transit' })?.id).toBe('delivery_may_be_delayed');
    for (const label of ['DELIVERY EXCEPTION', 'DELIVERY EXCEPTION (Exampleville)', 'DELIVERY EXCEPTION (Exampleville; SAMPLE REMARK)']) {
      expect(emileStage(label), label).toBe('exception');
    }
  });

  it('reads a return as finished, without rewording the scans after it', async () => {
    const result = await track(['DELIVERED', 'OUT FOR DELIVERY', 'RETURNED TO SENDER', 'DELIVERY EXCEPTION']);
    expect(result).toMatchObject({ current_stage: 'delivered' });
    expect(result.events.map((event) => [event.description, event.stage, event.provider_leg])).toEqual([
      ['DELIVERED', 'delivered', undefined],
      ['OUT FOR DELIVERY', 'out_for_delivery', undefined],
      ['RETURNED TO SENDER', 'returned', undefined],
      ['DELIVERY EXCEPTION', 'exception', undefined],
    ]);
  });

  it('lets a fee, a reminder or a wait for pickup leave the parcel at the stage it had', async () => {
    for (const status of ['WAITING FOR PICKUP', 'EMAIL REMINDER SENT / FAILED', 'WEIGHT_MISMATCH_FEE']) {
      const result = await track([status, 'OUT FOR DELIVERY']);
      expect(result, status).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: status });
      expect(result.events[0], status).toMatchObject({ description: status, stage: 'pending', stage_source: 'carrier_map' });
    }
  });
});
