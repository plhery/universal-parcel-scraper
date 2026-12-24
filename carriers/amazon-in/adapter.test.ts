import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { requiresAmazonAccount } from '../../core/catalog/amazon.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { parcelTrackingLinks } from '../../core/catalog/parcel.js';
import { recognitionAskedCarriers, recognitionCandidates } from '../../core/catalog/recognition.js';
import { CHECKSUMS } from '../../core/detection/checksums.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter, AmazonIndiaTracker, normalizeAmazonIndiaTrackingNumber } from './adapter.js';

const { records } = JSON.parse(readFileSync(new URL('./numbers.json', import.meta.url), 'utf8')) as { records: { number: string; evidence: string }[] };
/** The parcel of a public review, whose reply is the fixture. */
const RETURNED = records.find((record) => record.evidence === 'public_shipment_report')!.number;
const MADE_UP = records.find((record) => record.evidence === 'synthetic')!.number;

type Payload = Record<string, unknown>;
const returned = (): Payload => JSON.parse(readFileSync(new URL('./fixtures/returned.json', import.meta.url), 'utf8')) as Payload;
const notFound = (): Payload => JSON.parse(readFileSync(new URL('../amazon-shipping/fixtures/not-found.json', import.meta.url), 'utf8')) as Payload;
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
const answering = (body: unknown) => vi.fn<typeof fetch>().mockImplementation(async () => json(body));
const carrier = (fetcher: typeof fetch) => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null, fetcher });

/** The public parcel while it was still on its way, its promise at the given moment. */
function underWay(expectedDeliveryDate: string): Payload {
  const payload = returned();
  const history = JSON.parse(String(payload.eventHistory)) as { eventHistory: Payload[] };
  history.eventHistory = history.eventHistory.slice(0, 7);
  return {
    ...payload,
    progressTracker: JSON.stringify({ trackerSource: 'SWA', expectedDeliveryDate, summary: { status: 'InTransit', metadata: { trackingStatus: { stringValue: 'IN_TRANSIT' } } } }),
    eventHistory: JSON.stringify(history),
  };
}

describe('Amazon India tracking', () => {
  it("asks Amazon's Indian tracker and reads a parcel that went back to its seller", async () => {
    const fetcher = answering(returned());
    const result = await new AmazonIndiaTracker({ fetcher }).fetch(` ${RETURNED.slice(0, 4)} ${RETURNED.slice(4)} `);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`https://track.amazon.in/api/tracker/${RETURNED}`);
    expect(init).toMatchObject({ headers: expect.objectContaining({ Referer: `https://track.amazon.in/tracking/${RETURNED}` }) });

    expect(result).toMatchObject({ current_stage: 'returned', last_status_text: 'Returned to sender', last_update: '2026-12-13T05:51:44Z',
      expected_delivery: null, timezone: 'Asia/Kolkata' });
    expect(result).not.toHaveProperty('delivered_at');
    expect(result.events?.at(-1)).toMatchObject({ time: '2026-11-30T14:51:13Z', stage: 'registered', provider_code: 'CreationConfirmed' });
    expect(result.events?.at(-2)).toMatchObject({ time: '2026-12-01T08:36:17Z', stage: 'accepted' });
    // The round and the delivery after the parcel turned back are its way to the seller.
    expect(result.events?.find((event) => event.provider_code === 'OutForDelivery')).toMatchObject({ stage: 'exception', return_state: 'under_way' });
    expect(result.events?.filter((event) => event.stage === 'delivered')).toEqual([]);
  });

  it("gives a promise's day on India's clock", async () => {
    const day = async (promise: string) => (await new AmazonIndiaTracker({ fetcher: answering(underWay(promise)) }).fetch(RETURNED)).expected_delivery;
    // 23:59 and 00:01 in India.
    expect(await day('Dec 8, 2026, 6:29:00 PM')).toBe('2026-12-08');
    expect(await day('Dec 8, 2026, 6:31:00 PM')).toBe('2026-12-09');
  });

  it('reads a number the tracker does not hold as not found, under its own name', async () => {
    await expect(new AmazonIndiaTracker({ fetcher: answering(notFound()) }).fetch(MADE_UP)).rejects.toMatchObject({
      kind: 'not_found', provider: 'Amazon India', message: 'Amazon India could not locate the shipment', reason: 'shipment_not_found' });
    await expect(carrier(answering(notFound())).recognize!(MADE_UP)).resolves.toEqual({ known: false });
  });

  it('takes twelve digits only', () => {
    expect(normalizeAmazonIndiaTrackingNumber(RETURNED)).toBe(RETURNED);
    for (const number of ['TBA999999999980', 'FR9999999980', RETURNED.slice(1), `${RETURNED}0`]) {
      expect(() => normalizeAmazonIndiaTrackingNumber(number)).toThrow('Amazon India tracking numbers have 12 digits');
    }
  });

  it('recognizes a parcel by its scans, and says nothing when the tracker answers with its page', async () => {
    await expect(carrier(answering(returned())).recognize!(RETURNED)).resolves.toEqual({ known: true, lastActivityAt: '2026-12-13T05:51:44.000Z', finished: true });
    const page = vi.fn<typeof fetch>().mockImplementation(async () => new Response('<!doctype html><title>Track</title>'));
    await expect(carrier(page).recognize!(RETURNED)).rejects.toMatchObject({ kind: 'indeterminate', provider: 'Amazon India' });
  });
});

describe('Amazon India numbers', () => {
  it('lists Amazon India first for its twelve digits from 37 and decides nothing by them', () => {
    const match = detectCarrierMatch(MADE_UP);
    expect(match).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(match.candidates?.[0]).toBe('amazon-in');
  });

  it('leaves out another range and a wrong check digit', () => {
    const wrong = `${MADE_UP.slice(0, -1)}${(Number(MADE_UP.at(-1)) + 1) % 10}`;
    expect(CHECKSUMS.gs1(wrong)).toBe(false);
    expect(detectCarrierMatch(wrong).candidates ?? []).not.toContain('amazon-in');
    const other = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => `38000000001${digit}`).find((number) => CHECKSUMS.gs1(number))!;
    expect(detectCarrierMatch(other).candidates ?? []).not.toContain('amazon-in');
  });

  it('is asked beside the others in India, and last elsewhere', () => {
    expect(recognitionAskedCarriers(MADE_UP, { countryHint: 'IN' })[0]).toBe('amazon-in');
    for (const options of [{ countryHint: 'US' }, {}]) {
      expect(recognitionAskedCarriers(MADE_UP, options)).not.toContain('amazon-in');
      expect(recognitionCandidates(MADE_UP, options).find(({ carrier: id }) => id === 'amazon-in')).toMatchObject({ outsideCountry: true, lastResort: true });
    }
  });

  it("reads the number from the tracker's link and links it back", () => {
    expect(parseTrackingInput(`https://track.amazon.in/tracking/${RETURNED}?trackingId=${RETURNED}`)).toMatchObject({ trackingNumber: RETURNED, carrier: 'amazon-in' });
    expect(parcelTrackingLinks({ carrier: 'amazon-in', trackingNumber: RETURNED })[0]?.url).toBe(`https://track.amazon.in/tracking/${RETURNED}`);
    expect(requiresAmazonAccount('amazon-in', RETURNED)).toBe(false);
  });

  it('keeps its name apart from the European Amazon Shipping', () => {
    expect(carrierIdFromName('Amazon Shipping India')).toBe('amazon-in');
    expect(carrierIdFromName('Amazon Shipping')).toBe('amazon-shipping');
  });

  it('files a parcel the tracker knows, and leaves one it does not know open', async () => {
    const found = await createTracker({ providers: [], fetcher: answering(returned()) }).track({ number: RETURNED, carrier: 'amazon-in' });
    expect(found).toMatchObject({ carrier: 'amazon-in', source: 'amazon-in' });
    await expect(createTracker({ providers: [], fetcher: answering(notFound()) }).track({ number: MADE_UP, carrier: 'amazon-in' }))
      .rejects.toMatchObject({ attempts: [{ source: 'amazon-in', kind: 'not_found' }] });
  });
});
