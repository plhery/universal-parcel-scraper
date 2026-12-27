import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, IntelcomTracker } from './adapter.js';
import { normalizeIntelcomNumber, parseIntelcom } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };
import { viewerText } from '../../testing/viewerText.js';

const NUMBER = 'INTLCM0000000000';
const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'));

describe('Canadian Intelcom / Dragonfly response', () => {
  it('uses observed status codes for the website\'s marketing milestone labels', () => {
    const payload = JSON.parse(readFileSync(new URL('./fixtures/website-history.json', import.meta.url), 'utf8'));
    const result = parseIntelcom(payload, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Hooray! Your package is here', delivered_at: '2026-01-03T17:00:00Z' });
    expect(result.events?.map(row => row.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'in_transit', 'accepted', 'registered']);
    expect(result.events?.every(row => row.stage_source === 'carrier_map')).toBe(true);
    // The driver has a field of their own, and no scan names them.
    expect(JSON.stringify({ ...result, courier_name: null })).not.toContain('PRIVATE-SYNTHETIC');
    payload.data.result.last_status.status = 860; payload.data.result.last_status.statusCode = 860;
    payload.data.result.last_status.step = -2; payload.data.result.last_status.isDelivered = false;
    payload.data.result.last_status.labels.shortLabel.en = "Uh-oh! We're unable to locate your package";
    expect(parseIntelcom(payload, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(parseIntelcom(payload, NUMBER).delivered_at).toBeUndefined();
    // A round that did not deliver the parcel.
    payload.data.result.last_status.status = 590; payload.data.result.last_status.statusCode = 590;
    payload.data.result.last_status.labels.shortLabel.en = 'We’ll try again soon!';
    expect(parseIntelcom(payload, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', last_status_text: 'We’ll try again soon!' });
    // The sentence beside the label says why.
    const sentence = "We attempted to deliver your package today but the business was closed. Don't worry! The driver will give it another go very soon.";
    payload.data.result.last_status.labels.longLabel = { en: sentence };
    payload.data.result.status_list.unshift(structuredClone(payload.data.result.last_status));
    const closed = parseIntelcom(payload, NUMBER);
    expect(closed).toMatchObject({ current_stage: 'failed_attempt', last_status_text: 'We’ll try again soon! (The business was closed)' });
    expect(closed.events?.[0]).toMatchObject({ description: closed.last_status_text, original_description: sentence });
    // The round failed over the address.
    Object.assign(payload.data.result.last_status, { status: 595, statusCode: 595 });
    payload.data.result.last_status.labels.shortLabel.en = 'Oops, there might be a problem with the address you gave';
    expect(parseIntelcom(payload, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', current_stage_source: 'carrier_map' });
    // A parcel given up, then sent back: code 850 with the label of a delivery that failed, not of a collected return.
    for (const [code, label, stage] of [[825, "Your package couldn't be delivered", 'exception'],
      [850, 'Your package is on its way back to the merchant', 'exception']] as const) {
      Object.assign(payload.data.result.last_status, { status: code, statusCode: code });
      payload.data.result.last_status.labels.shortLabel.en = label;
      expect(parseIntelcom(payload, NUMBER)).toMatchObject({ status: 'exception', current_stage: stage });
    }
  });

  it('uses the explicit delivered flag for an unmapped code and leaves other new codes unmapped', () => {
    const payload = fixture(); payload.data.result.last_status.statusCode = 9999;
    payload.data.result.last_status.labels.shortLabel.en = 'A new milestone';
    expect(parseIntelcom(payload, NUMBER)).toMatchObject({ status: 'unknown' });
    payload.data.result.last_status.isDelivered = true;
    expect(parseIntelcom(payload, NUMBER)).toMatchObject({ status: 'delivered', current_stage_source: 'carrier_map' });
  });

  it('projects English milestone labels, explicit scan clocks and the recipient, without the address', () => {
    const result = parseIntelcom(fixture(), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-01-03T17:00:00Z',
      receiver_name: 'Synthetic recipient' });
    expect(viewerText(result)).not.toContain('Synthetic recipient');
    expect(result.events).toHaveLength(3);
    expect(result.events?.[1]).toMatchObject({ description: 'Out for delivery', stage: 'out_for_delivery', provider_code: 'OFD' });
    expect(result.events?.[0]?.stage_source).toMatch(/^wording:/);
    expect(JSON.stringify(result)).not.toMatch(/Private details|street/);
  });

  it('rejects wrong identity, malformed rows and excessive history', () => {
    for (const identity of [undefined, 'INTLCM1111111111', { number: NUMBER }]) {
      const payload = fixture(); payload.data.result.tracking_id = identity;
      expect(() => parseIntelcom(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const payload = fixture(); payload.data.result.status_list.unshift(null);
    expect(() => parseIntelcom(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    payload.data.result.status_list = Array.from({ length: 1001 }, () => payload.data.result.last_status);
    expect(() => parseIntelcom(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('accepts only an explicit upstream negative reply', () => {
    expect(() => parseIntelcom({ success: false, data: { code: 'not_found', result: null } }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseIntelcom({ success: false, data: { code: 'upstream_error', result: null } }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseIntelcom({}, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('retains a dated summary when the public service returns no history', () => {
    const payload = fixture(); delete payload.data.result.status_list;
    expect(parseIntelcom(payload, NUMBER)).toMatchObject({ summary_only: true, events: [], status: 'delivered' });
    payload.data.result.last_status.timestamp = '2026-01-03 12:00:00';
    expect(() => parseIntelcom(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('leaves a local clock unresolved and does not borrow an older scan instant', () => {
    const payload = fixture(); payload.data.result.last_status.timestamp = '2026-01-03 12:00:00';
    const result = parseIntelcom(payload, NUMBER);
    expect(result.last_update).toBeNull(); expect(result.delivered_at).toBeUndefined();
  });

  it.each(['2026-01-03T17:00:00+99:00', '2026-01-03T17:00:00+02:99', '2026-01-03T17:00:00+14:01',
    1767456000, 1767456000000.5, 10_000_000_000_000, Number.MAX_SAFE_INTEGER])(
    'preserves an invalid clock %s without resolving delivery or accepting an undated summary', clock => {
      const payload = fixture();
      payload.data.result.last_status.timestamp = clock;
      payload.data.result.status_list[0].timestamp = clock;
      const result = parseIntelcom(payload, NUMBER);
      expect(result.last_update).toBeNull(); expect(result.delivered_at).toBeUndefined();
      expect(result.events?.[0]).toMatchObject({ provider_time_text: String(clock) });
      expect(result.events?.[0]?.time).toBeUndefined();
      delete payload.data.result.status_list;
      expect(() => parseIntelcom(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    },
  );

  it.each([[1767456000000, '2026-01-03T16:00:00Z'], ['2026-01-03T17:00:00+05:30', '2026-01-03T17:00:00+05:30'],
    ['2026-01-03T17:00:00+1400', '2026-01-03T17:00:00+14:00']])('resolves a valid bounded clock %s', (clock, expected) => {
    const payload = fixture(); payload.data.result.last_status.timestamp = clock;
    expect(parseIntelcom(payload, NUMBER)).toMatchObject({ last_update: expected, delivered_at: expected });
  });

  it('does not expand recipient-address template tokens', () => {
    const payload = fixture(); payload.data.result.last_status.labels.shortLabel.en = 'Delivered {street}';
    payload.data.result.last_status.package_location = { address: { street: 'Private synthetic street' } };
    expect(parseIntelcom(payload, NUMBER).last_status_text).toBe('Delivered');
  });

  it('adds where a delivered parcel was left, and reads the town of a round or a delivery as the recipient\'s', () => {
    const payload = fixture(); const { last_status: latest, status_list: list } = payload.data.result;
    latest.dropoff = { status: 601, code: '00', label: { en: 'Great news! Your package has been delivered today. It was left at your porch or outdoor entrance. Happy unboxing!', fr: '', nl: '' } };
    // The current status carries the sentence; its copy in the history need not.
    list[0] = { ...latest, dropoff: null, package_location: { address: { city: 'Example Town', state_province: 'QC', zip: 'X0X 0X0', address_line1: '' } } };
    const result = parseIntelcom(payload, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', receiver_address: 'Example Town, QC X0X 0X0', delivery_note: 'It was left at your porch or outdoor entrance',
      last_status_text: 'Delivered (It was left at your porch or outdoor entrance)' });
    expect(viewerText(result)).not.toMatch(/Example Town|porch/);
    expect(result.events![0]).toMatchObject({ description: 'Delivered (It was left at your porch or outdoor entrance)', location: 'Example Town, QC X0X 0X0',
      original_description: 'Great news! Your package has been delivered today. It was left at your porch or outdoor entrance. Happy unboxing!' });
    // A depot's town is the scan's place, not the recipient's.
    const depot = fixture(); depot.data.result.status_list[2].package_location = { address: { city: 'Sampleville', state: 'QC' } };
    expect(parseIntelcom(depot, NUMBER).events![2]).toMatchObject({ location: 'Sampleville, QC' });
    expect(parseIntelcom(depot, NUMBER)).not.toHaveProperty('receiver_address');
  });

  it('names the driver of a round or a delivery beside the history, whose words stay the service\'s', () => {
    const payload = fixture(); const { last_status: latest, status_list: list } = payload.data.result;
    payload.data.result.driver_name = 'Synthetic driver';
    latest.driver = { status: 601, label: { en: '{driver} has delivered your package.', fr: '{driver} a livré votre colis.' } };
    list[0] = { ...latest };
    const delivered = parseIntelcom(payload, NUMBER);
    expect(delivered).toMatchObject({ courier_name: 'Synthetic driver', last_status_text: 'Delivered' });
    expect(viewerText(delivered)).not.toContain('Synthetic driver');
    expect(JSON.stringify(delivered.events)).not.toMatch(/Synthetic driver|\{driver\}/);
    // On its round, and not before it.
    list.shift(); payload.data.result.last_status = { ...list[0] };
    expect(parseIntelcom(payload, NUMBER)).toMatchObject({ current_stage: 'out_for_delivery', courier_name: 'Synthetic driver' });
    list.shift(); payload.data.result.last_status = { ...list[0] };
    expect(parseIntelcom(payload, NUMBER)).not.toHaveProperty('courier_name');
    // Who collects a return is not the recipient's courier.
    const back = fixture(); back.data.result.driver_name = 'Synthetic driver'; back.data.result.last_status.task_type = 'last_mile_pickup';
    expect(parseIntelcom(back, NUMBER)).not.toHaveProperty('courier_name');
    // A delivery to a person leaves no place.
    const handed = fixture(); handed.data.result.last_status.dropoff = { label: { en: 'Great news! Your parcel has been delivered today. It was handed directly to you or someone in your household. Happy unboxing!' } };
    expect(parseIntelcom(handed, NUMBER)).not.toHaveProperty('delivery_note');
  });

  it('accepts the website\'s older direct label shape and numeric-string steps', () => {
    const payload = fixture(); payload.data.result.last_status.labels = {};
    payload.data.result.last_status.shortLabel = { en: 'Delivered' };
    payload.data.result.last_status.step = '4';
    expect(parseIntelcom(payload, NUMBER)).toMatchObject({ status: 'delivered', last_status_text: 'Delivered' });
  });
});

describe('Intelcom estimates, returns and senders', () => {
  const history = () => JSON.parse(readFileSync(new URL('./fixtures/website-history.json', import.meta.url), 'utf8'));
  // The same parcel while a driver had it.
  const outForDelivery = () => {
    const payload = history(); const result = payload.data.result;
    result.status_list.shift();
    result.last_status = { ...result.status_list[0], task_type: 'last_mile_delivery', showEta: true, etaType: 'time' };
    result.public_eta = { from: '2026-01-03T18:00:00.000Z', to: '2026-01-03T19:00:00.000Z', min: 7, max: 22 };
    result.eta = '2026-01-03T13:00:00.000000-05:00';
    return payload;
  };

  it('reads the hour window the tracking page shows once a driver has the parcel', () => {
    expect(parseIntelcom(outForDelivery(), NUMBER)).toMatchObject({ status: 'out_for_delivery',
      expected_delivery_from: '2026-01-03T18:00:00Z', expected_delivery: '2026-01-03T19:00:00Z' });
  });

  it('reads a day estimate on the clock of the service\'s own estimate', () => {
    const payload = outForDelivery(); const result = payload.data.result;
    result.status_list.shift();
    result.last_status = { ...result.status_list[0], task_type: 'last_mile_delivery', showEta: true, etaType: 'period' };
    result.public_eta = { from: '2026-01-05T05:00:00.000Z', to: '2026-01-07T05:00:00.000Z', min: 7, max: 22 };
    result.eta = '2026-01-05T00:00:00.000000-05:00';
    expect(parseIntelcom(payload, NUMBER)).toMatchObject({ status: 'in_transit', expected_delivery_from: '2026-01-05', expected_delivery: '2026-01-07' });
    result.public_eta = { from: '2026-01-05T15:00:00.000Z', to: '2026-01-05T18:00:00.000Z' };
    const sameDay = parseIntelcom(payload, NUMBER);
    expect(sameDay.expected_delivery).toBe('2026-01-05'); expect(sameDay).not.toHaveProperty('expected_delivery_from');
    delete result.eta;
    expect(parseIntelcom(payload, NUMBER)).not.toHaveProperty('expected_delivery');
  });

  const hidden: [string, (row: Record<string, unknown>) => void][] = [
    ['the service hides it', row => { row.showEta = false; }],
    ['its type is none', row => { row.etaType = 'none'; }],
    ['the parcel is delivered', row => { row.isDelivered = true; }],
    ['the task is a pickup', row => { row.task_type = 'last_mile_pickup'; }],
    ['the step is a problem', row => { row.step = -2; }],
    ['the window ended before the latest scan', row => { row.timestamp = Date.parse('2026-01-03T20:00:00Z'); }],
  ];
  it.each(hidden)('shows no estimate when %s', (_, change) => {
    const payload = outForDelivery(); change(payload.data.result.last_status);
    const result = parseIntelcom(payload, NUMBER);
    expect(result).not.toHaveProperty('expected_delivery'); expect(result).not.toHaveProperty('expected_delivery_from');
  });

  it('follows a return collected from the customer without calling it delivered', () => {
    const row = (code: number, step: number, label: string, timestamp: number, isDelivered = false) => ({ status: code, statusCode: code,
      step, timestamp, isDelivered, task_type: 'last_mile_pickup', showEta: false, etaType: 'none', labels: { shortLabel: { en: label } } });
    const rows = [row(850, 4, 'Mission accomplished!', 1767459600000), row(602, 3, 'We got it!', 1767456000000, true),
      row(200, 2, 'We\'re on our way!', 1767448800000), row(0, 1, 'Pickup requested by merchant.', 1767362400000)];
    const payload = { success: true, data: { code: 'found', result: { tracking_id: NUMBER, client_code: 'AMAZON', recipient_name: 'Synthetic customer',
      last_status: rows[0]!, status_list: rows } } };
    const result = parseIntelcom(payload, NUMBER);
    // The client the return goes to is not its sender, and the customer it was collected from is not its recipient.
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', sender_name: null });
    expect(result).not.toHaveProperty('receiver_name');
    expect(result.events?.map(event => event.stage)).toEqual(['in_transit', 'accepted', 'registered', 'registered']);
    expect(result).not.toHaveProperty('delivered_at');
    payload.data.result.last_status = rows[1]!;
    expect(parseIntelcom(payload, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
  });

  it('tells why a parcel waits and what happens next, in the service\'s sentence', () => {
    const read = (code: number, step: number, longLabel: unknown) => {
      const payload = history(); const row = payload.data.result.status_list[0];
      payload.data.result.last_status = { ...row, status: code, statusCode: code, step, isDelivered: false,
        labels: { shortLabel: { en: 'We’ll try again soon!' }, longLabel } };
      return parseIntelcom(payload, NUMBER);
    };
    const sentence = "We attempted to deliver your package today but the business was closed. Don't worry! The driver will give it another go very soon.";
    expect(read(590, -1, { en: sentence })).toMatchObject({ current_stage: 'failed_attempt', waiting_reason: sentence });
    expect(read(825, -2, { en: 'Your package will be returned to the merchant.' })).toMatchObject({ current_stage: 'exception', waiting_reason: 'Your package will be returned to the merchant.' });
    for (const none of [undefined, null, { en: '' }, { en: 7 }]) expect(read(590, -1, none)).not.toHaveProperty('waiting_reason');
    // On its way, the sentence tells nothing its scans don't.
    expect(read(106, 2, { en: "We'll notify you once your package reaches the next station." })).not.toHaveProperty('waiting_reason');
  });

  it('names only the clients the tracking page names', () => {
    const payload = history(); payload.data.result.client_code = 'CANTIRE';
    expect(parseIntelcom(payload, NUMBER).sender_name).toBe('Canadian Tire');
    payload.data.result.client_code = 'UNLISTED';
    expect(parseIntelcom(payload, NUMBER)).not.toHaveProperty('sender_name');
  });

  it('maps every recorded status to the stage it records', () => {
    for (const entry of statuses.entries) {
      const pickup = ['200', '602', '850'].includes(entry.code) || entry.wording.startsWith('Pickup');
      const row = { status: Number(entry.code), statusCode: Number(entry.code), step: 2, timestamp: 1767459600000,
        isDelivered: ['601', '602'].includes(entry.code), task_type: pickup ? 'last_mile_pickup' : 'last_mile_delivery',
        labels: { shortLabel: { en: entry.wording } } };
      const payload = { success: true, data: { code: 'found', result: { tracking_id: NUMBER, last_status: row, status_list: [row] } } };
      expect(parseIntelcom(payload, NUMBER).current_stage, entry.code).toBe(entry.stage);
    }
  });
});

describe('Canadian Intelcom / Dragonfly retrieval', () => {
  it('uses the Canadian portal endpoint without cookies or authentication', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(fixture())));
    await new IntelcomTracker({ fetcher }).fetch(NUMBER);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe(`https://dragonflyshipping.ca/cfworker/v3/tracking/${NUMBER}/`);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(init?.headers).has('Cookie')).toBe(false);
    expect(normalizeIntelcomNumber('intlcm-0000000000')).toBe(NUMBER);
  });

  it('rejects invalid input and already aborted lookups before I/O', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['123', `${NUMBER}&context=OTHER`]) {
      await expect(new IntelcomTracker({ fetcher }).fetch(number)).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(new IntelcomTracker({ fetcher }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([[403, 'challenge'], [404, 'transport'], [429, 'rate_limited']])('does not confuse HTTP %s with a not-found response', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('Failure', { status: Number(status) }));
    await expect(new IntelcomTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind });
  });
});

describe('Intelcom recognition', () => {
  const CRIN = 'CRIN00000000000000';
  const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
  const reply = (body: unknown) => vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(body)));

  it('asks the tracking service about a CRIN number, which it knows from the sender\'s notice', async () => {
    for (const hint of ['CA', '']) expect(recognitionAskedCarriers(CRIN, hint ? { countryHint: hint } : {}), hint).toEqual(['intelcom']);
    const known = fixture(); known.data.result.tracking_id = CRIN;
    await expect(adapter(environment(reply(known))).recognize!(CRIN)).resolves.toMatchObject({ known: true });
    await expect(adapter(environment(reply({ success: false, data: { code: 'not_found', result: null } }))).recognize!(CRIN))
      .resolves.toEqual({ known: false });
  });

  it('is suggested for the ESIG references of a shipper and asked about them', () => {
    const ESIG = 'ESIG00000000000000';
    expect(detectCarrierMatch(ESIG)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['intelcom'] });
    expect(recognitionAskedCarriers(ESIG)).toEqual(['intelcom']);
    for (const number of ['ESIG0000000000000', 'ESIG000000000000000', 'ESIH00000000000000']) {
      expect(detectCarrierMatch(number).candidates, number).not.toContain('intelcom');
    }
  });

  it("is suggested for the senders' prefixes its tracker answers and asked about them", () => {
    for (const number of ['ALTSH00000000000AA', 'ALTSH000000000000A', 'INTLDHL00000000000', 'SPRINGAS0000000000', 'SDMC00000000000000']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['intelcom'] });
      expect(recognitionAskedCarriers(number), number).toEqual(['intelcom']);
    }
    // Six letters and ten digits are Saudi Post's shape as well.
    expect(detectCarrierMatch('NSPRSO0000000000').candidates).toContain('intelcom');
    expect(recognitionAskedCarriers('NSPRSO0000000000', { countryHint: 'CA' })).toEqual(['intelcom']);
    for (const number of ['ALTSH0000000000AA', 'ALTSH00000000000AAA', 'INTLDHL0000000000', 'SPRINGAS000000000', 'SDMC000000000000000']) {
      expect(detectCarrierMatch(number).candidates, number).not.toContain('intelcom');
    }
  });

  it('is offered after Stallion Express for the SE labels Stallion hands to Intelcom, and only for them', async () => {
    const SE = 'SE261201ZZ99';
    expect(detectCarrierMatch(SE)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['stallion-express', 'intelcom'] });
    // Stallion's tracker answers in a browser alone, so the plain lookups ask Intelcom and the browser phase asks Stallion.
    expect(recognitionAskedCarriers(SE, { countryHint: 'CA' })).toContain('intelcom');
    expect(recognitionAskedCarriers(SE, { countryHint: 'CA', phase: 'browser' })).toContain('stallion-express');
    const known = fixture(); known.data.result.tracking_id = SE;
    await expect(adapter(environment(reply(known))).recognize!(SE)).resolves.toMatchObject({ known: true });
    // Stallion's code without SE, an impossible date, no letter in the last four, or one character more or less.
    for (const number of ['261201ZZ99', 'SE261301ZZ99', 'SE261232ZZ99', 'SE2612019999', 'SE261201ZZ9', 'SE261201ZZ999', 'SX261201ZZ99']) {
      expect(detectCarrierMatch(number).candidates, number).not.toContain('intelcom');
    }
  });
});
