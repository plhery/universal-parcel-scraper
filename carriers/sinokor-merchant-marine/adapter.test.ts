import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { assertKnownBooking, parseTracking } from './parser.js';
import numbers from './numbers.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const number = numbers.records[0]!.number;
const history = fixture('waybill.html');

it('checks the bill through the site and reads its dated tracking table', async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockImplementationOnce(async () => new Response(fixture('known.json')))
    .mockImplementationOnce(async () => new Response(history));
  const tracker = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

  const result = await tracker.track({ number: number.toLowerCase() });
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    `https://ebiz.sinokor.co.kr/Home/chkExistsBooking?bkno=${number}`,
    `https://ebiz.sinokor.co.kr/Tracking?blno=${number}`,
  ]);
  expect(result).toMatchObject({
    status: 'delivered', last_status_text: 'Return (1/1)', last_update_local: '2019-04-15T12:00',
  });
  expect(result.events).toHaveLength(7);
  expect(result.events?.filter(event => event.description === 'Return (1/1)').map(event => event.stage)).toEqual(['delivered', 'accepted']);
  // A bill's containers come back one by one: the cargo is delivered with the last.
  expect(parseTracking(history.replaceAll('Return (1/1)', 'Return (1/2)'), number)).toMatchObject({ status: 'in_transit' });
  expect(result.events?.[2]).toMatchObject({ location: 'CAT LAI', description: 'Arrival', stage: 'in_transit' });
});

it('keeps scheduled milestones out of the scans and refuses missing or mismatched waybills', () => {
  const result = parseTracking(history.replace('<td>Departure</td>', '<td>Departure (Scheduled)</td>'), number);
  expect(result.events).toHaveLength(6);
  expect(result.events?.some(event => event.description?.includes('Departure'))).toBe(false);
  // A schedule the newest movement has passed is no plan any more, and a row without its clock is none.
  expect(result).not.toHaveProperty('planned_events');
  const ahead = parseTracking(history.replace('</tbody>', '<tr><td>Arrival (Scheduled)</td><td>SAMPLE VOYAGER / 0001N</td><td>SAMPLE PORT</td><td>2019-04-20 SAT 08:00</td></tr>'
    + '<tr><td>Departure (Scheduled)</td><td></td><td></td><td></td></tr><tr><td>Berthing (Scheduled)</td><td></td><td></td><td>To be confirmed</td></tr></tbody>'), number);
  expect(ahead.planned_events).toEqual([{ local_time: '2019-04-20T08:00', description: 'Arrival (Scheduled)', location: 'SAMPLE PORT' }]);
  expect(ahead).toMatchObject({ status: 'delivered', last_status_text: 'Return (1/1)' });
  expect(() => assertKnownBooking(fixture('missing.json'))).toThrow(expect.objectContaining({ kind: 'not_found' }));
  expect(() => parseTracking(history.replace(`<td>${number}</td>`, '<td>SNKO000000000000</td>'), number))
    .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
});
