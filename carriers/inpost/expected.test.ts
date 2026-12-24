import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { INPOST_UK_SUMMARY, parseInpostUkExpectedDay } from './expected.js';

// Synthetic numbers and scans in the shapes the hub and InPost UK's summary answer.
const UK = `JJD${'0'.repeat(15)}7`;
const ECHO = UK.slice(1);
const summary = (edd: unknown, upiCode = ECHO) => ({ data: { parcel: { upiCode, edd } } });
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const created = { status: 'CRE.1001', statusTitle: 'Parcel created', datetime: '2026-05-01T08:00:00+01:00' };
const received = { status: 'MMD.1001', statusTitle: 'Parcel at our warehouse', datetime: '2026-05-02T09:00:00+01:00' };
const delivered = { status: 'EOL.1001', statusTitle: 'Delivered', datetime: '2026-05-03T12:10:00+01:00' };

function tracking(number: string, details: { status: string }[], answer: () => Response) {
  const hub = { trackingNumber: number, status: details[0]!.status, statusTitle: 'Sample', destination: { countryCode: 'GB' }, trackingDetails: details };
  const fetcher = vi.fn<typeof fetch>(async (url) => (String(url) === INPOST_UK_SUMMARY ? answer() : json(hub)));
  return { fetcher, instance: adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER }) };
}

describe('InPost UK expected day', () => {
  it('reads the UK calendar day bound to the whole number', () => {
    expect(parseInpostUkExpectedDay(summary('2026-12-30T00:00:00+00:00'), UK)).toBe('2026-12-30');
    // Midnight in the UK's summer, written on either clock.
    expect(parseInpostUkExpectedDay(summary('2026-07-10T00:00:00+01:00'), UK)).toBe('2026-07-10');
    expect(parseInpostUkExpectedDay(summary('2026-07-09T23:00:00Z'), UK)).toBe('2026-07-10');
    expect(parseInpostUkExpectedDay(summary('2026-12-30T00:00:00+00:00', UK), UK)).toBe('2026-12-30');
    for (const payload of [summary(null), summary('30 December'), summary('2026-13-40T00:00:00Z'), summary('2026-12-30T00:00:00+00:00', `JD${'0'.repeat(15)}8`),
      { data: { parcel: null } }, { errors: [] }, null]) expect(parseInpostUkExpectedDay(payload, UK), JSON.stringify(payload)).toBeUndefined();
  });

  it('adds the day to a parcel on its way, asking for the number and nothing about its recipient', async () => {
    const { fetcher, instance } = tracking(UK, [received, created], () => json(summary('2026-05-06T00:00:00+01:00')));
    expect(await instance.track({ number: UK })).toMatchObject({ current_stage: 'accepted', expected_delivery: '2026-05-06' });
    const [, request] = fetcher.mock.calls.find(([url]) => String(url) === INPOST_UK_SUMMARY)!;
    expect(JSON.parse(String(request?.body))).toEqual({ query: 'query parcel($upiCode: String!) { parcel(upiCode: $upiCode) { upiCode edd } }', variables: { upiCode: UK } });
  });

  it('keeps the hub\'s answer when the summary has no day or fails', async () => {
    for (const answer of [() => json(summary(null)), () => json({ message: 'Request blocked' }, 403), () => new Response('<html>'), () => { throw new TypeError('fetch failed'); }]) {
      const { instance } = tracking(UK, [received, created], answer);
      expect(await instance.track({ number: UK })).toMatchObject({ current_stage: 'accepted', expected_delivery: null });
    }
  });

  it('asks nothing for a delivered parcel, InPost\'s own numbers or recognition', async () => {
    const day = () => json(summary('2026-05-06T00:00:00+01:00'));
    const own = '6'.repeat(23) + '1';
    const done = tracking(UK, [delivered, received, created], day);
    await done.instance.track({ number: UK });
    const polish = tracking(own, [received, created], day);
    await polish.instance.track({ number: own });
    const recognized = tracking(UK, [received, created], day);
    await recognized.instance.recognize!(UK);
    for (const { fetcher } of [done, polish, recognized]) expect(fetcher.mock.calls.map(([url]) => String(url))).not.toContain(INPOST_UK_SUMMARY);
  });
});
