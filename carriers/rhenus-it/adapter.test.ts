import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { directTrackingNumber } from '../../core/adapter/track.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter } from './adapter.js';
import { parseTracking } from './parser.js';

const number = '295983226-01';
const sample = readFileSync(new URL('./fixtures/sample.html', import.meta.url), 'utf8');
const unavailable = readFileSync(new URL('./fixtures/unavailable.html', import.meta.url), 'utf8');

describe('Rhenus Italia home-delivery tracking', () => {
  it('restores the public shipment separator after package input normalization', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(sample));
    const result = await adapter({ trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER, fetcher })
      .track({ number: directTrackingNumber('rhenus-it', number) }, {});
    expect(new URL(String(fetcher.mock.calls[0]?.[0])).searchParams.get('s')).toBe(number);
    // A host's own fetcher gets the dispatcher that leaves out the server's undersized DH suites.
    expect((fetcher.mock.calls[0]?.[1] as { dispatcher?: unknown } | undefined)?.dispatcher).toBeDefined();
    expect(result.current_stage).toBe('delivered');
    expect(result.events).toHaveLength(8);
    expect(result.events?.[0]).toMatchObject({ local_time: '2026-02-09T11:38:00', stage: 'delivered' });
    expect(result.events?.[2]?.stage).toBe('pending');
  });

  // The rows the page prints under the number, with an invented town, and its label of the booked appointment.
  const planned = (town: string, date: string, page = sample) => page.replace('<div id="cd-timeline"', `
    <div class="row"><span class="left">Mittente</span> <span class="left">Sample Origin (SO)</span></div>
    <div class="row"><span class="left">Dati di consegna</span> <span class="left">${town}</span></div>
    <label class="ui-outputlabel ui-widget trk-text"> (Data Prevista: ${date})</label><div id="cd-timeline"`);
  const without = (page: string, ...wordings: string[]) => wordings.reduce((html, wording) =>
    html.replace(new RegExp(`<div class="cd-timeline-block">(?:(?!cd-timeline-block)[\\s\\S])*?>${wording}</label>[\\s\\S]*?</div>\\s*</div>`), ''), page);

  it('reads the town the parcel goes to, not where it came from', () => {
    const result = parseTracking(planned('Sample Town (ST)', '09/02/2026 10-14'), number);
    expect(result.receiver_address).toBe('Sample Town (ST)');
    expect(JSON.stringify(result)).not.toContain('Sample Origin');
    expect(viewerText(result)).not.toContain('Sample Town');
    for (const town of ['', '-', '()']) expect(parseTracking(planned(town, ''), number)).not.toHaveProperty('receiver_address');
    expect(parseTracking(sample, number)).not.toHaveProperty('receiver_address');
  });

  it('tells the booked appointment until the parcel is delivered or refused', () => {
    const open = without(sample, 'Consegnata');
    expect(parseTracking(planned('', '09/02/2026 10-14', open), number)).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-02-09 10:00–14:00' });
    expect(parseTracking(planned('', '09/02/2026 9-13', open), number).expected_delivery).toBe('2026-02-09 09:00–13:00');
    expect(parseTracking(planned('', '09/02/2026', open), number).expected_delivery).toBe('2026-02-09');
    for (const [date, page] of [['09/02/2026 10-14', sample], ['08/02/2026 10-14', open], ['31/02/2026 10-14', open], ['', open],
      ['16/01/2026 10-14', without(open, 'In Consegna', 'Prenotato', 'Trasferita', 'In Viaggio')]] as const) {
      expect(parseTracking(planned('', date, page), number).expected_delivery).toBeNull();
    }
  });

  it('keeps an unavailable tracker distinct from an identity mismatch', () => {
    expect(() => parseTracking(sample, number.slice(0, -1))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseTracking(unavailable, number)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTracking('<title>Just a moment</title>', number)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });
});
