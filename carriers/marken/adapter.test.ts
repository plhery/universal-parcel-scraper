import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter } from './adapter.js';
import { parseTracking } from './parser.js';

const crossBorder = readFileSync(new URL('./fixtures/delivered-cross-border.html', import.meta.url), 'utf8');
const numeric = readFileSync(new URL('./fixtures/delivered-numeric.html', import.meta.url), 'utf8');
const recent = readFileSync(new URL('./fixtures/delivered-recent.html', import.meta.url), 'utf8');

it('reads a delivered job and dated customs scans from the published result', () => {
  const result = parseTracking(crossBorder, '620X42712895');
  expect(result).toMatchObject({
    status: 'delivered', current_stage: 'delivered', provider_code: 'Delivered',
    last_update: null, last_update_local: '2026-09-28T09:44:00', weight_kg: 18,
  });
  expect(result.events).toHaveLength(10);
  expect(result.events?.find(event => event.description === 'Submitted to customs on'))
    .toMatchObject({ local_time: '2026-09-24T08:33:00', stage: 'customs' });
  expect(result.events?.[0]).not.toHaveProperty('time');
});

it('keeps the scan order the carrier displayed across local clocks', () => {
  const result = parseTracking(recent, '620X43658402');
  expect(result.events).toHaveLength(8);
  expect(result.events?.slice(-3).map(event => event.description)).toEqual(['Delayed on', 'Collected on', 'Booked date']);
});

it('handles a numeric job, keeps who signed and drops a unitless weight', () => {
  const withSignature = numeric.replace('18:53 EDT</p>', '18:53 EDT signed by Example Recipient</p>');
  const result = parseTracking(withSignature, '12847572');
  expect(result).toMatchObject({ status: 'delivered', last_status_text: 'Delivered (signed by Example Recipient)',
    signed_by: 'Example Recipient', provider_code: 'Delivered', last_update_local: '2022-11-04T18:53:00' });
  expect(result.events?.find(event => event.description === 'Pickup Package')).toMatchObject({ stage: 'registered' });
  expect(result).not.toHaveProperty('weight_kg');
});

it('keeps a scan that names who signed and leaves out one that holds a PIN', () => {
  const worded = (words: string) => parseTracking(numeric.replace('<span class="block">Pickup Package</span>', `<span class="block">${words}</span>`), '12847572');
  expect(worded('Pickup Package, signed by Example Person').events?.find(event => event.provider_code === 'Pickup Package'))
    .toMatchObject({ description: 'Pickup Package, signed by Example Person', stage: 'registered' });
  expect(JSON.stringify(worded('Pickup Package, PIN 1234'))).not.toContain('1234');
});

const cell = (label: string, value: string) => `<dt>${label}</dt><dt>${value}</dd>`;
const withCells = (cells: string, html = recent) => html.replace('</dl>', `${cells}</dl>`);

it('names who signed from the box under the banner, once the job is delivered', () => {
  const signed = (html: string) => parseTracking(html.replace('<ul', '<div><p>Signed by: Example Recipient</p></div><ul'), '620X43658402');
  expect(signed(recent)).toMatchObject({ signed_by: 'Example Recipient', provider_code: 'Delivered', last_status_text: 'Delivered' });
  expect(viewerText(signed(recent))).not.toContain('Example Recipient');
  expect(signed(recent.replace('<p class="mb-0">Delivered</p>', '<p class="mb-0">Transport arrived on</p>'))).not.toHaveProperty('signed_by');
  expect(parseTracking(recent, '620X43658402')).not.toHaveProperty('signed_by');
  const customer = parseTracking(recent.replace('<ul', '<div><p>Signed by: Customer</p></div><ul'), '620X43658402');
  expect(normalizeCarrierResult(customer).signed_by).toBe('Recipient');
});

it("gives the destination's town and country", () => {
  const to = (value: string) => parseTracking(withCells(cell('Destination', value)), '620X43658402');
  expect(to('Sampletown, Roma<br>IT')).toMatchObject({ destination_country: 'IT', receiver_address: 'Sampletown, Roma' });
  expect(to('SAMPLETOWN, MA<br>02114, US')).toMatchObject({ destination_country: 'US', receiver_address: 'SAMPLETOWN, MA 02114' });
  expect(viewerText(to('Sampletown, Roma<br>IT'))).not.toContain('Sampletown');
  for (const value of ['', 'Sampletown, Roma', 'Sampletown<br>Unknown']) {
    expect(to(value)).not.toHaveProperty('destination_country');
    expect(to(value)).not.toHaveProperty('receiver_address');
  }
});

it('expects the scheduled delivery day until the job is delivered', () => {
  const moving = recent.replace('<p class="mb-0">Delivered</p>', '<p class="mb-0">Transport arrived on</p>');
  const due = (value: string, html = moving) => parseTracking(withCells(cell('Scheduled Delivery Date', value), html), '620X43658402');
  expect(due('2026 NOV 20 AT 12:00')).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-11-20' });
  expect(due('2026 NOV 20 AT 12:00', recent)).not.toHaveProperty('expected_delivery');
  for (const value of ['', 'TBC', '2026 NOV 18 AT 12:00']) expect(due(value)).not.toHaveProperty('expected_delivery');
});

it('does not attribute a response to a different shipment and recognizes explicit absence', () => {
  expect(() => parseTracking(recent, '620X42712895')).toThrow(IndeterminateError);
  expect(() => parseTracking(recent.replace(/>\s*620X43658402\s*</, '>620X42712895<'), '620X43658402'))
    .toThrow(IndeterminateError);
  expect(() => parseTracking('<title>Track your shipment</title>', '12847572')).toThrow(SchemaError);
  const missing = '<form><input id="jobNumber" name="jobNumber" value="12847572"></form><div class="mt-4">No shipment found.</div>';
  expect(() => parseTracking(missing, '12847572')).toThrow(NotFoundError);
});

it('requests the whole job without credentials and stops on a verification response', async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(recent))
    .mockResolvedValueOnce(new Response('<title>Verification required</title>', { status: 403 }));
  const instance = adapter({ fetcher, userAgent: 'Marken test agent', env: {}, recorder: NOOP_RECORDER,
    trawl: null, browserExecutablePath: null });
  await expect(instance.track({ number: ' 620x43658402 ' })).resolves.toMatchObject({ status: 'delivered' });
  const [url, options] = fetcher.mock.calls[0]!;
  expect(String(url)).toBe('https://www.marken.com/track-shipment?jobNumber=620X43658402');
  expect(options?.redirect).toBe('error');
  expect(options?.signal).toBeInstanceOf(AbortSignal);
  expect(new Headers(options?.headers).has('Authorization')).toBe(false);
  await expect(instance.track({ number: '620X43658402' })).rejects.toThrow(ChallengeError);
  await expect(instance.track({ number: 'invalid query' })).rejects.toThrow(InvalidInputError);
  expect(fetcher).toHaveBeenCalledTimes(2);
});
