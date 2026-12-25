import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { adapter, DelhiveryTracker } from './adapter.js';
import { parseDelhivery } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };
import { classifyDelhiveryStatus, statusMap } from './status.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { finishAdapterAnswer } from '../../core/adapter/run.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { resolveResult } from '../../core/result/resolve.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { askedOnlyWhenNamed } from '../../core/testing/recognition.js';
import { viewerText } from '../../testing/viewerText.js';

const NUMBER = '0000000000001';
const fixture = JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'));
const payload = () => structuredClone(fixture);
const FREIGHT = '00000000000001';
const freightFixture = JSON.parse(readFileSync(new URL('./fixtures/freight.json', import.meta.url), 'utf8'));
const freight = () => structuredClone(freightFixture);
describe('Delhivery direct tracking', () => {
  it('recognizes shared numeric formats through matching HTTP shipment activity', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(payload())));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(instance.recognize!(NUMBER, { budgetMs: 1000 })).resolves.toEqual({ known: true, lastActivityAt: '2026-01-03T08:30:00.000Z', finished: true });
    await expect(instance.recognize!('YT0000000000000001')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('separates explicit missing waybills from malformed recognition replies', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ statusCode: 200, data: [], message: 'invalid AWB or very old package' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ statusCode: 200, data: [] })));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(instance.recognize!(NUMBER, { budgetMs: 1000 })).resolves.toEqual({ known: false });
    await expect(instance.recognize!(NUMBER, { budgetMs: 1000 })).rejects.toMatchObject({ kind: 'schema' });
  });
  it('uses the current timestamp once, keeps the remarks and the recipient, and excludes future rails and references', () => {
    const result = parseDelhivery(payload(), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', last_update: '2026-01-03T14:00:00+05:30', delivered_at: '2026-01-03T14:00:00+05:30' });
    expect(result.events).toHaveLength(3);
    expect(result.events?.[1]).not.toHaveProperty('time');
    expect(result.events?.[2]?.stage).toBe('in_transit');
    expect(result.events?.[0]).toMatchObject({ summary_snapshot: true });
    expect(result.events?.map(event => event.description)).toEqual(['DELIVERED (Private instruction)', 'Delivered (Private remark)', 'In Transit']);
    expect(result).toMatchObject({ last_status_text: 'DELIVERED (Private instruction)', receiver_name: 'Private Recipient', receiver_address: 'Example Address' });
    expect(JSON.stringify(result)).not.toMatch(/private-reference|Out For Delivery/);
    expect(JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8')).capabilities)
      .toEqual(['history', 'delivered_at', 'eta', 'location', 'destination_country', 'receiver_name', 'receiver_address', 'courier_name']);
    expect(parseDelhivery(freight(), FREIGHT).courier_name).toBeTruthy();
  });
  it('requires one matching identity and the specific negative outcome', () => {
    for (const value of [null, {}, { statusCode: 200, data: [] }, { ...payload(), data: [payload().data[0], payload().data[0]] }]) {
      expect(() => parseDelhivery(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    const value = payload(); value.data[0].awb = '0000000000002';
    expect(() => parseDelhivery(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    value.data[0].awb = `${NUMBER}${' '.repeat(64)}0000000000002`;
    expect(() => parseDelhivery(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseDelhivery({ statusCode: 200, data: [], message: 'invalid AWB or very old package' }, NUMBER))
      .toThrowError(expect.objectContaining({ kind: 'not_found' }));
  });
  it('expects the day the reply names until the parcel arrives or is sent back', () => {
    const reply = (deliveryDate: string, label = 'Expected Delivery Date', extra: Record<string, unknown> = {}) => {
      const value = payload();
      Object.assign(value.data[0], { deliveryDate, deliveryDateText_v1: label, currentFlow: 'Forward',
        status: { ...value.data[0].status, status: 'IN_TRANSIT', statusType: 'UD' }, ...extra });
      return parseDelhivery(value, NUMBER).expected_delivery;
    };
    expect(reply('6 Jan 2026, Evening')).toBe('2026-01-06');
    expect(reply('06 Jan 2026')).toBe('2026-01-06');
    for (const text of ['31 Feb 2026, Evening', '6 Jan, Evening', '']) expect(reply(text)).toBeNull();
    expect(reply('3 Jan 2026, Afternoon', 'Delivered on')).toBeNull();
    expect(reply('6 Jan 2026, Evening', undefined, { status: payload().data[0].status })).toBeNull();
    expect(reply('6 Jan 2026, Evening', undefined, { currentFlow: 'Reverse' })).toBeNull();
    // A reply without that label words the day ahead beside it.
    expect(reply('6 Jan 2026, Evening', null as never, { deliveryDate_v1: 'Arriving by Tomorrow' })).toBe('2026-01-06');
    for (const words of ['Returned on 6 Jan', null]) expect(reply('6 Jan 2026, Evening', null as never, { deliveryDate_v1: words })).toBeNull();
    // A day before the newest scan has passed.
    expect(reply('1 Jan 2026, Evening')).toBeNull();
    // So has a missed round's, the depot's scan of the same evening included.
    const missed = { trackingStates: [{ label: 'On the Way', scans: [
      { scan: 'Pending', scanNslRemark: 'Delivery attempt missed: Recipient unavailable', scanDateTime: '2026-01-03T12:00:00' },
      { scan: 'In Transit', scanDateTime: '2026-01-03T13:30:00' }] }] };
    expect([reply('3 Jan 2026, Evening', undefined, missed), reply('4 Jan 2026, Evening', undefined, missed)]).toEqual([null, '2026-01-04']);
  });
  it('reads a current status given as a token like its words', () => {
    const value = payload(); value.data[0].status = { status: 'IN_TRANSIT', statusDateTime: '2026-01-03T14:00:00' };
    const result = parseDelhivery(value, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'In transit' });
    expect(result.events?.[0]).toMatchObject({ description: 'In transit', stage: 'in_transit', summary_snapshot: true });
    value.data[0].status = { status: 'WAITING_PICKUP', statusDateTime: '2026-01-03T14:00:00' };
    value.data[0].trackingStates = [];
    const waiting = parseDelhivery(value, NUMBER);
    expect(waiting).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Waiting pickup' });
    expect(waiting.events).toEqual([expect.objectContaining({ description: 'Waiting pickup', stage: 'registered' })]);
    expect(statusMap.stage('', 'Waiting pickup')).toBe('registered');
    value.data[0].status = { status: 'OUT_DELIVERY', statusDateTime: '2026-01-03T14:00:00' };
    expect(parseDelhivery(value, NUMBER)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Out delivery' });
    expect(statusMap.stage('', 'Out delivery')).toBe('out_for_delivery');
  });
  it('words and places a status token by the latest scan when the reply shows that scan alone', () => {
    const latestOnly = (status: string, scan: string) => {
      const value = payload();
      value.data[0].status = { status, statusType: 'UD', statusDateTime: '2026-01-03T11:24:38.512000', instructions: 'Private instruction' };
      value.data[0].currentFlow = 'Forward';
      value.data[0].trackingStates = [{ label: 'On the Way', scans: [
        { scan, scanType: 'UD', scanDateTime: '', cityLocation: 'Example City', scanNslRemark: 'Private remark', scannedLocation: 'Example_Hub (Example State)' },
      ] }];
      return parseDelhivery(value, NUMBER);
    };
    const result = latestOnly('IN_TRANSIT', 'In Transit');
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'In Transit (Private remark)', last_update: '2026-01-03T11:24:38.512+05:30' });
    expect(result.events).toEqual([
      { description: 'In Transit (Private remark)', time: '2026-01-03T11:24:38.512+05:30', location: 'Example City', stage: 'in_transit', summary_snapshot: true },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/Private instruction|Example_Hub/);
    // A scan of another stage is not the status: the token stays a placeless snapshot beside the undated scan.
    const other = latestOnly('DISPATCHED', 'In Transit');
    expect(other).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'DISPATCHED (Private instruction)' });
    expect(other.events).toEqual([
      expect.objectContaining({ description: 'DISPATCHED (Private instruction)', time: '2026-01-03T11:24:38.512+05:30', summary_snapshot: true }),
      expect.objectContaining({ description: 'In Transit (Private remark)', location: 'Example City' }),
    ]);
    expect(other.events?.[0]).not.toHaveProperty('location');
    expect(other.events?.[1]).not.toHaveProperty('time');
  });
  it('says why a delivery failed, by the scan\'s remark or the status\'s instructions, and lets the bare rows be taken over', () => {
    const value = payload();
    value.data[0].status = { status: 'OUT_DELIVERY', statusType: 'UD', statusDateTime: '2026-01-03T14:00:00', instructions: 'Consignee will collect from branch' };
    value.data[0].trackingStates = [{ label: 'On the Way', scans: [
      { scan: 'Dispatched', scanType: 'UD', scanDateTime: '2026-01-03T10:00:00', cityLocation: 'Example City', scanNslRemark: 'Consignee unavailable' },
      { scan: 'Picked Up', scanType: 'UD', scanDateTime: '2026-01-02T10:00:00', cityLocation: 'Example City', scanNslRemark: 'Picked up' },
      { scan: 'Manifested', scanType: 'UD', scanDateTime: '2026-01-02T09:00:00', cityLocation: 'Example City', scanNslRemark: 'https://example.invalid/1' },
    ] }];
    const events = parseDelhivery(value, NUMBER).events!;
    expect(events.map(event => event.description))
      .toEqual(['Out delivery (Consignee will collect from branch)', 'Dispatched (Consignee unavailable)', 'Picked Up', 'Manifested']);
    expect(statusMap.stage('', 'dispatched (consignee unavailable)')).toBe('out_for_delivery');
    expect(statusMap.gapNote!('', 'delivered (left with security)')).toMatch(/seller/);
    const { matches } = sameInstantIdentityPolicy('delhivery', { supportsScanMatching: true })!;
    const row = { stage: 'out_for_delivery', providerCode: '', location: 'Example City' };
    expect(matches!({ ...row, description: 'Dispatched (Consignee unavailable)' }, { ...row, description: 'Dispatched' })).toBe(true);
    expect(matches!({ ...row, description: 'Dispatched (Consignee unavailable)' }, { ...row, description: 'In Transit' })).toBe(false);
  });
  it('keeps unknown status and historical scan semantics separate', () => {
    const value = payload(); value.data[0].status = { status: 'New current status', statusDateTime: 'not a date' };
    value.data[0].trackingStates[0].scans[0].scan = 'New scan';
    const result = parseDelhivery(value, NUMBER);
    expect(result.status).toBe('unknown'); expect(result.last_update).toBeNull();
    expect(result.events?.[0]).not.toHaveProperty('stage');
  });
  it('never stamps repeated historical labels with the current snapshot time', () => {
    const value = payload(); value.data[0].status.status = 'In Transit';
    value.data[0].trackingStates = [{ label: 'In Transit', scans: [
      { scan: 'In Transit', cityLocation: 'Earlier hub' }, { scan: 'In Transit', cityLocation: 'Later hub' },
    ] }];
    const result = parseDelhivery(value, NUMBER);
    expect(result.events?.filter(event => event.time)).toEqual([expect.objectContaining({ summary_snapshot: true, description: 'In Transit (Private instruction)' })]);
    expect(result.events?.filter(event => event.location).every(event => !event.time)).toBe(true);
  });
  it('keeps calendar days unresolved rather than creating midnight scans or delivery times', () => {
    const value = payload(); value.data[0].status.statusDateTime = '2026-01-03';
    value.data[0].trackingStates[0].scans[0].scanDateTime = '2026-01-03';
    const result = parseDelhivery(value, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', last_update: null });
    expect(result.delivered_at).toBeUndefined();
    expect(result.events?.[0]).toMatchObject({ summary_snapshot: true, provider_time_text: '2026-01-03' });
    expect(result.events?.[1]).toMatchObject({ location: 'Example City', provider_time_text: '2026-01-03' });
    expect(result.events?.every(event => !event.time)).toBe(true);
  });
  it('deduplicates a current scan by its instant across equivalent timezone representations', () => {
    const value = payload();
    value.data[0].trackingStates[0].scans[0].scanDateTime = '2026-01-03T08:30:00Z';
    const result = parseDelhivery(value, NUMBER);
    expect(result.events).toHaveLength(2);
    expect(result.events?.[0]).toMatchObject({ description: 'Delivered (Private remark)', time: '2026-01-03T08:30:00Z', location: 'Example City' });
    expect(result.events?.some(event => event.summary_snapshot)).toBe(false);
  });
  it('keeps an undated current summary separate from repeated historical labels', () => {
    const value = payload();
    value.data[0].status.statusDateTime = '';
    value.data[0].trackingStates[0].scans = [
      { scan: 'Delivered', cityLocation: 'Earlier delivery office', scanDateTime: '' },
      { scan: 'Delivered', cityLocation: 'Later delivery office', scanDateTime: '' },
    ];
    const result = parseDelhivery(value, NUMBER);
    expect(result.last_update).toBeNull(); expect(result.delivered_at).toBeUndefined();
    expect(result.events?.[0]).toMatchObject({ description: 'DELIVERED (Private instruction)', summary_snapshot: true });
    expect(result.events?.[0]!.location).toBeUndefined();
    expect(result.events?.filter(event => event.location)).toHaveLength(3);
    expect(result.events?.every(event => !event.time)).toBe(true);
  });
  it('keeps current return delivery distinct from recipient delivery history', () => {
    const value = payload(); value.data[0].status.status = 'RTO DELIVERED';
    const result = parseDelhivery(value, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(result.events?.[0]).toMatchObject({ stage: 'returned', summary_snapshot: true });
    expect(result.events?.[1]!.stage).toBe('delivered');
    expect(result.delivered_at).toBeUndefined();
  });
  it('reads the returned flow as the return under way until the shipment status confirms delivery', () => {
    const value = JSON.parse(readFileSync(new URL('./fixtures/return-in-transit.json', import.meta.url), 'utf8'));
    const result = parseDelhivery(value, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'RETURNED' });
    // Its one scan is the status: the snapshot takes its words and place, on the return leg.
    expect(result.events).toEqual([
      { description: 'In Transit', time: '2026-01-03T14:00:00+05:30', location: 'Example City', stage: 'exception', provider_leg: 'return', summary_snapshot: true },
    ]);
    expect(result.delivered_at).toBeUndefined();
    // A customer's own return is a parcel on its way to the seller.
    const own = structuredClone(value); own.data[0].currentFlow = 'Reverse';
    expect(parseDelhivery(own, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    value.data[0].hqStatus = 'Delivered';
    expect(parseDelhivery(value, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'returned' });
    value.data[0].hqStatus = 'Unfamiliar status';
    expect(parseDelhivery(value, NUMBER)).toMatchObject({ status: 'unknown' });
    expect(parseDelhivery(value, NUMBER).current_stage).toBeUndefined();
    expect(resolveResult(parseDelhivery(value, NUMBER)).events.every(event => event.stage !== 'returned')).toBe(true);
    delete value.data[0].hqStatus;
    expect(parseDelhivery(value, NUMBER).events).toHaveLength(1);
  });
  it('reads the pending scan as the parcel at the facility near its recipient, under the status\'s own words', () => {
    const value = payload();
    Object.assign(value.data[0], { currentFlow: 'Forward', currentTrackIndex: 0, hqStatus: 'Pending',
      status: { status: 'REACHED_DEST_CITY', statusType: 'UD', statusDateTime: '2026-01-03T14:00:00' },
      trackingStates: [{ label: 'On the Way', date: '', scans: [{ scan: 'Pending', scanType: 'UD', scanDateTime: '', cityLocation: 'Example City' }] }] });
    const result = parseDelhivery(value, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Reached dest city' });
    expect(result.events).toEqual([
      { description: 'Reached dest city', time: '2026-01-03T14:00:00+05:30', location: 'Example City', stage: 'in_transit', summary_snapshot: true },
    ]);
  });
  it('marks sender delivery and individual return scans without relabelling outbound scans', () => {
    const value = payload();
    value.data[0].status.status = 'DELIVERED_SELLER';
    value.data[0].status.statusType = 'RT';
    value.data[0].trackingStates[1].scans = [{
      scan: 'Delivered', scanType: 'RT', cityLocation: 'Example Return Hub', scanDateTime: '2026-01-03T13:00:00',
    }];
    const result = parseDelhivery(value, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(result.events?.find(event => event.location === 'Example Return Hub'))
      .toMatchObject({ stage: 'returned', provider_leg: 'return' });
    const outbound = result.events?.find(event => event.location === 'Example City');
    expect(outbound?.stage).toBe('delivered');
    expect(outbound).not.toHaveProperty('provider_leg');
    expect(result.delivered_at).toBeUndefined();
  });
  it('does not let an outbound scan hide a return snapshot at the same instant', () => {
    const value = payload();
    value.data[0].status.statusType = 'RT';
    value.data[0].trackingStates[0].scans[0].scanDateTime = value.data[0].status.statusDateTime;
    const result = parseDelhivery(value, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(result.events?.filter(event => event.summary_snapshot)).toEqual([
      expect.objectContaining({ stage: 'returned', provider_leg: 'return' }),
    ]);
    expect(result.events?.find(event => event.location === 'Example City' && event.description === 'Delivered (Private remark)')?.stage)
      .toBe('delivered');
  });
  it('keeps identical outbound and return scan labels separate', () => {
    const value = payload();
    value.data[0].trackingStates = [{ label: 'Delivered', scans: [
      { scan: 'Delivered', scanType: 'DL', scanDateTime: '2026-01-03T13:00:00', cityLocation: 'Example City' },
      { scan: 'Delivered', scanType: 'RT', scanDateTime: '2026-01-03T13:00:00', cityLocation: 'Example City' },
    ] }];
    const rows = parseDelhivery(value, NUMBER).events?.filter(event => !event.summary_snapshot);
    expect(rows).toHaveLength(2);
    expect(rows?.map(event => event.stage)).toEqual(['delivered', 'returned']);
  });
  it('keeps scans of one instant in the carrier\'s order, after the status snapshot', () => {
    const value = payload();
    value.data[0].trackingStates = [{ label: 'In Transit', scans: [
      { scan: 'Manifested', scanType: 'UD', scanDateTime: '2026-01-02T06:00:00', cityLocation: 'Example City' },
      { scan: 'Picked Up', scanType: 'UD', scanDateTime: '2026-01-02T08:00:00', cityLocation: 'Example City' },
      { scan: 'In Transit', scanType: 'UD', scanDateTime: '2026-01-02T10:00:00', cityLocation: 'Example Hub' },
      { scan: 'Dispatched', scanType: 'UD', scanDateTime: '2026-01-02T10:00:00', cityLocation: 'Example Hub' },
    ] }];
    delete value.data[0].status.instructions;
    const scans = ['Dispatched', 'In Transit', 'Picked Up', 'Manifested'];
    expect(parseDelhivery(value, NUMBER).events?.map(event => event.description)).toEqual(['DELIVERED', ...scans]);
    value.data[0].status.statusDateTime = '2026-01-02T10:00:00';
    expect(parseDelhivery(value, NUMBER).events?.map(event => event.description)).toEqual(['DELIVERED', ...scans]);
  });
  it('distinguishes future rail states from malformed completed history', () => {
    for (const state of [null, { scans: {} }, { scans: [null] }, { scans: [{}] }]) {
      const value = payload(); value.data[0].trackingStates = [state];
      expect(() => parseDelhivery(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const value = payload(); value.data[0].trackingStates = [{ label: 'Out For Delivery' }];
    const result = parseDelhivery(value, NUMBER);
    expect(result.events).toHaveLength(1);
    expect(result.events?.[0]).toMatchObject({ description: 'DELIVERED (Private instruction)', summary_snapshot: true });
  });
  it('dates reached freight milestones whose scans carry no time', () => {
    const result = parseDelhivery(freight(), FREIGHT);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-03-04T10:00:00+05:30',
      delivered_at: '2026-03-02T19:45:00+05:30', expected_delivery: null });
    // The delivered status dates a later audit and repeats the milestone, so it adds no snapshot.
    expect(result.events?.filter(event => event.time).map(event => [event.description, event.time, event.stage])).toEqual([
      ['Delivered', '2026-03-02T19:45:00+05:30', 'delivered'],
      ['Out for Delivery', '2026-03-02T10:30:00+05:30', 'out_for_delivery'],
      ['On the Way', '2026-02-27T06:00:00+05:30', 'in_transit'],
      ['Picked Up', '2026-02-24T09:15:00+05:30', 'accepted'],
    ]);
    expect(result.events?.filter(event => !event.time).map(event => [event.description, event.location, event.stage])).toEqual([
      ['In Transit', 'Example Gateway', 'in_transit'], ['In Transit', 'Example Hub', 'in_transit'],
      ['Dispatched (Our executive Asha Sample is on their way to deliver your package)', 'Example City', 'out_for_delivery'], ['Delivered (Private remark)', 'Example City', 'delivered'],
    ]);
    expect(result).toMatchObject({ receiver_name: 'Private Recipient', receiver_address: 'Example Address\n100001 Example City',
      courier_name: 'Asha Sample', shipment_number: '100000001', destination_country: 'IN' });
    expect(JSON.stringify(result)).not.toMatch(/private-/);
    expect(viewerText(normalizeCarrierResult(result))).not.toMatch(/Private Recipient|Example Address|Asha Sample/);
    // Without a dated delivered milestone, the status still dates the delivery.
    const undated = freight();
    undated.data[0].trackingStates[3].date = 'Mon, 2 Mar';
    const snapshot = parseDelhivery(undated, FREIGHT);
    expect(snapshot.events?.[0]).toMatchObject({ description: 'DELIVERED (Private instruction)', time: '2026-03-04T10:00:00+05:30', stage: 'delivered', summary_snapshot: true });
    expect(snapshot.delivered_at).toBe('2026-03-04T10:00:00+05:30');
  });
  it('names the courier of the round the parcel is on, not of one before it', () => {
    const read = (status: string, ...scans: [string, string, string?][]) => {
      const value = payload();
      Object.assign(value.data[0], { currentTrackIndex: 0, trackingStates: [{ label: 'On the Way', scans: scans.map(([scan, at, name]) => ({ scan, scanDateTime: `2026-01-0${at}`,
        ...(name ? { scanNslRemark: `Our executive ${name} is on their way to deliver your package` } : {}) })) }] });
      value.data[0].status = { ...value.data[0].status, status, statusDateTime: `2026-01-0${scans[0]![1]}`, instructions: '' };
      return parseDelhivery(value, NUMBER).courier_name;
    };
    const first: [string, string, string] = ['Dispatched', '2T09:00:00', 'Asha Sample'];
    expect(read('Dispatched', first)).toBe('Asha Sample');
    expect(read('In Transit', ['In Transit', '2T21:00:00'], first)).toBeUndefined();
    expect(read('Dispatched', ['Dispatched', '3T09:00:00', 'Ravi Sample'], ['In Transit', '2T21:00:00'], first)).toBe('Ravi Sample');
    expect(read('Dispatched', ['Dispatched', '3T09:00:00'], ['In Transit', '2T21:00:00'], first)).toBeUndefined();
  });
  it('gives the town of a reply that names no street, and none on a customer\'s own return', () => {
    const read = (change: Record<string, unknown>) => parseDelhivery({ ...payload(), data: [{ ...payload().data[0], ...change }] }, NUMBER);
    const town = { city: 'EXAMPLETOWN', pincode: '100001', state: 'Example State' };
    const result = read({ addressInfo: town });
    expect(result).toMatchObject({ receiver_address: '100001 EXAMPLETOWN' });
    expect(result).not.toHaveProperty('receiver_name');
    expect(read({ addressInfo: { pincode: '100001', city: '' } })).toMatchObject({ receiver_address: '100001' });
    expect(read({ addressInfo: town, currentFlow: 'Reverse' })).not.toHaveProperty('receiver_address');
    const bare = read({ addressInfo: { city: '', pincode: '', state: '' }, lrn: '' });
    for (const field of ['receiver_address', 'courier_name', 'shipment_number', 'destination_country']) expect(bare).not.toHaveProperty(field);
  });
  it('adds no snapshot for a status repeating the milestone dated at its minute', () => {
    const value = freight();
    value.data[0].currentTrackIndex = 2;
    value.data[0].status = { status: 'OUT_DELIVERY', statusType: 'UD', statusDateTime: '2026-03-02T10:30:37.478' };
    const result = parseDelhivery(value, FREIGHT);
    expect(result).toMatchObject({ status: 'out_for_delivery', last_update: '2026-03-02T10:30:37.478+05:30' });
    expect(result.events?.filter(event => event.time).map(event => [event.description, event.time])).toEqual([
      ['Out for Delivery', '2026-03-02T10:30:00+05:30'], ['On the Way', '2026-02-27T06:00:00+05:30'], ['Picked Up', '2026-02-24T09:15:00+05:30'],
    ]);
    // The milestone takes the status's instructions.
    value.data[0].status.instructions = 'Out for delivery with Example Courier';
    expect(parseDelhivery(value, FREIGHT).events?.[0]).toMatchObject({ description: 'Out for Delivery (Out for delivery with Example Courier)', time: '2026-03-02T10:30:00+05:30' });
    delete value.data[0].status.instructions;
    // A status a minute later is a reading of its own.
    value.data[0].status.statusDateTime = '2026-03-02T10:31:05';
    expect(parseDelhivery(value, FREIGHT).events?.[0]).toMatchObject({ description: 'Out delivery', time: '2026-03-02T10:31:05+05:30', summary_snapshot: true });
  });
  it('reads the destination city milestone as transit', () => {
    const value = freight();
    value.data[0].trackingStates.splice(2, 0, { label: 'Reached Dest City', date: 'Sun, 1 Mar, 8:00 PM', scans: [] });
    value.data[0].currentTrackIndex = 2;
    const events = parseDelhivery(value, FREIGHT).events ?? [];
    expect(events.find(event => event.description === 'Reached Dest City')).toMatchObject({ time: '2026-03-01T20:00:00+05:30', stage: 'in_transit' });
  });
  it('keeps the out-for-delivery milestone a missed delivery leaves past the current index', () => {
    // The missed delivery takes the index back to "On the Way", and the shipment reaches the destination city again.
    const missed = (statusDateTime: string) => {
      const value = freight();
      value.data[0].currentTrackIndex = 1;
      value.data[0].status = { status: 'REACHED_DEST_CITY', statusType: 'UD', statusDateTime, instructions: 'Private instruction' };
      return value;
    };
    const value = missed('2026-03-03T22:30:00.000000');
    delete value.data[0].status.instructions;
    Object.assign(value.data[0].trackingStates[3], { date: '', scans: null });
    const result = parseDelhivery(value, FREIGHT);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update: '2026-03-03T22:30:00+05:30' });
    expect(result.events?.filter(event => event.time).map(event => [event.description, event.time, event.stage])).toEqual([
      ['Reached dest city', '2026-03-03T22:30:00+05:30', 'in_transit'],
      ['Out for Delivery', '2026-03-02T10:30:00+05:30', 'out_for_delivery'],
      ['On the Way', '2026-02-27T06:00:00+05:30', 'in_transit'],
      ['Picked Up', '2026-02-24T09:15:00+05:30', 'accepted'],
    ]);
    // A delivered milestone past the index stays unread, even dated, and so does one dated after the status.
    expect(parseDelhivery(missed('2026-03-03T22:30:00'), FREIGHT).events?.filter(event => event.time && event.stage === 'delivered')).toEqual([]);
    expect(parseDelhivery(missed('2026-03-01T22:30:00'), FREIGHT).events?.filter(event => event.time).map(event => event.description))
      .toEqual(['Reached dest city (Private instruction)', 'On the Way', 'Picked Up']);
  });
  it('reads a milestone year from its weekday before the status date, or keeps the text', () => {
    const value = freight();
    value.data[0].status.statusDateTime = '2027-01-05T10:00:00';
    value.data[0].trackingStates[0].date = 'Wed, 30 Dec, 6:00 PM';
    value.data[0].trackingStates[1].date = 'Thu, 30 Dec, 6:00 PM';
    value.data[0].trackingStates[2].date = 'Mon, 2 Mar, 10:30';
    value.data[0].currentTrackIndex = 2;
    const events = parseDelhivery(value, FREIGHT).events ?? [];
    expect(events.find(event => event.description === 'Picked Up')).toMatchObject({ time: '2026-12-30T18:00:00+05:30' });
    for (const description of ['On the Way', 'Out for Delivery']) {
      expect(events.find(event => event.description === description)).not.toHaveProperty('time');
    }
    expect(events.find(event => event.description === 'On the Way')).toMatchObject({ provider_time_text: 'Thu, 30 Dec, 6:00 PM' });
    // The delivered milestone lies past the current index: the future rail.
    expect(events.filter(event => event.description?.startsWith('Delivered'))).toEqual([expect.objectContaining({ location: 'Example City' })]);
    value.data[0].status.statusDateTime = '';
    expect(parseDelhivery(value, FREIGHT).events?.filter(event => event.time)).toEqual([]);
    const dated = freight();
    dated.data[0].trackingStates[3].scans[0].scanDateTime = '2026-03-02T19:40:00';
    const result = parseDelhivery(dated, FREIGHT);
    expect(result.events?.filter(event => event.description?.startsWith('Delivered')).map(event => event.time)).toEqual(['2026-03-02T19:40:00+05:30']);
    expect(result.delivered_at).toBe('2026-03-04T10:00:00+05:30');
  });
  it('files lost, cancelled and returned-to-seller statuses', () => {
    for (const [status, scan, flow, stage] of [
      ['LOST', 'LOST', 'Closed', 'exception'], ['CANCELLED', 'Canceled', 'Reverse', 'exception'],
      ['DELIVERED_SELLER', 'RTO', 'Returned', 'returned'], ['DELIVERED_SELLER', 'DTO', 'Reverse', 'returned'],
    ] as const) {
      const value = payload();
      value.data[0].currentFlow = flow;
      value.data[0].status = { status, statusType: 'DL', statusDateTime: '2026-01-03T14:00:00' };
      value.data[0].trackingStates = [{ label: 'Example', scans: [{ scan, scanType: 'DL', scanDateTime: '', cityLocation: 'Example City' }] }];
      const result = parseDelhivery(value, NUMBER);
      expect(result).toMatchObject({ status: 'exception', current_stage: stage });
      expect(result.events?.find(event => event.location === 'Example City')?.stage).toBe(stage);
      expect(result.delivered_at).toBeUndefined();
    }
    for (const entry of statuses.entries) expect(statusMap.stage(null, entry.wording) ?? classifyDelhiveryStatus(entry.wording)?.stage, entry.wording).toBe(entry.stage);
  });
  it('reads the remark of a waiting shipment that tells a missed delivery, and the return\'s own round', () => {
    const value = payload();
    const scan = (remark: string) => ({ scan: 'Pending', scanType: 'UD', scanDateTime: '', cityLocation: 'Example City', scanNslRemark: remark });
    Object.assign(value.data[0], { currentFlow: 'Forward', currentTrackIndex: 0, hqStatus: 'Pending',
      status: { status: 'REACHED_DEST_CITY', statusType: 'UD', statusDateTime: '2026-01-03T14:00:00' },
      trackingStates: [{ label: 'On the Way', date: '', scans: [scan('Delivery attempt missed: Recipient unavailable')] }] });
    // Alone, that scan is what the dated status shows.
    const missed = parseDelhivery(value, NUMBER);
    expect(missed).toMatchObject({ status: 'exception', current_stage: 'failed_attempt',
      last_status_text: 'Pending (Delivery attempt missed: Recipient unavailable)', last_update: '2026-01-03T14:00:00+05:30' });
    expect(missed.events).toHaveLength(1);
    Object.assign(value.data[0], { currentFlow: 'Returned', currentTrackIndex: 1, hqStatus: 'RTO',
      status: { status: 'DELIVERED_SELLER', statusType: 'DL', statusDateTime: '2026-01-06T18:12:26' },
      trackingStates: [{ label: 'Undelivered', date: 'Sat, 3 Jan, 2:00 PM', scans: [scan('Delivery unsuccessful: Closed establishment'), scan('Delayed by a holiday')] },
        { label: 'Out for Return', date: 'Tue, 6 Jan, 3:14 PM', scans: null }] });
    const back = parseDelhivery(value, NUMBER);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(back.events!.map(event => [event.description, event.stage])).toEqual([
      ['Delivered seller', 'returned'], ['Out for Return', 'exception'], ['Undelivered', 'exception'],
      ['Pending (Delivery unsuccessful: Closed establishment)', 'failed_attempt'], ['Pending (Delayed by a holiday)', 'in_transit']]);
    // The rail's last milestone, dated at the status's minute, is the same return to the seller.
    value.data[0].trackingStates.push({ label: 'Returned', date: 'Tue, 6 Jan, 6:12 PM', scans: null });
    value.data[0].currentTrackIndex = 2;
    value.data[0].status.instructions = 'RETURN Accepted';
    expect(parseDelhivery(value, NUMBER).events!.slice(0, 3).map(event => [event.description, event.stage, event.provider_leg])).toEqual([
      ['Returned (RETURN Accepted)', 'returned', 'return'], ['Out for Return', 'exception', 'return'], ['Undelivered', 'exception', undefined]]);
  });
  it('reads the reasons and the return pickup of Delhivery\'s own list', () => {
    const value = payload();
    const current = (scanNslRemark: string) => {
      Object.assign(value.data[0], { currentFlow: 'Forward', currentTrackIndex: 0, hqStatus: 'Pending',
        status: { status: 'PENDING', statusType: 'UD', statusDateTime: '2026-01-03T14:00:00' },
        trackingStates: [{ label: 'On the Way', date: '', scans: [{ scan: 'Pending', scanType: 'UD', scanDateTime: '', cityLocation: 'Example City', scanNslRemark }] }] });
      return parseDelhivery(value, NUMBER).current_stage;
    };
    expect(['Consignee unavailable', 'Bad/Incomplete Address', 'Customer Refused to accept/Order Cancelled', 'Not attempted'].map(current))
      .toEqual(['failed_attempt', 'failed_attempt', 'exception', 'in_transit']);
    Object.assign(value.data[0], { currentFlow: 'Reverse', hqStatus: 'Dispatched', status: { status: 'DISPATCHED', statusType: 'PP', statusDateTime: '2026-01-03T14:00:00' }, trackingStates: [] });
    expect(parseDelhivery(value, NUMBER)).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Dispatched for pickup' });
  });
  it('reads a replacement\'s completed reverse pickup as the parcel collected', () => {
    const value = payload();
    value.data[0].currentFlow = 'Reverse';
    value.data[0].hqStatus = 'In Transit';
    value.data[0].status = { status: 'PROD_REPLACED', statusType: 'PU', instructions: 'Pickup completed', statusDateTime: '2026-01-03T14:00:00' };
    value.data[0].trackingStates = [{ label: 'On the Way - Return', scans: [{ scan: 'In Transit', scanType: 'PU', scanDateTime: '', cityLocation: 'Example City' }] }];
    const result = parseDelhivery(value, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
    expect(result.events?.[0]).toMatchObject({ description: 'Prod replaced (Pickup completed)', time: '2026-01-03T14:00:00+05:30', stage: 'accepted', provider_leg: 'return' });
  });
  it('moves a collected replacement on when its status stays and the remark tells the scan', () => {
    const value = payload();
    value.data[0].currentFlow = 'Reverse';
    value.data[0].hqStatus = 'In Transit';
    value.data[0].status = { status: 'PROD_REPLACED', statusType: 'PU', instructions: 'Vehicle Departed', statusDateTime: '2026-01-04T14:00:00' };
    value.data[0].trackingStates = [{ label: 'On the Way - Return', scans: [{ scan: 'In Transit', scanType: 'PU', scanDateTime: '', cityLocation: 'Example City' }] }];
    const result = parseDelhivery(value, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Prod replaced (Vehicle Departed)' });
    expect(result.events).toEqual([expect.objectContaining({ time: '2026-01-04T14:00:00+05:30', location: 'Example City', stage: 'in_transit', provider_leg: 'return' })]);
    expect(statusMap.stage(null, 'prod replaced (vehicle departed)')).toBe('in_transit');
    expect(statusMap.stage(null, 'prod replaced (pickup completed)')).toBe('accepted');
  });
  it('holds back a step dated after the lookup until it is due', () => {
    const instance = adapter({ fetcher: vi.fn<typeof fetch>(), trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    const answered = parseDelhivery(payload(), NUMBER);
    const moving = { ...answered, events: [
      { description: 'In Transit (Package arrived at our Example facility)', time: '2026-03-05T21:40:00+05:30', stage: 'in_transit' },
      { description: 'PICKUP', time: '2026-03-04T17:10:00+05:30', stage: 'accepted' },
    ], last_update: '2026-03-05T21:40:00+05:30', last_status_text: 'In Transit (Package arrived at our Example facility)', current_stage: 'in_transit', status: 'in_transit' };
    delete (moving as { delivered_at?: unknown }).delivered_at;
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-03-05T06:00:00Z'));
      const early = finishAdapterAnswer('delhivery', structuredClone(moving), instance.plannedScans);
      expect(early.events?.map((event) => event.description)).toEqual(['PICKUP']);
      expect(early).toMatchObject({ last_status_text: 'PICKUP', last_update: '2026-03-04T17:10:00+05:30' });
      const planned = { ...moving, events: moving.events.slice(0, 1) };
      expect(() => finishAdapterAnswer('delhivery', structuredClone(planned), instance.plannedScans)).toThrow(expect.objectContaining({ reason: 'listed' }));
      vi.setSystemTime(new Date('2026-03-05T16:30:00Z'));
      expect(finishAdapterAnswer('delhivery', structuredClone(moving), instance.plannedScans).events).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it('passes the website headers and bounded cancellation into the public read', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(payload())));
    await new DelhiveryTracker({ fetcher }).fetch(NUMBER, { budgetMs: 1000 });
    expect(fetcher.mock.calls[0]?.[0]).toBe(`https://dlv-api.delhivery.com/v3/unified-tracking-new?wbn=${NUMBER}`);
    expect(fetcher.mock.calls[0]?.[1]?.headers).toMatchObject({ Origin: 'https://www.delhivery.com', Referer: 'https://www.delhivery.com/' });
    expect(fetcher.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe('Delhivery numbers', () => {
  it('stays a suggestion for shared runs of digits, asked first for a lookup in India and elsewhere only when a provider names it', () => {
    // Synthetic: a DPD-shaped fourteen-digit run and a FAN Courier-shaped thirteen-digit one.
    for (const number of ['12345678901234', '2345678901234']) {
      expect(detectCarrierMatch(number).candidates, number).toContain('delhivery');
      expect(recognitionAskedCarriers(number, { countryHint: 'IN' })[0], number).toBe('delhivery');
      for (const countryHint of [undefined, 'FR', 'ES', 'RO', 'US', 'GB']) {
        expect(askedOnlyWhenNamed(number, 'delhivery', { countryHint }), `${number} ${countryHint}`).toBe(true);
      }
    }
  });
});
