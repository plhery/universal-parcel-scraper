import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { parseTrackingInput } from '../../core/detection/index.js';
import {
  ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError,
} from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter } from './adapter.js';
import { parseAccufratePage } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };

const page = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const XPO_PRO = '441651582';
const XPO_BOL = '379297';
const ESTES = '1840753494';
const ESTES_DASHED = '223-0578299';
const RL = 'I636324282';
// The synthetic number the not-found fixture was captured for.
const UNKNOWN = 'XYZ123';

type Reply = { body?: string; status?: number; location?: string };

function carrier(...replies: Reply[]) {
  const fetcher = vi.fn<typeof fetch>();
  for (const reply of replies) {
    fetcher.mockResolvedValueOnce(new Response(reply.body ?? null, {
      status: reply.status ?? 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', ...(reply.location ? { Location: reply.location } : {}) },
    }));
  }
  return { fetcher, accufrate: adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null }) };
}

/** The tracker's redirect for a number, to the same page with a token. */
const tokened = (number: string): Reply => ({ status: 302, location: `/common/TrackShipment.aspx?trackNo=${number}&token=639315803083850109` });

describe('accuFRATE guest tracking page', () => {
  it('reads the Travel History with its wall clocks, a day-alone delivery above that morning\'s run, and hands off to XPO', () => {
    const result = parseAccufratePage(page('xpo-pro.html'), XPO_PRO);
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', last_status_text: 'LTL - Delivered', last_update_local: '2016-06-28',
      weight_kg: 358.338, destination_country: 'US', delivery_carrier: 'xpo-ltl', delivery_tracking_number: XPO_PRO,
    });
    expect(result).not.toHaveProperty('expected_delivery');
    expect(result.events).toHaveLength(8);
    expect(result.events?.slice(0, 2)).toMatchObject([
      { local_time: '2016-06-28', description: 'LTL - Delivered', stage: 'delivered' },
      { local_time: '2016-06-28T09:23:00', description: 'LTL - Out for delivery', stage: 'out_for_delivery' },
    ]);
    expect(result.events?.at(-1)).toEqual({ local_time: '2016-06-22T17:07:00', description: 'LTL - At origin', stage: 'accepted', stage_source: 'carrier_map' });
    expect(result).toMatchObject({ receiver_name: 'Consignee Placeholder', receiver_address: 'ROSEBURG, OR. 97470' });
    expect(JSON.stringify(result)).not.toMatch(/JASPER|30143/);
    expect(viewerText(result)).not.toMatch(/Placeholder|ROSEBURG|97470/);
  });

  it('names no consignee and no town the page leaves empty', () => {
    const written = (id: string, text: string) => parseAccufratePage(page('xpo-pro.html')
      .replace(new RegExp(`(id="${id}"[^>]*>)[^<]*`), `$1${text}`), XPO_PRO);
    for (const empty of ['', ' ', '-', '0']) {
      expect(written('lblConsignee', empty)).not.toHaveProperty('receiver_name');
      expect(written('lblDestination', empty)).not.toHaveProperty('receiver_address');
    }
  });

  it('answers the BOL number with the same shipment and the PRO it hands off', () => {
    expect(parseAccufratePage(page('xpo-bol.html'), XPO_BOL)).toMatchObject({ delivery_carrier: 'xpo-ltl', delivery_tracking_number: XPO_PRO, events: expect.any(Array) });
  });

  it('hands off to Estes, by a PRO printed with its dash or without', () => {
    const plain = parseAccufratePage(page('estes.html'), ESTES);
    expect(plain).toMatchObject({ status: 'delivered', delivery_carrier: 'estes', delivery_tracking_number: ESTES });
    expect(plain.events).toHaveLength(4);
    expect(plain.events?.find((event) => event.description === 'LTL - At SALT LAKE CITY, UT')).toMatchObject({ location: 'SALT LAKE CITY, UT', stage: 'in_transit' });
    expect(plain.events?.find((event) => event.description?.startsWith('LTL - En route to '))).not.toHaveProperty('location');
    expect(parseAccufratePage(page('estes-dashed.html'), '2230578299')).toMatchObject({ delivery_carrier: 'estes', delivery_tracking_number: '2230578299' });
  });

  it('keeps steps dated by their day alone as days, and hands off to R+L Carriers by the name "R & L"', () => {
    const result = parseAccufratePage(page('rl.html'), RL);
    expect(result).toMatchObject({ status: 'delivered', last_update_local: '2015-06-23', delivery_carrier: 'rl-carriers', delivery_tracking_number: RL });
    expect(result.events?.map((event) => event.local_time)).toEqual(['2015-06-23', '2015-06-23', '2015-06-23']);
    expect(result.events?.[1]).toMatchObject({ description: 'LTL - Out for delivery in JACKSONVILLE, FL', location: 'JACKSONVILLE, FL', stage: 'out_for_delivery' });
  });

  it('proposes the LTL carrier\'s own tracker for its PRO', () => {
    for (const [fixture, number, partner, pro] of [
      ['xpo-bol.html', XPO_BOL, 'xpo-ltl', XPO_PRO], ['estes.html', ESTES, 'estes', ESTES], ['estes-dashed.html', '2230578299', 'estes', '2230578299'],
      ['rl.html', RL, 'rl-carriers', RL],
    ] as const) {
      expect(deliveryHandoff('accufrate', number, parseAccufratePage(page(fixture), number)), fixture).toMatchObject({ carrier: partner, number: pro, basis: 'partner' });
    }
  });

  it('hands off only to an LTL carrier the catalog tracks', () => {
    const named = (name: string) => page('xpo-pro.html').replace(/(<span\b[^>]*\bid="lblCarrier"[^>]*>)[^<]*/, `$1${name}`);
    expect(parseAccufratePage(named('Saia'), XPO_PRO)).toMatchObject({ delivery_carrier: 'saia', delivery_tracking_number: XPO_PRO });
    expect(parseAccufratePage(named('Some Regional Freight'), XPO_PRO)).not.toHaveProperty('delivery_carrier');
    expect(parseAccufratePage(named('DHL'), XPO_PRO)).not.toHaveProperty('delivery_carrier');
  });

  it('tells an unknown number, another number, another shipment, a browser check and a changed page apart', () => {
    expect(() => parseAccufratePage(page('not-found.html'), UNKNOWN)).toThrow(NotFoundError);
    expect(() => parseAccufratePage(page('xpo-pro.html'), '441651583')).toThrow(/another number/);
    const relabelled = page('xpo-pro.html').replace(`trackNo=${XPO_PRO}&amp;`, 'trackNo=441651583&amp;');
    expect(() => parseAccufratePage(relabelled, '441651583')).toThrow(IndeterminateError);
    expect(() => parseAccufratePage(relabelled, '441651583')).toThrow(/another shipment/);
    expect(() => parseAccufratePage('<html><head><title>Just a moment...</title></head><body><div class="cf-turnstile"></div></body></html>', UNKNOWN))
      .toThrow(ChallengeError);
    const otherNotice = page('not-found.html').replace('This tracking number cannot be found', 'The tracking service is unavailable');
    expect(() => parseAccufratePage(otherNotice, UNKNOWN)).toThrow(SchemaError);
    expect(() => parseAccufratePage('<html><body>Server Error in \'/\' Application.</body></html>', UNKNOWN)).toThrow(SchemaError);
    expect(() => parseAccufratePage(page('rl.html').replace(/12:00 AM/, '25:00 AM'), RL)).toThrow(SchemaError);
  });

  it('reports a shipment listed without a Travel History, with its hand-off', () => {
    const empty = page('rl.html').replace(/<tbody>[\s\S]*?<\/tbody>/, '<tbody><tr class="rgNoRecords"><td colspan="4"><div>No records to display.</div></td></tr></tbody>');
    expect(() => parseAccufratePage(empty, RL)).toThrow(NoHistoryError);
    try {
      parseAccufratePage(empty, RL);
    } catch (error) {
      expect(error).toMatchObject({ reason: 'listed', deliveryCarrier: 'rl-carriers', deliveryTrackingNumber: RL });
    }
  });

  it('follows the tracker\'s redirect to its tokened page for the same number', async () => {
    const { fetcher, accufrate } = carrier(tokened(XPO_PRO), { body: page('xpo-pro.html') });
    await expect(accufrate.track({ number: ` ${XPO_PRO} ` })).resolves.toMatchObject({ current_stage: 'delivered', delivery_carrier: 'xpo-ltl' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [first, second] = fetcher.mock.calls as [Parameters<typeof fetch>, Parameters<typeof fetch>];
    expect(String(first[0])).toBe(`https://app.accufrate.com/common/trackShipment.aspx?trackNo=${XPO_PRO}`);
    expect(String(second[0])).toBe(`https://app.accufrate.com/common/TrackShipment.aspx?trackNo=${XPO_PRO}&token=639315803083850109`);
    expect(first[1]?.redirect).toBe('manual');
    expect(second[1]?.redirect).toBe('manual');
  });

  it('asks for an Estes PRO without its dash and accepts the answer', async () => {
    const { fetcher, accufrate } = carrier(tokened('2230578299'), { body: page('estes-dashed.html') });
    await expect(accufrate.track({ number: ESTES_DASHED })).resolves.toMatchObject({ delivery_carrier: 'estes', delivery_tracking_number: '2230578299' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://app.accufrate.com/common/trackShipment.aspx?trackNo=2230578299');
  });

  it('keeps an unknown number, a moved route and a refusal distinct', async () => {
    await expect(carrier(tokened(UNKNOWN), { body: page('not-found.html') }).accufrate.track({ number: UNKNOWN })).rejects.toThrow(NotFoundError);
    const elsewhere = carrier({ status: 302, location: 'https://www.accufrate.com/tracking' });
    await expect(elsewhere.accufrate.track({ number: XPO_PRO })).rejects.toThrow(TransportError);
    expect(elsewhere.fetcher).toHaveBeenCalledTimes(1);
    await expect(carrier({ status: 302, location: '/common/TrackShipment.aspx?trackNo=441651583&token=1' }).accufrate.track({ number: XPO_PRO }))
      .rejects.toThrow(TransportError);
    await expect(carrier(tokened(XPO_PRO), tokened(XPO_PRO)).accufrate.track({ number: XPO_PRO })).rejects.toThrow(/again/);
    await expect(carrier({ status: 404, body: 'Not Found' }).accufrate.track({ number: XPO_PRO })).rejects.toMatchObject({ kind: 'transport' });
    await expect(carrier(tokened(XPO_PRO), { status: 410, body: 'Gone' }).accufrate.track({ number: XPO_PRO })).rejects.toMatchObject({ kind: 'transport' });
    await expect(carrier({ status: 429, body: 'Too Many Requests' }).accufrate.track({ number: XPO_PRO })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(carrier({ status: 403, body: 'Forbidden' }).accufrate.track({ number: XPO_PRO })).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('rejects what is not a tracking number before asking', async () => {
    const unasked = carrier();
    for (const number of ['', 'AB1', '<script>', 'X'.repeat(31)]) {
      await expect(unasked.accufrate.track({ number })).rejects.toThrow(InvalidInputError);
    }
    expect(unasked.fetcher).not.toHaveBeenCalled();
  });

  it('is not asked about bare BOL or PRO numbers, and takes its own tracking links', () => {
    for (const number of [XPO_PRO, XPO_BOL, ESTES, RL]) expect(recognitionAskedCarriers(number)).not.toContain('accufrate');
    expect(parseTrackingInput(`https://app.accufrate.com/common/trackShipment.aspx?trackNo=${XPO_PRO}`))
      .toMatchObject({ trackingNumber: XPO_PRO, carrier: 'accufrate', source: 'link' });
    expect(parseTrackingInput(`https://app.accufrate.com/common/TrackShipment.aspx?trackNo=${RL}&token=639315803327593309`))
      .toMatchObject({ trackingNumber: RL, carrier: 'accufrate', source: 'link' });
  });

  it('maps every recorded wording', () => {
    for (const entry of statuses.entries) {
      const wording = entry.wording.replace('{place}', 'SALT LAKE CITY, UT');
      expect(statusMapAnswer({ carrier: 'accufrate', description: wording }), wording).toMatchObject({ stage: entry.stage });
    }
  });
});
