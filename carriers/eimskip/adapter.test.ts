import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { parseTracking } from './parser.js';
import numbers from './numbers.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const discharge = fixture('discharged');
const number = numbers.records[0]!.number;
const shipment = number.slice(4);

it('submits the Eimskip number and keeps the dated shipment milestones', async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(discharge));
  const tracker = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

  const result = await tracker.track({ number });
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    `https://www.eimskip.com/find-shipment/?id=${shipment}`, expect.any(Object));
  expect(result).toMatchObject({
    status: 'in_transit', last_status_text: 'Discharged from vessel', last_update_local: '2026-10-23T11:49',
  });
  expect(result.events?.map(({ description, stage }) => [description, stage])).toEqual([
    ['Discharged from vessel', 'in_transit'],
    ['Vessel arrived', 'in_transit'],
    ['Vessel departed', 'in_transit'],
    ['Booked', 'registered'],
  ]);
});

it('reads a delivery the timeline ticks off without a date', () => {
  const ticked = (html: string, title: string) => html.replace(
    new RegExp(`shipment-search__route-item (  (?:shipment-search__route-item--last)?">(?:(?!route-item-title)[\\s\\S])*route-item-title body5">\\s*${title}\\b)`),
    'shipment-search__route-item shipment-search__route-item--done $1');
  const ready = ticked(discharge, 'Ready for delivery');
  expect(parseTracking(ready, shipment)).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Ready for delivery' });
  const delivered = parseTracking(ticked(ready, 'Delivered'), shipment);
  expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered' });
  expect(delivered).not.toHaveProperty('last_update_local');
  expect(delivered.events?.map(({ description, local_time }) => [description, local_time])).toEqual([
    ['Delivered', undefined],
    ['Ready for delivery', undefined],
    ['Discharged from vessel', '2026-10-23T11:49'],
    ['Vessel arrived', '2026-10-21T16:15'],
    ['Vessel departed', '2026-10-13T22:00'],
    ['Booked', '2026-10-01'],
  ]);
});

it('names the country of the destination, and no day for the vessel at its port', () => {
  const result = parseTracking(discharge, shipment);
  expect(result.destination_country).toBe('US');
  expect(result.expected_delivery ?? null).toBeNull();
  for (const code of ['', 'USPW', 'QQPWM']) {
    expect(parseTracking(discharge.replace('>USPWM<', `>${code}<`), shipment).destination_country, code).toBeUndefined();
  }
});

it('distinguishes empty, unrelated and malformed results', () => {
  expect(() => parseTracking(fixture('missing'), 'L00000000')).toThrow(expect.objectContaining({ kind: 'not_found' }));
  expect(() => parseTracking(discharge, 'L00000000')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  expect(() => parseTracking(discharge.replace('23.10.2026', '32.10.2026'), shipment)).toThrow(expect.objectContaining({ kind: 'schema' }));
});
