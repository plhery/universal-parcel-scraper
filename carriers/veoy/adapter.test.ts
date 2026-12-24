import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, EVENTS_SCRIPT, EVENTS_URL, SEARCH_SCRIPT, SEARCH_URL, SWITCH_URL, TENANT_GUID, TENANT_URL } from './adapter.js';
import { parseVeoyConsignment, parseVeoyEvents, parseVeoyTenant, type VeoyConsignment } from './parser.js';
import { viewerText } from '../../testing/viewerText.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = JSON.parse(fixture('found.json'));
const missing = JSON.parse(fixture('not-found.json'));
const events = JSON.parse(fixture('events.json'));
const noEvents = JSON.parse(fixture('events-empty.json'));
const tenant = { versionInfo: { hasModuleVersionChanged: false, hasApiVersionChanged: false }, data: { TenantId: 170 }, rolesInfo: ',' };
const switched = { versionInfo: { hasModuleVersionChanged: false, hasApiVersionChanged: false }, data: {} };
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const details = { sender_name: 'EXAMPLE SENDER AS', receiver_name: 'EXAMPLE RECEIVER AS', receiver_address: 'Eksempelgata 2\n0001 EKSEMPELSTAD' };
const consignment: VeoyConsignment = { consignmentId: '4100001', isPackageSearch: false, packageNo: '', orderStatus: 'Levert', orderStage: 'delivered', details, eta: '' };
const open: VeoyConsignment = { consignmentId: '4100001', isPackageSearch: false, packageNo: '', orderStatus: '', details: {}, eta: '' };
const withConsignment = (fields: Record<string, unknown>, data: Record<string, unknown> = {}) => ({
  ...found,
  data: { ...found.data, ...data, ConsignmentInfo: { ...found.data.ConsignmentInfo, Consignment: { ...found.data.ConsignmentInfo.Consignment, ...fields } } },
});
const withEvents = (list: unknown[]) => ({ ...events, data: { OutEventList: { ...events.data.OutEventList, List: list } } });
const event = (fields: Record<string, unknown>) => ({ ...events.data.OutEventList.List[0], ...fields });

/** The app's four actions, answered in the page's order. */
function app(search: unknown, history: unknown = events) {
  return vi.fn<typeof fetch>().mockImplementation(async (url) => {
    const target = String(url);
    if (target === TENANT_URL) return new Response(JSON.stringify(tenant), { status: 200, headers: { 'Set-Cookie': 'nr2Users=crf%3dtoken; path=/; secure' } });
    if (target === SWITCH_URL) return new Response(JSON.stringify(switched), { status: 200 });
    if (target === SEARCH_URL) return new Response(JSON.stringify(search), { status: 200 });
    if (target === EVENTS_URL) return new Response(JSON.stringify(history), { status: 200 });
    return new Response('', { status: 404 });
  });
}

describe('Veøy', () => {
  it('reads the events newest first, once each, keeps instants on Oslo time and a time without a zone as a wall clock', () => {
    const result = parseVeoyEvents(events, consignment);
    expect(result.events!.map(({ time, local_time, description, stage, stage_source }) => [time ?? local_time, description, stage, stage_source])).toEqual([
      ['2026-03-14T11:02:00+01:00', 'Levert', 'delivered', 'carrier_map'],
      ['2026-03-14T09:40:00', 'Ute for levering', undefined, undefined],
      ['2026-03-13T06:15:00+01:00', 'Ankommet terminal', 'in_transit', 'carrier_map'],
      ['2026-03-12T14:47:00+01:00', 'Hentet', 'accepted', 'carrier_map'],
      ['2026-03-12T09:02:00+01:00', 'Ordre mottatt', 'registered', 'carrier_map'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Levert',
      last_update: '2026-03-14T11:02:00+01:00', expected_delivery: null });
    const serialized = JSON.stringify(result);
    for (const kept of ['sign.png', '62.5', '370000000000000017', 'Levert til mottaker']) expect(serialized).not.toContain(kept);
  });

  it('reads the sender, the recipient with the delivery address, and who signed for a delivery', () => {
    const result = parseVeoyEvents(events, parseVeoyConsignment(found, 'TEST0000000001'));
    expect(result).toMatchObject({ ...details, signed_by: 'EXAMPLE RECEIVER' });
    expect(viewerText(result)).not.toMatch(/EXAMPLE RECEIVER|Eksempelgata/);
    expect(JSON.stringify(result)).not.toMatch(/Eksempelveien|EKSEMPELBY/);
    // Before the delivery nobody has signed, and the arrival day is named without being read.
    const early = parseVeoyEvents(events, { ...consignment, orderStage: 'in_transit', eta: '2026-03-15' });
    expect(early).toMatchObject({ expected_delivery: null, unread_estimates: ['ConsignmentInfo.Consignment.ETA'] });
    expect(early).not.toHaveProperty('signed_by');
    // The consignee stands in for a missing delivery party.
    expect(parseVeoyConsignment(withConsignment({ DeliveryName: '', DeliveryAddress: '', DeliveryZip: '', DeliveryCity: '', ConsigneeCity: 'EKSEMPELSTAD', ETA: 5 }), 'TEST0000000001'))
      .toMatchObject({ details: { receiver_name: 'EXAMPLE RECEIVER AS', receiver_address: 'EKSEMPELSTAD' }, eta: '' });
  });

  it("takes the stage from the freight order's status code, else from the newest staged event, and words an untitled event by its text", () => {
    expect(parseVeoyEvents(events, { ...consignment, orderStage: 'out_for_delivery' })).toMatchObject({ current_stage: 'out_for_delivery' });
    expect(parseVeoyEvents(events, open)).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map' });
    const quiet = withEvents([event({ Title: '', Content: 'Under transport', TypeOfEvent: '', DateTimeOfEvent: '2026-03-12T08:02:00Z' })]);
    expect(parseVeoyEvents(quiet, open)).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'wording:language', last_status_text: 'Under transport' });
    const unstaged = withEvents([event({ Title: 'XYZ 123', TypeOfEvent: 'Other', DateTimeOfEvent: '2026-03-12T08:02:00Z' })]);
    expect(parseVeoyEvents(unstaged, open)).toMatchObject({ status: 'unknown', last_status_text: 'XYZ 123' });
    const statusOf = (Id: number) => parseVeoyConsignment({ ...found, data: { ...found.data, ConsignmentInfo: { ...found.data.ConsignmentInfo,
      FreightOrderStatus: { ...found.data.ConsignmentInfo.FreightOrderStatus, Id } } } }, 'TEST0000000001').orderStage;
    expect([1, 15, 30, 60, 80, 95, 99, 1234].map(statusOf)).toEqual(['exception', 'registered', 'accepted', 'in_transit', 'out_for_delivery', undefined, 'delivered', undefined]);
  });

  it('reads the empty record as not found, a consignment without events as no history, and another number as inconclusive', () => {
    expect(() => parseVeoyConsignment(missing, 'ZZ9999999999999999')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(parseVeoyConsignment(found, ' test 0000000001 ')).toEqual(consignment);
    expect(() => parseVeoyConsignment(found, 'TEST0000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // A package's SSCC matches with or without its 00.
    const parcel = { ...found, data: { ...found.data, IsPackageSearch: true, ConsignmentInfo: { ...found.data.ConsignmentInfo,
      Package: { ...found.data.ConsignmentInfo.Package, Id: '88', PackageNo: '00370000000000000017' } } } };
    expect(parseVeoyConsignment(parcel, '370000000000000017')).toMatchObject({ isPackageSearch: true, packageNo: '00370000000000000017' });
    expect(() => parseVeoyEvents(noEvents, consignment)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseVeoyConsignment({ data: {}, exception: { name: 'ServerException' } }, 'TEST0000000001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read, an action whose version changed, and a tenant the app no longer knows', () => {
    const changed = { versionInfo: { hasModuleVersionChanged: false, hasApiVersionChanged: true }, data: {} };
    for (const body of [null, [], { data: {} }, changed, withConsignment({ Id: 'x' }), { ...found, data: { ...found.data, IsPackageSearch: 'no' } }]) {
      expect(() => parseVeoyConsignment(body, 'TEST0000000001'), JSON.stringify(body).slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    for (const body of [changed, { data: { OutEventList: {} } }, withEvents(['x']), withEvents([event({ DateTimeOfEvent: '14.03.2026 10:02' })]),
      withEvents([event({ DateTimeOfEvent: '2026-02-30T10:02:00Z' })])]) {
      expect(() => parseVeoyEvents(body, consignment), JSON.stringify(body).slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseVeoyTenant({ ...tenant, data: { TenantId: 0 } })).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it("follows the page's four actions with the anonymous token and cookies, and treats other HTTP answers as an unavailable tracker", async () => {
    const fetcher = app(missing);
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'zz 9999 9999 9999 9999' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('ZZ9999999999999999')).resolves.toEqual({ known: false });
    expect(fetcher.mock.calls.slice(0, 3).map(([url]) => String(url))).toEqual([TENANT_URL, SWITCH_URL, SEARCH_URL]);
    const [, init] = fetcher.mock.calls[2]!;
    expect(init!.headers).toMatchObject({ 'X-CSRFToken': 'T6C+9iB49TLra4jEsMeSckDMNhQ=', Cookie: 'nr2Users=crf%3dtoken' });
    expect(JSON.parse(String(init!.body)).screenData.variables).toMatchObject({ txt_Search: 'ZZ9999999999999999', IsPublicSearch: true, TenantGUID: TENANT_GUID });
    expect(JSON.parse(String(fetcher.mock.calls[1]![1]!.body)).inputParameters).toEqual({ TenantId: 170 });

    const answered = app(found);
    await expect(adapter(environment(answered)).track({ number: 'TEST0000000001' })).resolves.toMatchObject({ status: 'delivered' });
    const [eventsUrl, eventsInit] = answered.mock.calls[3]!;
    expect(String(eventsUrl)).toBe(EVENTS_URL);
    expect(JSON.parse(String(eventsInit!.body)).screenData.variables).toMatchObject({ FoundConsignmentId: '4100001', IsPackageSearch: false, IsPublicSearch: true });

    for (const number of ['TEST;0001', 'ABCDEFGH', 'T1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'transport' });
    const blocked = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html><title>Access Denied</title></html>', { status: 403 }));
    await expect(adapter(environment(blocked)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'challenge' });
    const page = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html><body>Maintenance</body></html>', { status: 200 }));
    await expect(adapter(environment(page)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'schema' });
  });

  it("starts over with the versions the page's scripts name once an action says the page was rebuilt, and keeps them", async () => {
    const changed = { versionInfo: { hasModuleVersionChanged: true, hasApiVersionChanged: true }, data: {} };
    const route = (url: string) => url.slice(url.indexOf('screenservices/'));
    const call = (url: string, version: string) => `controller.callServerAction("${route(url)}", "${version}", {}, options);`;
    const scripts = new Map([
      [SEARCH_SCRIPT, [call(TENANT_URL, 'tenantVersion0000000001'), call(SWITCH_URL, 'switch+Version/00000002'), call(SEARCH_URL, 'search_Version-00000003')].join('\n')],
      [EVENTS_SCRIPT, call(EVENTS_URL, 'eventsVersion0000000004')],
    ]);
    const current = new Map([[TENANT_URL, 'tenantVersion0000000001'], [SWITCH_URL, 'switch+Version/00000002'], [SEARCH_URL, 'search_Version-00000003'],
      [EVENTS_URL, 'eventsVersion0000000004']]);
    const replies = new Map<string, unknown>([[TENANT_URL, tenant], [SWITCH_URL, switched], [SEARCH_URL, found], [EVENTS_URL, events]]);
    const rebuilt = (named: Map<string, string>) => vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      const target = String(url);
      if (scripts.has(target)) return new Response(scripts.get(target), { status: 200 });
      const version = JSON.parse(String(init!.body)).versionInfo.apiVersion;
      return new Response(JSON.stringify(version === named.get(target) ? replies.get(target) : changed), { status: 200 });
    });
    const fetcher = rebuilt(current);
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'TEST0000000001' })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([TENANT_URL, SEARCH_SCRIPT, EVENTS_SCRIPT, TENANT_URL, SWITCH_URL, SEARCH_URL, EVENTS_URL]);
    await expect(tracker.track({ number: 'TEST0000000001' })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher.mock.calls).toHaveLength(11);

    // Versions the app still refuses, or a script that names none, leave the changed app as the answer.
    const refused = rebuilt(new Map());
    await expect(adapter(environment(refused)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'schema' });
    expect(refused.mock.calls).toHaveLength(4);
    scripts.set(EVENTS_SCRIPT, 'define([], function () {});');
    await expect(adapter(environment(rebuilt(current))).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'schema' });
  });
});
