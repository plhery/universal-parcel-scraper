import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import type { NoHistoryError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { parseTracking } from './parser.js';
import { voyageStage } from './status.js';
import numbers from './numbers.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const voyage = fixture('voyage');
const number = numbers.records[0]!.number;
/** The page once the ship has left: its label for a departure that happened, in place of the estimate's. */
const sailed = voyage.replace('&quot;tdetd&quot;:&quot;ETD&quot;', '&quot;tdetd&quot;:&quot;TD&quot;');
const planned = [
  { local_time: '2026-12-23T02:00', description: 'Departure (VERTIKAL-27/2026)', location: 'Padang', stage: 'in_transit' },
  { local_time: '2026-12-25T08:00', description: 'Arrival (VERTIKAL-27/2026)', location: 'Jakarta', stage: 'in_transit' },
  { local_time: '2026-12-25T10:00', description: 'Berthing (VERTIKAL-27/2026)', location: 'Jakarta', stage: 'in_transit' },
];
const failure = (body: string, asked = number) => {
  try { parseTracking(body, asked); } catch (error) { return error as NoHistoryError; }
  throw new Error('The page was read');
};

it('reads the voyage after a guest form search for the container', async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(sailed));
  const tracker = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

  const result = await tracker.track({ number: number.toLowerCase() });
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    'https://myspil.com/Front/tracktrace', expect.objectContaining({ method: 'POST' }));
  expect(new URLSearchParams(fetcher.mock.calls[0]?.[1]?.body?.toString()).get('blorcont')).toBe(number);
  expect(result).toMatchObject({
    status: 'in_transit', last_status_text: 'Departure (VERTIKAL-27/2026)', last_update_local: '2026-12-23T02:00', expected_delivery: null,
  });
  expect(result.events).toEqual([{ ...planned[0], stage_source: 'carrier_map' }]);
  expect(result.planned_events).toEqual(planned.slice(1));
});

it('keeps a voyage of estimates as listed, with its port calls as planned steps', () => {
  expect(failure(voyage)).toMatchObject({ kind: 'indeterminate', reason: 'listed', plannedEvents: planned });
});

it('puts the newest port call first and reads the vessel out of its markup', () => {
  const arrived = sailed.replace('&quot;ETA&quot;', '&quot;ATA&quot;').replace('&quot;ETB&quot;', '&quot;ATB&quot;')
    .replace('25\\/12\\/2026 10:00', '25\\/12\\/2026 08:00').replace('&quot;VERTIKAL-27\\/2026&quot;', '&quot;&lt;b&gt;VERTIKAL&lt;\\/b&gt;&quot;');
  const result = parseTracking(arrived, number);
  expect(result.events!.map(event => event.description)).toEqual(['Berthing (VERTIKAL)', 'Arrival (VERTIKAL)', 'Departure (VERTIKAL)']);
  expect(result).not.toHaveProperty('planned_events');
});

it('distinguishes an exact empty result and rejects an unrelated container', () => {
  expect(failure(fixture('missing'), 'ABCU0000000')).toMatchObject({ kind: 'not_found' });
  expect(failure(voyage, 'ABCU0000000')).toMatchObject({ kind: 'indeterminate', message: 'SPIL answered for a different search' });
  expect(failure(voyage.replace('&quot;containerlist&quot;:&quot;SPNU2791153', '&quot;containerlist&quot;:&quot;ABCU0000000')))
    .toMatchObject({ kind: 'indeterminate', message: 'SPIL returned a voyage of a different container' });
});

it('reads its firewall’s refusal, which comes with HTTP 200, as a challenge', () => {
  expect(failure('<html><head><title>Request Rejected</title></head><body>The requested URL was rejected. Please consult with your administrator.<br><br>Your support ID is: 0</body></html>'))
    .toMatchObject({ kind: 'challenge' });
});

it('rejects a changed table, an unknown label and an invalid date', () => {
  for (const body of [
    voyage.replace('copyData(', 'copyRows('),
    voyage.replace('[{&quot;', '{&quot;'),
    voyage.replace('&quot;ETD&quot;', '&quot;Sample&quot;'),
    voyage.replaceAll('23\\/12\\/2026', '32\\/12\\/2026'),
  ]) expect(failure(body)).toMatchObject({ kind: 'schema' });
});

it('stages every port call it records', () => {
  for (const entry of statuses.entries) expect(voyageStage(entry.wording), entry.wording).toBe(entry.stage);
});
