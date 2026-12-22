import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createTracker } from '../../facade/index.js';
import { ApgEcommerceTracker } from './adapter.js';

const NUMBER = '99000005670437';
const OTHER = '99000005670438';
// The public sample's reply, delivered in Croatia (numbers.json).
const SAMPLE = '05113004871574';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

function page(stack: string) {
  return `<title>Tracking page &#8211; APG Ecommerce Solutions</title>
    <div class="apg-track apg-track-results"><div class="apg-track-bar"><form class="apg-track-mini">
      <input type="text" name="tracks" placeholder="Track another reference…"></form></div>
      <div class="apg-track-stack">${stack}</div></div>`;
}

function row(stamp: string, event: string, country = 'HR') {
  return `<div class="apg-track-tl-item"><div class="apg-track-dot"></div><div class="apg-track-tl-body">
    <h3>${event}</h3><p>${country}</p><time>${stamp}</time></div></div>`;
}

function history(rows: string, number = NUMBER, { count = '', box = '' } = {}) {
  return page(`<article class="apg-track-result"><div class="apg-track-status"><div class="apg-track-status-main"><div>
      <p class="apg-track-kicker">Tracking reference</p><h1> ${number} <span class="apg-track-chip"><i></i>In transit</span></h1></div></div>
      ${box}</div>
    <section class="apg-track-history"><div class="apg-track-history-head"><span class="apg-track-count">${count}</span></div>
      <div class="apg-track-tl">${rows}</div></section>
    <aside class="apg-track-local"><h3>Track your parcel locally.</h3><p>Your parcel is now with the local carrier in HR.</p></aside>
  </article>`);
}

function notice(heading: string, number?: string) {
  return page(`<div class="apg-track-error"><h1>${heading}</h1>${number === undefined ? ''
    : `<p>No tracking information matches <span class="apg-track-ref">${number}</span> at the moment.</p>`}</div>`);
}

const trackerFor = (markup: string, status = 200) => new ApgEcommerceTracker({
  fetcher: vi.fn<typeof fetch>().mockResolvedValue(new Response(markup, { status })),
});

describe('APG eCommerce guest tracker', () => {
  it('reads the result page\'s timeline for the whole reference on its explicit GMT clock', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(fixture('delivered.html')));
    const result = await new ApgEcommerceTracker({ fetcher }).fetch(SAMPLE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: '2026-09-01T07:01:00Z', expected_delivery: null });
    expect(result.events!.slice(0, 4)).toEqual([
      { description: 'Delivered', time: '2026-09-01T07:01:00Z', location: 'HR', stage: 'delivered', stage_source: 'carrier_map' },
      { description: 'Delivered', time: '2026-09-01T06:52:00Z', location: 'HR', stage: 'delivered', stage_source: 'carrier_map' },
      { description: 'Delivered', time: '2026-09-01T06:51:00Z', location: 'HR', stage: 'delivered', stage_source: 'carrier_map' },
      { description: 'Out for Delivery', time: '2026-09-01T04:28:00Z', location: 'HR', stage: 'out_for_delivery', stage_source: 'carrier_map' },
    ]);
    expect(result.events).toHaveLength(21);
    expect(result.events!.at(-1)).toMatchObject({ description: 'Parcel Processed', time: '2026-08-20T20:50:00Z', location: 'GB', stage: 'in_transit' });
    expect(result.events!.every((event) => event.stage)).toBe(true);
    // The delivery's own clock in the box beside the status is no estimate, and the timeline is whole.
    expect(result).not.toHaveProperty('unread_estimates');
    expect(result).not.toHaveProperty('history_truncated');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]?.[0]).toBe(`https://apgecommerce.com/track-result/?track_sequenceNo=${SAMPLE}`);
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal) });
  });

  it('collapses a repeated scan and reads nothing from the local-carrier box', async () => {
    const delivered = row('01/09/26 · 07:01 GMT', 'Delivered');
    const result = await trackerFor(history(delivered + delivered + row('31/08/26 · 06:04 GMT', 'Out for Delivery')
      + row('20/08/26 · 20:50 GMT', 'Parcel Processed', 'GB'))).fetch(NUMBER);
    expect(result.events!.map((event) => [event.description, event.time, event.location])).toEqual([
      ['Delivered', '2026-09-01T07:01:00Z', 'HR'],
      ['Out for Delivery', '2026-08-31T06:04:00Z', 'HR'],
      ['Parcel Processed', '2026-08-20T20:50:00Z', 'GB'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/local carrier|In transit/);
  });

  it('distinguishes a bound negative from a failed answer, a blank result and a different reference', async () => {
    await expect(trackerFor(notice('We couldn\'t find that reference', NUMBER)).fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(trackerFor(notice('We couldn\'t find that reference', OTHER)).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    await expect(trackerFor(notice('Something went wrong. Please try again')).fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(trackerFor(notice('Under maintenance')).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    await expect(trackerFor(history(row('01/09/26 · 07:01 GMT', 'Delivered'), OTHER)).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    await expect(trackerFor(history('')).fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(trackerFor(page('')).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
  });

  it('keeps an attempted return distinct from final delivery', async () => {
    const result = await trackerFor(history(
      row('01/09/26 · 07:01 GMT', 'Parcel In Transit back to Sender')
      + row('31/08/26 · 07:24 GMT', 'Attempted Delivery'),
    )).fetch(NUMBER);
    expect(result).toMatchObject({ current_stage: 'exception', events: [{ stage: 'exception' }, { stage: 'failed_attempt' }] });
  });

  it('keeps where a parcel was left and who signed for it', async () => {
    const result = await trackerFor(history(
      row('02/09/26 · 09:00 GMT', 'Left at door 12B')
      + row('01/09/26 · 08:00 GMT', 'Signed by A Neighbour')
      + row('31/08/26 · 06:04 GMT', 'Out for Delivery'),
    )).fetch(NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', signed_by: 'A Neighbour', last_status_text: 'Left at door 12B', events: [
      { description: 'Left at door 12B' },
      { description: 'Signed by A Neighbour', stage: 'delivered', stage_source: 'carrier_map' },
      { description: 'Out for Delivery', stage: 'out_for_delivery' },
    ] });
    expect(result).not.toHaveProperty('history_truncated');
    // Other words without a stage stay unread, even after a delivery.
    const unread = await trackerFor(history(
      row('02/09/26 · 09:00 GMT', 'Example new wording') + row('01/09/26 · 08:00 GMT', 'Delivered'),
    )).fetch(NUMBER);
    expect(unread).toMatchObject({ status: 'unknown', last_status_text: 'Example new wording' });
  });

  it('leaves out only a scan with a code, a link or an address, and marks the history incomplete', async () => {
    const result = await trackerFor(history(
      row('02/09/26 · 09:00 GMT', 'Collect with PIN 1234')
      + row('01/09/26 · 08:00 GMT', 'Write to help@example.com')
      + row('01/09/26 · 07:01 GMT', 'Delivered', 'Croatia')
      + row('31/08/26 · 06:04 GMT', 'Out for Delivery'),
    )).fetch(NUMBER);
    expect(result).toMatchObject({ current_stage: 'delivered', last_status_text: 'Delivered', history_truncated: true, events: [
      { description: 'Delivered', time: '2026-09-01T07:01:00Z', stage: 'delivered' },
      { description: 'Out for Delivery', time: '2026-08-31T06:04:00Z', location: 'HR' },
    ] });
    expect(result.events).toHaveLength(2);
    expect(result.events?.[0]).not.toHaveProperty('location');
    expect(JSON.stringify(result)).not.toMatch(/1234|example\.com|Croatia/);
    const whole = await trackerFor(history(row('01/09/26 · 07:01 GMT', 'Delivered'), NUMBER, { count: '1 event' })).fetch(NUMBER);
    expect(whole).not.toHaveProperty('history_truncated');
  });

  it('marks a timeline shorter than its count incomplete, and names a box beside the status that is not the delivery', async () => {
    const box = '<div class="apg-track-eta"><span>Estimated delivery</span><strong>05 Sep</strong></div>';
    const result = await trackerFor(history(row('31/08/26 · 06:04 GMT', 'Out for Delivery'), NUMBER, { count: '3 events', box })).fetch(NUMBER);
    expect(result).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: null, history_truncated: true,
      unread_estimates: ['apg-track-eta'], unread_estimate_values: { 'apg-track-eta': 'Estimated delivery 05 Sep' } });
  });

  it.each([
    row('31/02/26 · 07:01 GMT', 'Delivered'),
    row('01/09/26 · 07:01', 'Delivered'),
    row('01/09/26 07:01 GMT', 'Delivered'),
    row('01/09/26 · 07:01 GMT', 'Collect with PIN 1234'),
    '<div class="apg-track-tl-item"><div class="apg-track-tl-body"><h3>Delivered</h3></div></div>',
  ])('rejects changed scan data', async markup => {
    await expect(trackerFor(history(markup)).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
  });

  it('does not report a blocked or unavailable page as a missing parcel', async () => {
    await expect(trackerFor('<title>Just a moment</title>').fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(trackerFor('Refused', 403).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge', status: 403 });
    await expect(trackerFor('This route is unavailable', 404).fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport', status: 404 });
  });

  it('keeps partner references with fallback and does no I/O once cancelled', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const tracker = new ApgEcommerceTracker({ fetcher });
    await expect(tracker.fetch('AB123456789CD')).rejects.toMatchObject({ kind: 'indeterminate', reason: 'unsupported_reference' });
    await expect(tracker.fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('serves an explicitly selected APG shipment through the registry', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(history(row('01/09/26 · 07:01 GMT', 'Delivered'))));
    const tracker = createTracker({ fetcher, providers: [] });
    const answer = await tracker.track({ number: NUMBER, carrier: 'apg-ecommerce' });
    expect(answer).toMatchObject({
      carrier: 'apg-ecommerce', source: 'apg-ecommerce', result: { current_stage: 'delivered' },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
