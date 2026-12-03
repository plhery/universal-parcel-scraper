import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { AdapterFactory } from '../core/adapter/index.js';
import { recognitionCandidates } from '../core/catalog/recognition.js';
import { STATUS_MAPS } from '../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../core/detection/index.js';
import { languageStageStatus } from '../core/status/index.js';
import { NOOP_RECORDER } from '../core/telemetry/index.js';
import { parseXpresion, xpresionNumber, type XpresionTenant } from '../carriers/airwings-india/xpresion.js';

/** One Xpresion tenant whose found reply is synthetic: no public number of its own finds a shipment. */
type Row = Record<string, unknown>;
type Reply = { Response: { [field: string]: unknown; Tracking: Row[]; Events: Row[] } };

export interface XpresionTenantCase {
  readonly tenant: XpresionTenant;
  readonly adapter: AdapterFactory;
  /** The carrier's fixtures folder, holding the synthetic `found.json` and the live `not-found.json`. */
  readonly fixtures: URL;
  /** The synthetic shipment's invented number. */
  readonly number: string;
  /** The invented number whose live reply is `not-found.json`. */
  readonly unknown: string;
  /** The tracking page the request names as its referrer for `number`. */
  readonly referer: string;
}

/**
 * The cases every such tenant answers alike: the request its page makes, the scans and forwarding
 * number of the synthetic reply in the tenant's own fields, the identity check, and the failures.
 */
export function describeXpresionTenant({ tenant, adapter, fixtures, number, unknown, referer }: XpresionTenantCase): void {
  const read = (name: string) => readFileSync(new URL(`${name}.json`, fixtures), 'utf8');
  const fixture = () => JSON.parse(read('found')) as Reply;
  const changed = (edit: (data: Reply) => void) => { const data = fixture(); edit(data); return JSON.stringify(data); };
  const parse = (body: string, raw = number) => parseXpresion(tenant, body, raw, 200);
  const response = (body: string, status = 200, headers: HeadersInit = { 'Content-Type': 'application/json; charset=utf-8' }) => new Response(body, { status, headers });
  const carrier = (fetcher: typeof fetch, recorder = NOOP_RECORDER) => adapter({ fetcher, recorder, env: {}, trawl: null, browserExecutablePath: null, userAgent: 'SyntheticHost/1' });
  const forwarding = tenant.forwarding;

  describe(`${tenant.name} Xpresion lookup`, () => {
    it('posts the air waybill with the page’s visitor login, once, with the supplied transport', async () => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(read('found')));
      const recorder = { ...NOOP_RECORDER, step: vi.fn() };
      const spaced = `${number.slice(0, 2).toLowerCase()} ${number.slice(2, 6)}-${number.slice(6)}`;
      const result = await carrier(fetcher, recorder).track({ number: spaced }, { budgetMs: 4000 });
      expect(result.events).toHaveLength(3);
      expect(fetcher).toHaveBeenCalledOnce();
      const [url, init] = fetcher.mock.calls[0]!;
      expect(url).toBe(tenant.endpoint);
      expect(JSON.parse(init!.body as string)).toEqual({ ...tenant.visitor, AWBNo: number, ...(tenant.request ?? { Type: 'A', RequiredUrl: 'yes' }) });
      expect(init).toMatchObject({ method: 'POST', signal: expect.any(AbortSignal) as unknown, headers: { 'Content-Type': 'application/json',
        Origin: tenant.origin, Referer: referer, 'User-Agent': 'SyntheticHost/1' } });
      expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: tenant.carrier, step: 'direct', outcome: 'ok' }));
    });

    it('reads the scans newest first on wall clocks, the destination and the forwarding carrier', () => {
      const result = parse(read('found'));
      expect(result).toMatchObject({ status: languageStageStatus('in_transit'), current_stage: 'in_transit', last_status_text: 'Synthetic arrival at destination',
        provider_code: 'AR', last_update: null, last_update_local: '2026-03-05T10:15:00', expected_delivery: null, destination_country: 'GB',
        delivery_carrier: 'ups', delivery_tracking_number: '1Z999AA10123456784', unread_estimates: ['Tracking.ExpectedDeliveryDate'] });
      expect(result.events!.map((event) => event.local_time)).toEqual(['2026-03-05T10:15:00', '2026-03-03T22:30:00', '2026-03-02T17:42:00']);
      expect(result.events!.at(-1)).toEqual({ local_time: '2026-03-02T17:42:00', location: 'MUMBAI', description: 'Shipment Picked Up',
        stage: 'accepted', stage_source: 'wording:language' });
      expect(result.events![1]).not.toHaveProperty('provider_code');
      expect(JSON.stringify(result)).not.toMatch(/PRIVATE|1\.5/);
    });

    it('reads an oldest-first reply newest first, drops repeats and dates a delivery', () => {
      const delivered = changed((d) => {
        d.Response.Events.unshift({ EventDate: '06/03/2026', EventTime: '0901', Location: 'LONDON', Status: 'DELIVERED', Excp_Code: 'OK' });
        d.Response.Events.reverse();
        d.Response.Events.push(d.Response.Events.at(-1)!);
      });
      const result = parse(delivered);
      expect(result).toMatchObject({ current_stage: 'delivered', last_status_text: 'DELIVERED', last_update_local: '2026-03-06T09:01:00' });
      expect(result.events).toHaveLength(4);
      expect(result.unread_estimates).toBeUndefined();
    });

    it('names a forwarding carrier only when its number has that carrier’s shape', () => {
      const forwarded = (edit: (shipment: Record<string, unknown>) => void) => parse(changed((d) => edit(d.Response.Tracking[0]!)));
      expect(forwarded((s) => { s[forwarding.number] = 'ABCD12345'; })).toMatchObject({ delivery_tracking_number: 'ABCD12345' });
      expect(forwarded((s) => { s[forwarding.number] = 'ABCD12345'; }).delivery_carrier).toBeUndefined();
      expect(forwarded((s) => { s[forwarding.name] = ''; s[forwarding.link] = ''; }).delivery_carrier).toBeUndefined();
      expect(forwarded((s) => { s[forwarding.name] = ''; })).toMatchObject({ delivery_carrier: 'ups' });
      for (const reference of ['', 'AB', number, null]) {
        const result = forwarded((s) => { s[forwarding.number] = reference; });
        expect(result.delivery_tracking_number).toBeUndefined();
        expect(result.delivery_carrier).toBeUndefined();
      }
    });

    it('keeps the forwarding number of a shipment listed without scans', () => {
      for (const events of [[], null]) {
        expect(() => parse(changed((d) => { (d.Response as Row).Events = events; }))).toThrowError(expect.objectContaining({
          name: 'NoHistoryError', reason: 'listed', deliveryCarrier: 'ups', deliveryTrackingNumber: '1Z999AA10123456784' }));
      }
    });

    it('binds the shipment to the number asked', () => {
      const other = `${number.slice(0, -1)}${number.endsWith('9') ? '8' : '9'}`;
      for (const body of [changed((d) => { d.Response.Tracking[0]!.AWBNo = other; }), changed((d) => { (d.Response as Row).Tracking = [null]; }),
        changed((d) => { delete d.Response.Tracking[0]!.AWBNo; })]) {
        expect(() => parse(body)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
      }
      expect(parse(changed((d) => { d.Response.Tracking[0]!.AWBNo = `${number.slice(0, 2).toLowerCase()}-${number.slice(2)}`; })).events).toHaveLength(3);
    });

    it('rejects a malformed scan, clock or envelope', () => {
      for (const body of [changed((d) => { d.Response.Events[0]!.EventDate = '31/02/2026'; }), changed((d) => { d.Response.Events[0]!.EventTime = '2400'; }),
        changed((d) => { d.Response.Events[0]!.EventTime = '10:15'; }), changed((d) => { d.Response.Events[0]!.Status = ''; }),
        changed((d) => { d.Response.Events[0]!.Excp_Code = 'A B'; }), changed((d) => { d.Response.Events[0]!.Location = 4; }),
        changed((d) => { (d.Response.Events as unknown[])[0] = null; }), changed((d) => { (d.Response as Row).Events = {}; }),
        changed((d) => { (d.Response as Row).Tracking = null; }), changed((d) => { (d as Row).Response = null; }), '[]']) {
        expect(() => parse(body)).toThrowError(expect.objectContaining({ kind: 'schema' }));
      }
    });

    it('reads the service’s own missing-shipment reply as not found, and other refusals and pages as failures', () => {
      expect(() => parse(read('not-found'), unknown)).toThrowError(expect.objectContaining({ kind: 'not_found' }));
      expect(() => parse(changed((d) => { d.Response.ErrorDisc = 'Invalid UserID or Password'; })))
        .toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
      expect(() => parse(`<!doctype html><title>${tenant.name}</title>`)).toThrowError(expect.objectContaining({ kind: 'schema' }));
      expect(() => parse('<html><head><title>Just a moment...</title></head></html>')).toThrowError(expect.objectContaining({ kind: 'challenge' }));
    });

    it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [404, 'transport']] as const)('preserves HTTP %i without another request', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response('', status, { 'retry-after': '60' }));
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind, ...(status === 429 ? { retryAfterMs: 60_000 } : {}) });
      expect(fetcher).toHaveBeenCalledOnce();
    });

    it('honors cancellation before I/O and in a pending request', async () => {
      const before = new AbortController(); before.abort(); const never = vi.fn<typeof fetch>();
      await expect(carrier(never).track({ number }, { signal: before.signal })).rejects.toThrow();
      expect(never).not.toHaveBeenCalled();
      const during = new AbortController();
      const fetcher: typeof fetch = async (_url, init) => new Promise((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true }); during.abort(new Error('synthetic cancellation'));
      });
      await expect(carrier(fetcher).track({ number }, { signal: during.signal })).rejects.toThrow('synthetic cancellation');
    });

    it('takes an air waybill as printed, offers no number rule and stages scans by the shared wording rules', () => {
      for (const raw of ['', 'AB123', `${number.slice(0, 2)}/${number.slice(2)}`, 'A'.repeat(31)]) expect(() => xpresionNumber(tenant, raw), raw).toThrow();
      expect(xpresionNumber(tenant, ` ${number.toLowerCase()} `)).toBe(number);
      expect(tenant.page(number)).toBe(referer);
      expect(detectCarrierMatch(number).candidates ?? []).not.toContain(tenant.carrier);
      expect(recognitionCandidates(number).map((candidate) => candidate.carrier)).not.toContain(tenant.carrier);
      expect(tenant.stage('', 'Out for Delivery')).toMatchObject({ stage: 'out_for_delivery' });
      expect(tenant.stage('', 'Synthetic step')).toBeNull();
      expect(STATUS_MAPS).not.toHaveProperty(tenant.carrier);
    });
  });
}
