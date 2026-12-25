import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SchemaError, InvalidInputError } from '../../core/errors/index.js';
import {
  normalizeCttTrackingNumber,
  cttTrackingUrl,
  parseCttTrackingResponse,
  CttTracker,
  CttMaintenanceError,
} from './adapter.js';
import { viewerText } from '../../testing/viewerText.js';
import { CTT_POINTS, cttPointSearch } from './points.js';
import { classifyCttStatus, statusMap } from './status.js';

// All identifiers and timestamps below are synthetic. Portuguese status labels
// reuse the vendor's fixed texts observed live on a delivered parcel, so
// classification exercises production wording rather than paraphrases.
const TRACKING_NUMBER = 'RL000000005PT';
const DELIVERED = JSON.parse(
  readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;
const CAPABILITIES = (JSON.parse(
  readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'),
) as { capabilities: string[] }).capabilities;
const SCREEN_SCRIPT = [
  'callDataAction("DataActionGetObjectEventsByInputObjectCode", "screenservices/x", "apiv-track-1", function (b) {}',
  'callDataAction("DataActionCheckIPLocked", "screenservices/x", "apiv-maint-1", function (b) {}',
].join('\n');

function record(overrides: Record<string, unknown> = {}) {
  return { ...structuredClone(DELIVERED), ...overrides };
}

function jsonResponse(value: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(typeof value === 'string' ? value : JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

interface CttScenario {
  record?: Record<string, unknown> | null;
  maintenance?: unknown;
  staleFirst?: boolean;
  noCookie?: boolean;
  calls?: string[];
}

/** Programmable stand-in for the OutSystems session flow. */
function mockCttFlow(scenario: CttScenario) {
  const calls: string[] = [];
  scenario.calls = calls;
  let trackCalls = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${url}`);
    if (url.includes('moduleversioninfo')) return jsonResponse({ versionToken: 'mv-1' });
    if (url.includes('moduleinfo')) {
      return jsonResponse({ manifest: { urlVersions: { '/CustomerArea/scripts/CustomerArea.CustomerArea.PublicArea_Detail.mvc.js': '?s-1' } } });
    }
    if (url.includes('.mvc.js')) return new Response(SCREEN_SCRIPT, { headers: { 'Content-Type': 'application/javascript' } });
    if (url.includes('DataActionCheckIPLocked')) {
      return jsonResponse({ data: { IsMaintenance: scenario.maintenance ?? false }, versionInfo: {} });
    }
    if (url.includes('DataActionGetObjectEventsByInputObjectCode')) {
      trackCalls += 1;
      const headers = new Headers(init?.headers);
      if (!headers.get('Cookie')) {
        if (scenario.noCookie) return new Response('{}', { status: 403 });
        return new Response('{}', {
          status: 403,
          headers: { 'Set-Cookie': 'nr2Users=crf%3dTOKEN123%3buid%3d0%3bunm%3d; Path=/' },
        });
      }
      if (headers.get('X-CSRFToken') !== 'TOKEN123') {
        return new Response('{}', { status: 403 });
      }
      if (scenario.staleFirst && trackCalls === 2) {
        return jsonResponse({ versionInfo: { hasModuleVersionChanged: false, hasApiVersionChanged: true }, data: {} });
      }
      return jsonResponse({
        versionInfo: { hasModuleVersionChanged: false, hasApiVersionChanged: false },
        data: { ObjectEventsFromQuery: scenario.record === undefined ? record() : scenario.record },
      });
    }
    throw new Error(`unexpected request ${method} ${url}`);
  });
  return { trackCalls: () => trackCalls };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('CTT tracking normalization', () => {
  it('accepts checksum-valid S10 numbers, mail from abroad included, and rejects the rest', () => {
    expect(normalizeCttTrackingNumber('rl000000005pt')).toBe(TRACKING_NUMBER);
    expect(normalizeCttTrackingNumber('RL402552798PT')).toBe('RL402552798PT');
    expect(normalizeCttTrackingNumber('LT 000 000 005 GB')).toBe('LT000000005GB');
    for (const raw of ['RL000000006PT', 'LT000000006GB', 'LT000000005G1', '12345', '']) {
      expect(() => normalizeCttTrackingNumber(raw)).toThrow(InvalidInputError);
    }
    expect(cttTrackingUrl(TRACKING_NUMBER)).toBe(
      'https://www.ctt.pt/feapl_2/app/open/objectSearch/objectSearch.jspx?objects=RL000000005PT',
    );
  });
});

describe('CTT response parsing', () => {
  it('returns delivered history newest-first with identity binding', () => {
    const result = parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record() } }, TRACKING_NUMBER);
    expect(result).toMatchObject({
      status: 'delivered',
      current_stage: 'delivered',
      last_status_text: 'Delivered parcel',
      last_update: '2026-01-04T14:46:00+00:00',
      expected_delivery: null,
    });
    expect(result.events?.map((event) => [event.description, event.stage, event.time])).toEqual([
      ['Delivered parcel', 'delivered', '2026-01-04T14:46:00+00:00'],
      ['Shipment accepted', 'accepted', '2026-01-01T08:00:00+00:00'],
    ]);
  });

  describe('scan clocks', () => {
    /** The clock of one scan of a parcel for `recipient`, as the result keeps it. */
    function scanAt(DateTime: string, Local: string, EventCode = 'EMB', recipient = 'PT') {
      const [scan] = parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({ RecipientCountryCode: recipient,
        Events: { List: [{ DateTime, State: 'X', StateId: 11, Event: 'Wording', EventCode, Local }] } }) } }, TRACKING_NUMBER).events!;
      return scan!.time ?? `local ${String(scan!.local_time)}`;
    }

    it("reads CTT's Z as the wall clock of the Portuguese site that scanned", () => {
      expect(scanAt('2026-08-31T20:53:13Z', 'PTEXAA - (OUTRO) EXAMPLE')).toBe('2026-08-31T20:53:13+01:00');
      expect(scanAt('2026-08-29T11:46:23Z', 'Centro operacional Example')).toBe('2026-08-29T11:46:23+01:00');
      expect(scanAt('2026-08-28T10:34:52Z', '0000000 - (PC) Ponto CTT Example 2000')).toBe('2026-08-28T10:34:52+01:00');
      // The Azores keep an hour less, by postcode or by a town only the islands have.
      expect(scanAt('2026-08-28T10:34:52Z', 'Centro operacional 9580 Example')).toBe('2026-08-28T10:34:52+00:00');
      expect(scanAt('2026-08-28T10:34:52Z', 'Loja CTT Ponta Delgada')).toBe('2026-08-28T10:34:52+00:00');
      // An unlocated scan of a parcel that stays in Portugal is CTT's.
      expect(scanAt('2026-08-28T10:13:58Z', '', 'EMO')).toBe('2026-08-28T10:13:58+01:00');
    });

    it("reads a partner post's scans of a parcel abroad on the destination's clock, or keeps CTT's Z", () => {
      expect(scanAt('2026-08-04T13:29:00Z', '12345', 'EDG', 'IT')).toBe('2026-08-04T13:29:00+02:00');
      expect(scanAt('2026-08-04T14:46:00Z', 'EX12345', 'EMI', 'IT')).toBe('2026-08-04T14:46:00+02:00');
      // In a destination with several clocks only a scan sent without Z stays a wall time.
      expect(scanAt('2026-08-04T13:29:00Z', '12345', 'EDG', 'US')).toBe('2026-08-04T13:29:00Z');
      expect(scanAt('2026-08-04T13:29:00', '12345', 'EDG', 'US')).toBe('local 2026-08-04T13:29:00');
      // CTT's own scans of the same parcel stay on Portugal's clock.
      expect(scanAt('2026-08-01T11:10:15Z', 'PTEXAA - (OUTRO) EXAMPLE', 'EMC', 'IT')).toBe('2026-08-01T11:10:15+01:00');
      expect(scanAt('2026-08-01T10:13:58Z', '', 'EMO', 'IT')).toBe('2026-08-01T10:13:58+01:00');
    });

    it("reads a scan placed by a town and its country on that country's clock, whatever its event code", () => {
      expect(scanAt('2026-11-10T02:15:00Z', 'Koeln - DE', 'EMB', 'FR')).toBe('2026-11-10T02:15:00+01:00');
      expect(scanAt('2026-11-10T08:05:00Z', 'Lyon - FR', 'EMB', 'FR')).toBe('2026-11-10T08:05:00+01:00');
      expect(scanAt('2026-11-09T21:40:00Z', 'Evora - PT', 'EMF', 'FR')).toBe('2026-11-09T21:40:00+00:00');
      expect(scanAt('2026-11-09T21:40:00Z', 'Ponta Delgada - PT', 'EMF', 'FR')).toBe('2026-11-09T21:40:00-01:00');
      // A country of several clocks gives none, and one of CTT's own sites stays in Portugal.
      expect(scanAt('2026-11-10T08:05:00Z', 'Example - US', 'EMF', 'US')).toBe('2026-11-10T08:05:00Z');
      expect(scanAt('2026-11-10T08:05:00Z', 'Loja CTT Example - ES')).toBe('2026-11-10T08:05:00+00:00');
    });

    it("reads every scan at a site of the destination post on that post's clock", () => {
      const result = parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({ RecipientCountryCode: 'ES',
        Events: { List: [
          { DateTime: '2026-11-12T12:30:00Z', StateId: 12, Event: 'Delivered', EventCode: 'EMI', Local: 'Example Nord' },
          { DateTime: '2026-11-12T10:20:00Z', StateId: 7, Event: 'Out for delivery', EventCode: 'EMZ', Local: 'Example Nord' },
          { DateTime: '2026-11-12T05:10:00Z', StateId: 11, Event: 'Arrived', EventCode: 'EMB', Local: 'Example Nord' },
          { DateTime: '2026-11-11T19:00:00Z', StateId: 11, Event: 'Left', EventCode: 'EMB', Local: 'CO Example' },
        ] } }) } }, TRACKING_NUMBER);
      expect(result.events?.map(event => event.time)).toEqual(['2026-11-12T12:30:00+01:00', '2026-11-12T10:20:00+01:00',
        '2026-11-12T05:10:00+01:00', '2026-11-11T19:00:00+00:00']);
    });

    it("reads the origin post's scans of mail from abroad on the origin's clock", () => {
      /** The clock of one scan of an inbound item issued in `issuer`, as the result keeps it. */
      function inboundAt(DateTime: string, Local: string, EventCode: string, issuer: string, SenderCountryCode = '') {
        const number = `LT000000005${issuer}`;
        const [scan] = parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({ ObjectCode: number,
          RecipientCountryCode: 'PT', SenderCountryCode,
          Events: { List: [{ DateTime, State: 'X', StateId: 11, Event: 'Wording', EventCode, Local }] } }) } }, number).events!;
        return scan!.time ?? `local ${String(scan!.local_time)}`;
      }
      // Posting and export: the country that issued the number, or the sender's when the record names one.
      expect(inboundAt('2026-10-06T17:53:00Z', 'EXAMPLE MC', 'EMA', 'CN')).toBe('2026-10-06T17:53:00+08:00');
      expect(inboundAt('2026-10-07T06:32:00Z', 'CNEXAA - (OUTRO) EXAMPLE', 'EMC', 'CN')).toBe('2026-10-07T06:32:00+08:00');
      expect(inboundAt('2026-10-06T17:53:00Z', 'EXAMPLE MC', 'EMA', 'CN', 'JP')).toBe('2026-10-06T17:53:00+09:00');
      // An origin with several clocks keeps CTT's Z.
      expect(inboundAt('2026-10-06T17:53:00Z', 'EXAMPLE MC', 'EMA', 'US')).toBe('2026-10-06T17:53:00Z');
      // Arrival, customs and delivery in Portugal are CTT's.
      expect(inboundAt('2026-10-12T07:13:04Z', 'PTEXAB - (OUTRO) EXAMPLE', 'EMD', 'CN')).toBe('2026-10-12T07:13:04+01:00');
      expect(inboundAt('2026-10-12T08:37:39Z', 'PTEXAE - (CTC) EXAMPLE', 'EDB', 'CN')).toBe('2026-10-12T08:37:39+01:00');
      // A return's arrival back at the origin's office of exchange is on the origin's clock.
      expect(inboundAt('2026-11-07T10:27:00Z', 'SGEXAA - (OUTRO) EXAMPLE', 'EMD', 'SG')).toBe('2026-11-07T10:27:00+08:00');
      // An office of another country stays on Portugal's clock.
      expect(inboundAt('2026-11-07T10:27:00Z', 'SGEXAA - (OUTRO) EXAMPLE', 'EMD', 'CN')).toBe('2026-11-07T10:27:00+00:00');
    });

    it("reads mail from abroad arriving back at its origin's office of exchange as returned", () => {
      const number = 'LT000000005SG';
      const parse = (office: string) => parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({ ObjectCode: number,
        RecipientCountryCode: 'PT', Events: { List: [
          { DateTime: '2026-11-07T10:27:00Z', State: 'X', StateId: 11, Event: 'Arrived', EventCode: 'EMD', Local: `${office} - (OUTRO) EXAMPLE` },
          { DateTime: '2026-11-03T09:00:00Z', State: 'X', StateId: 11, Event: 'Dispatched', EventCode: 'EMC', Local: 'PTEXAB - (OUTRO) EXAMPLE' },
          { DateTime: '2026-10-30T08:00:01Z', State: 'X', StateId: 3, Event: 'Import cancelled', EventCode: 'EDX', Local: 'PTEXAE - (CTC) EXAMPLE' },
          { DateTime: '2026-10-30T08:00:00Z', State: 'X', StateId: 11, Event: 'Arrived', EventCode: 'EMD', Local: 'PTEXAE - (CTC) EXAMPLE' },
          { DateTime: '2026-10-28T06:00:00Z', State: 'X', StateId: 11, Event: 'Dispatched', EventCode: 'EMC', Local: 'SGEXAB - (OUTRO) EXAMPLE' },
        ] } }) } }, number);
      const back = parse('SGEXAA');
      expect(back).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Arrived' });
      expect(back.events![0]).toMatchObject({ stage: 'returned', provider_leg: 'return' });
      expect(back.events!.slice(1).map((event) => event.stage)).toEqual(['in_transit', undefined, 'in_transit', 'in_transit']);
      expect(back.events!.slice(1).some((event) => 'provider_leg' in event)).toBe(false);
      // An office of exchange of another country is no return.
      const onward = parse('CNEXAA');
      expect(onward).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
      expect(onward.events!.some((event) => 'provider_leg' in event)).toBe(false);
    });

    it("reads a CTT Express agency's scans and the acceptance just before them on Madrid's clock", () => {
      const result = parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({ RecipientCountryCode: 'PT',
        Events: { List: [
          { DateTime: '2026-10-21T09:18:36Z', State: 'X', StateId: 7, Event: 'Out for delivery', EventCode: 'EMZ', Local: '0000000 - (CO) C.O. EXAMPLE' },
          { DateTime: '2026-10-20T19:12:27Z', State: 'X', StateId: 11, Event: 'Arrived', EventCode: 'EMB', Local: '009999 - (PL) CENTRO DE TRATAMIENTO ADUANERO' },
          { DateTime: '2026-10-20T19:12:26Z', State: 'X', StateId: 2, Event: 'Accepted', EventCode: 'EMA', Local: '' },
          { DateTime: '2026-10-08T11:04:51Z', State: 'X', StateId: 1, Event: 'Information received', EventCode: 'EMO', Local: '' },
        ] } }) } }, TRACKING_NUMBER);
      expect(result.events?.map((event) => [event.description, event.time])).toEqual([
        ['Out for delivery', '2026-10-21T09:18:36+01:00'],
        ['Arrived', '2026-10-20T19:12:27+02:00'],
        ['Accepted', '2026-10-20T19:12:26+02:00'],
        ['Information received', '2026-10-08T11:04:51+01:00'],
      ]);
      // The shipment record CTT Express sends, which CTT places in Madrid, keeps Madrid's clock too.
      expect(scanAt('2026-10-08T09:55:27Z', 'Madrid')).toBe('2026-10-08T09:55:27+02:00');
    });

    it('reads a scan at a Spanish provincial capital named bare, and the acceptance just before it, on Spain\'s clock', () => {
      const result = parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({ RecipientCountryCode: 'PT',
        Events: { List: [
          { DateTime: '2026-11-12T19:40:05Z', State: 'X', StateId: 11, Event: 'Arrived', EventCode: 'EMB', Local: 'Centro Operacional Example' },
          { DateTime: '2026-11-11T15:02:47Z', State: 'X', StateId: 11, Event: 'Arrived', EventCode: 'EMB', Local: 'BARCELONA' },
          { DateTime: '2026-11-11T15:02:46Z', State: 'X', StateId: 2, Event: 'Accepted', EventCode: 'EMA', Local: '' },
          { DateTime: '2026-11-03T08:41:13Z', State: 'X', StateId: 1, Event: 'Information received', EventCode: 'EMO', Local: 'Barcelona' },
          { DateTime: '2026-11-03T07:50:58Z', State: 'X', StateId: 1, Event: 'Information received', EventCode: 'EMO', Local: '' },
        ] } }) } }, TRACKING_NUMBER);
      expect(result.events?.map((event) => [event.description, event.time])).toEqual([
        ['Arrived', '2026-11-12T19:40:05+00:00'],
        // CTT Express's own tracker dates its dispatch and its shipment record an hour before these digits.
        ['Arrived', '2026-11-11T15:02:47+01:00'],
        ['Accepted', '2026-11-11T15:02:46+01:00'],
        // CTT's own record of the information, with no place and no CTT Express scan after it, stays on Lisbon's clock.
        ['Information received', '2026-11-03T07:50:58+00:00'],
        ['Information received', '2026-11-03T08:41:13+01:00'],
      ]);
      // A delivery round in Spain, and the Canary Islands' capitals an hour behind the mainland.
      expect(scanAt('2026-11-02T09:15:30Z', 'Valladolid', 'EMZ')).toBe('2026-11-02T09:15:30+01:00');
      expect(scanAt('2026-11-02T09:15:30Z', 'Las Palmas de Gran Canaria')).toBe('2026-11-02T09:15:30+00:00');
      expect(scanAt('2026-08-02T09:15:30Z', 'Santa Cruz de Tenerife')).toBe('2026-08-02T09:15:30+01:00');
      // CTT Express's hub by Murcia is no capital; Portugal's town is spelt otherwise.
      expect(scanAt('2026-11-02T09:15:30Z', 'Alcantarilla', 'EMO')).toBe('2026-11-02T09:15:30+01:00');
      expect(scanAt('2026-11-02T09:15:30Z', 'Alcantarilha', 'EMO')).toBe('2026-11-02T09:15:30+00:00');
      // A Portuguese town stays on Lisbon's clock, and a capital's name on a parcel bound elsewhere keeps that country's.
      expect(scanAt('2026-11-02T09:15:30Z', 'Example')).toBe('2026-11-02T09:15:30+00:00');
      expect(scanAt('2026-11-02T09:15:30Z', 'Valencia', 'EMI', 'VE')).toBe('2026-11-02T09:15:30-04:00');
      // A code of CTT's own sites, or a Ponto CTT, stays on Portugal's clock.
      expect(scanAt('2026-10-20T19:12:27Z', '000000 - (PC) Ponto CTT Example')).toBe('2026-10-20T19:12:27+01:00');
      expect(scanAt('2026-10-20T19:12:27Z', '0099999 - (CO) C.O. EXAMPLE')).toBe('2026-10-20T19:12:27+01:00');
    });

    it("reads a CTT Express centre CTT names C.O. on Madrid's clock, and gives each site's name without its number and kind", () => {
      // CTT Express's own tracker dates a scan at such a centre an hour before CTT's digits in winter.
      expect(scanAt('2026-12-09T15:49:46Z', '009999 - (PL) C.O. EXAMPLE')).toBe('2026-12-09T15:49:46+01:00');
      // CO without stops is one of CTT's centres in Portugal under that kind, at CTT Express's instant: Lisbon's
      // clock, or the Azores' for a centre there.
      expect(scanAt('2026-12-09T15:49:46Z', '009999 - (PL) CO EXAMPLE')).toBe('2026-12-09T15:49:46+00:00');
      expect(scanAt('2026-07-09T15:49:46Z', '009999 - (PL) CO EXAMPLE')).toBe('2026-07-09T15:49:46+01:00');
      expect(scanAt('2026-12-09T15:49:46Z', '009999 - (PL) CO PONTA DELGADA')).toBe('2026-12-09T15:49:46-01:00');
      // CTT's own C.O. and Ponto CTT stay on Lisbon's clock, whatever their number.
      expect(scanAt('2026-12-09T15:49:46Z', '009999 - (CO) C.O. EXAMPLE')).toBe('2026-12-09T15:49:46+00:00');
      expect(scanAt('2026-12-09T15:49:46Z', '009999 - (PC) Ponto CTT Example')).toBe('2026-12-09T15:49:46+00:00');
      const places = (Local: string) => parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({ RecipientCountryCode: 'PT',
        Events: { List: [{ DateTime: '2026-12-09T15:49:46Z', State: 'X', StateId: 11, Event: 'Arrived', EventCode: 'EMB', Local }] } }) } },
      TRACKING_NUMBER).events![0]!.location;
      expect(places('009999 - (PL) C.O. EXAMPLE')).toBe('C.O. EXAMPLE');
      expect(places('009999 - (PL) CENTRO DE TRATAMIENTO ADUANERO')).toBe('CENTRO DE TRATAMIENTO ADUANERO');
      expect(places('9999999 - (CO) C.O. EXAMPLE')).toBe('C.O. EXAMPLE');
      expect(places('9999999 - (CDP) 9999 - Example 9999')).toBe('9999 - Example 9999');
      expect(places('9999999 - (PC) Ponto CTT Example (Example) 9999')).toBe('Ponto CTT Example (Example) 9999');
      expect(places('009999 - (OFC ) EXAMPLE .P 01')).toBe('EXAMPLE .P 01');
      // An office of exchange, by its UPU code, is its name too. A kind CTT has not been seen to use keeps the number.
      expect(places('PTEXAA - (OUTRO) EXAMPLE EMS')).toBe('EXAMPLE EMS');
      expect(places('PTEXAP - (CO) C.O. EXAMPLE (OEX)')).toBe('C.O. EXAMPLE (OEX)');
      expect(places('PTEXAA - (CDP) 0000 EXAMPLE')).toBe('0000 EXAMPLE');
      expect(places('9999999 - (XX) EXAMPLE')).toBe('9999999 - (XX) EXAMPLE');
    });

    it('dates a blank acceptance on the paired Canary Islands site clock', () => {
      const result = parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({ RecipientCountryCode: 'PT',
        Events: { List: [
          { DateTime: '2026-11-11T15:02:47Z', StateId: 11, Event: 'Arrived', EventCode: 'EMB', Local: 'Las Palmas' },
          { DateTime: '2026-11-11T15:02:46Z', StateId: 2, Event: 'Accepted', EventCode: 'EMA', Local: '' },
        ] } }) } }, TRACKING_NUMBER);
      expect(result.events?.map(event => event.time)).toEqual(['2026-11-11T15:02:47+00:00', '2026-11-11T15:02:46+00:00']);
    });

    it("tells no place for the data record, which names the office that filed it, but keeps that office's clock", () => {
      const result = parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({ RecipientCountryCode: 'PT',
        Events: { List: [
          { DateTime: '2026-11-20T19:12:27Z', State: 'X', StateId: 11, Event: 'Chegou ao centro operacional', EventCode: 'EMB', Local: '009999 - (PL) CENTRO DE TRATAMIENTO ADUANERO' },
          { DateTime: '2026-11-08T09:55:27Z', State: 'X', StateId: 1, Event: 'A informação sobre o envio foi recebida.', EventCode: 'EMO', Local: 'Madrid' },
        ] } }) } }, TRACKING_NUMBER);
      expect(result.events?.map((event) => [event.stage, event.location, event.time])).toEqual([
        ['in_transit', 'CENTRO DE TRATAMIENTO ADUANERO', '2026-11-20T19:12:27+01:00'],
        ['registered', '', '2026-11-08T09:55:27+01:00'],
      ]);
    });

    it('drops a bare office code as a place but keeps it for the clock', () => {
      const number = 'LT000000005ES';
      const result = parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({ ObjectCode: number, RecipientCountryCode: 'PT',
        Events: { List: [
          { DateTime: '2026-10-24T03:46:00Z', State: 'X', StateId: 11, Event: 'Forwarded', EventCode: 'EMC', Local: 'ESEXAA - (OUTRO) EXAMPLE AP' },
          { DateTime: '2026-10-23T18:22:00Z', State: 'X', StateId: 2, Event: 'Accepted', EventCode: 'EMA', Local: '9999999' },
          { DateTime: '2026-10-25T10:00:00Z', State: 'X', StateId: 11, Event: 'Arrived', EventCode: 'EMD', Local: '9500' },
          { DateTime: '2026-10-25T12:00:00Z', State: 'X', StateId: 12, Event: 'Delivered', EventCode: 'EMI', Local: '0000 0000' },
        ] } }) } }, number);
      expect(result.events?.map((event) => [event.description, event.location, event.time])).toEqual([
        ['Delivered', '', '2026-10-25T12:00:00+00:00'],
        // An Azores postcode still sets the clock.
        ['Arrived', '', '2026-10-25T10:00:00-01:00'],
        ['Forwarded', 'EXAMPLE AP', '2026-10-24T03:46:00+02:00'],
        ['Accepted', '', '2026-10-23T18:22:00+02:00'],
      ]);
    });

    it('takes any other offset as sent and orders wall times among instants', () => {
      expect(scanAt('2026-08-01T10:00:00+02:00', '12345', 'EDG', 'US')).toBe('2026-08-01T10:00:00+02:00');
      const result = parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({ RecipientCountryCode: 'US',
        Events: { List: [
          { DateTime: '2026-08-01T10:00:00Z', State: 'X', StateId: 2, Event: 'Accepted', EventCode: 'EMA', Local: 'Loja CTT Example' },
          { DateTime: '2026-08-09T09:00:00', State: 'X', StateId: 12, Event: 'Delivered parcel', EventCode: 'EMI', Local: '' },
        ] } }) } }, TRACKING_NUMBER);
      expect(result).toMatchObject({ current_stage: 'delivered', last_update: null, last_update_local: '2026-08-09T09:00:00' });
      expect(result.events?.map((event) => event.description)).toEqual(['Delivered parcel', 'Accepted']);
    });
  });

  it('maps every documented StateId and reports unmapped ones as unknown', () => {
    const cases: Array<[number, string, string]> = [
      [1, 'pending', 'registered'],
      [2, 'in_transit', 'accepted'],
      [5, 'exception', 'returned'],
      [6, 'exception', 'exception'],
      [7, 'out_for_delivery', 'out_for_delivery'],
      [8, 'in_transit', 'in_transit'],
      [10, 'in_transit', 'customs'],
      [11, 'in_transit', 'in_transit'],
      [12, 'delivered', 'delivered'],
      [13, 'exception', 'failed_attempt'],
      [14, 'out_for_delivery', 'ready_for_pickup'],
    ];
    for (const [stateId, status, stage] of cases) {
      expect(classifyCttStatus(stateId)).toEqual({ status, stage });
      const result = parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({
        Events: { List: [{ DateTime: '2026-01-04T14:46:00+00:00', State: 'X', StateId: stateId, Event: 'Wording', EventCode: 'EXX', Local: '' }] },
      }) } }, TRACKING_NUMBER);
      expect(result).toMatchObject({ status, current_stage: stage });
    }
    expect(classifyCttStatus(99)).toBeUndefined();
    // State 3 voids a scan and stays unmapped, but for the export CTT refused.
    expect(classifyCttStatus(3, 'Importação cancelada.')).toBeUndefined();
    expect(classifyCttStatus(3, 'A exportação do envio não foi autorizada.')).toEqual({ status: 'exception', stage: 'exception' });
    const unknown = parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({
      Events: { List: [{ DateTime: '2026-01-04T14:46:00+00:00', State: 'X', StateId: 99, Event: 'New wording', EventCode: 'EXX', Local: '' }] },
    }) } }, TRACKING_NUMBER);
    expect(unknown).toMatchObject({ status: 'unknown', last_status_text: 'New wording' });
    // No explicit mapping means no stage at all: the sync classifies the raw
    // wording and records where the final stage came from.
    expect(unknown.events?.[0]).toMatchObject({ description: 'New wording', provider_code: '99' });
    expect(unknown.events?.[0]?.stage).toBeUndefined();
  });

  it('binds the ObjectCode echo and rejects malformed envelopes', () => {
    expect(() => parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({ ObjectCode: 'RL000000006PT' }) } }, TRACKING_NUMBER))
      .toThrow(SchemaError);
    expect(() => parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({ ObjectCode: undefined }) } }, TRACKING_NUMBER))
      .toThrow(SchemaError);
    expect(() => parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({ Events: {} }) } }, TRACKING_NUMBER))
      .toThrow(SchemaError);
    expect(() => parseCttTrackingResponse({ data: {} }, TRACKING_NUMBER)).toThrow(SchemaError);
    expect(() => parseCttTrackingResponse(null, TRACKING_NUMBER)).toThrow(SchemaError);
  });

  it("keeps the first scans of a long history", () => {
    const List = Array.from({ length: 24 }, (_, hour) => ({ DateTime: `2026-11-10T${String(hour).padStart(2, '0')}:00:00Z`,
      StateId: hour ? 11 : 2, Event: hour ? 'Chegou ao centro operacional' : 'O envio foi aceite.', EventCode: hour ? 'EMB' : 'EMA', Local: '' }));
    const events = parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({ Events: { List } }) } }, TRACKING_NUMBER).events!;
    expect(events).toHaveLength(24);
    expect(events.at(-1)).toMatchObject({ stage: 'accepted', time: '2026-11-10T00:00:00+00:00' });
  });

  it('skips unusable rows without losing the shipment', () => {
    const result = parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({
      Events: { List: [
        { DateTime: '2026-01-04T14:46:00Z', State: 'Entregue', StateId: 12, Event: 'Delivered parcel', EventCode: 'EMI', Local: 'Test Depot' },
        { DateTime: '2026-01-04T14:46:00Z', State: 'Entregue', StateId: 12, Event: 'Delivered parcel', EventCode: 'EMI', Local: 'Test Depot' },
        { DateTime: 'not a date', State: 'X', StateId: 12, Event: 'Broken time', EventCode: 'EMI', Local: '' },
        // Empty wording falls back to the State label, so this row survives.
        { DateTime: '2026-01-03T10:00:00Z', State: 'Em trânsito', StateId: 11, Event: '', EventCode: 'EMC', Local: '' },
        'not a record',
      ] },
    }) } }, TRACKING_NUMBER);
    expect(result.events?.map((event) => event.description)).toEqual(['Delivered parcel', 'Em trânsito']);
  });

  it('reads the sender\'s name, the recipient\'s name and address and who received the parcel, never the sender\'s contacts', () => {
    const result = parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record() } }, TRACKING_NUMBER);
    expect(result).toMatchObject({ sender_name: 'Secret Sender', receiver_name: 'Secret Recipient', receiver_address: '1 Example Street\n1000-001 Lisboa',
      signed_by: 'Secret Receptor' });
    expect(viewerText(result)).not.toMatch(/Secret Rec|Example Street/);
    const serialized = JSON.stringify(result);
    for (const secret of ['sender@example.invalid', 'SenderEmail', 'RecipientAddress', 'ReceptorName']) {
      expect(serialized).not.toContain(secret);
    }
    // A delivery released with the recipient's PIN names nobody.
    const delivered = { DateTime: '2026-01-01T10:00:00Z', State: 'Entregue', StateId: 12, Event: 'O envio foi entregue.', EventCode: 'EMI', Local: 'Test Depot' };
    for (const [ReceptorName, signer] of [['RECETOR COM PIN', 'Recipient'], ['EXEMPLO PINTO', 'EXEMPLO PINTO']]) {
      expect(parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({ Events: { List: [{ ...delivered, ReceptorName }] } }) } }, TRACKING_NUMBER).signed_by).toBe(signer);
    }
    // An address without a Portuguese postcode after its last comma stays as written.
    const abroad = parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({ RecipientAddress: '1 Example Street, Example Town' }) } }, TRACKING_NUMBER);
    expect(abroad.receiver_address).toBe('1 Example Street, Example Town');
    // Only a delivered parcel names who received it, and fields of another type are left out.
    const moving = parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({ Recipient: 7, RecipientAddress: null,
      Events: { List: [{ DateTime: '2026-01-01T08:00:00+00:00', State: 'Aceite', StateId: 2, Event: 'Shipment accepted', EventCode: 'EMA', Local: 'Test Depot' }] } }) } },
    TRACKING_NUMBER);
    expect(moving.current_stage).toBe('accepted');
    for (const field of ['receiver_name', 'signed_by']) expect(moving).not.toHaveProperty(field);
    // The town stands in for an address the record leaves empty.
    expect(moving.receiver_address).toBe('LISBOA');
  });

  it("names the destination, where the parcel waits and until when, and why a delivery failed", () => {
    const scan = (DateTime: string, StateId: number, Event: string, Local: string, extra: Record<string, unknown> = {}) => ({
      DateTime, State: 'x', StateId, Event, EventCode: 'EMA', Local, Reason: '', Situation: '', WithdrawalDate: '1900-01-01', ...extra });
    const failed = scan('2026-12-09T12:49:19Z', 13, 'A entrega do envio não foi conseguida.', '9999999 - (CO) C.O. EXAMPLE', { Reason: 'O destinatário não atendeu.' });
    const leaving = scan('2026-12-09T17:55:52Z', 14, 'Chegou ao ponto de entrega.', '9999999 - (CO) C.O. EXAMPLE');
    const waiting = scan('2026-12-10T14:01:03Z', 14, 'O envio está disponível para levantamento no Ponto de Entrega.', 'Loja CTT Example (Setúbal)',
      { WithdrawalDate: '2026-12-18' });
    const parse = (List: unknown[], extra: Record<string, unknown> = {}) => parseCttTrackingResponse(
      { data: { ObjectEventsFromQuery: record({ Events: { List }, ...extra }) } }, TRACKING_NUMBER);
    const held = parse([failed, leaving, waiting]);
    expect(held).toMatchObject({ destination_country: 'PT', current_stage: 'ready_for_pickup',
      pickup_point: 'Loja CTT Example (Setúbal)', pickup_deadline: '2026-12-18' });
    // The centre sending it to the shop is not the shop.
    const underway = parse([failed, leaving]);
    expect(underway).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(underway.events?.[1]).toMatchObject({ stage: 'failed_attempt',
      description: 'A entrega do envio não foi conseguida. O destinatário não atendeu.' });
    for (const field of ['pickup_point', 'pickup_deadline']) expect(underway).not.toHaveProperty(field);
    // Said to be ready there, the parcel waits, whatever names the place.
    expect(parse([failed, { ...waiting, Local: '9999999 - (CO) C.O. EXAMPLE' }]).current_stage).toBe('ready_for_pickup');
    // The platform's empty date is no deadline, and a collected parcel has neither.
    expect(parse([{ ...waiting, WithdrawalDate: '1900-01-01' }])).not.toHaveProperty('pickup_deadline');
    const collected = parse([waiting, scan('2026-12-11T09:31:52Z', 12, 'O envio foi entregue. O processo de envio terminou.', 'Loja CTT Example (Setúbal)')]);
    for (const field of ['pickup_point', 'pickup_deadline']) expect(collected).not.toHaveProperty(field);
    // A post abroad's collection point is known by its office code alone, and a country code can be missing.
    const abroad = parse([scan('2026-11-03T10:59:00Z', 14, 'Chegou ao ponto de entrega.', 'MXMEX3', { EventCode: 'EDH' })], { RecipientCountryCode: 'MX' });
    expect(abroad).toMatchObject({ destination_country: 'MX', current_stage: 'ready_for_pickup' });
    expect(abroad).not.toHaveProperty('pickup_point');
    expect(parse([failed], { RecipientCountryCode: '' })).not.toHaveProperty('destination_country');
    // Collected by CTT, the parcel is no longer only announced.
    expect(parse([scan('2026-12-09T17:37:22Z', 1, 'O envio foi recolhido.', 'C.O. EXAMPLE')]).current_stage).toBe('accepted');
    expect(statusMap.stage('1', 'o envio foi recolhido. exemplo de motivo')).toBe('accepted');
  });

  it('keeps a failed visit while the parcel is on hold after it, and reads a hold on the way as a move', () => {
    const scan = (DateTime: string, StateId: number, Event: string) => ({ DateTime, State: 'x', StateId, Event, EventCode: 'EMF', Local: 'Centro operacional Exemplo' });
    const history = [
      scan('2026-05-14T08:10:00Z', 11, 'Chegou ao centro operacional'),
      scan('2026-05-13T09:20:00Z', 8, 'O envio encontra-se em espera.'),
      scan('2026-05-12T18:30:00Z', 8, 'O envio encontra-se em espera.'),
      scan('2026-05-12T18:00:00Z', 4, 'Os dados de envio foram alterados.'),
      scan('2026-05-12T11:40:00Z', 13, 'A entrega do envio não foi conseguida.'),
      scan('2026-05-12T08:50:00Z', 7, 'O envio saiu para entrega. Será entregue durante o dia.'),
      scan('2026-05-11T07:01:00Z', 8, 'O envio encontra-se em espera.'),
      scan('2026-05-11T07:00:00Z', 11, 'Chegou ao centro operacional'),
    ];
    const parse = (List: unknown[]) => parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({ Events: { List } }) } }, TRACKING_NUMBER);
    for (const start of [1, 2]) expect(parse(history.slice(start)), String(start)).toMatchObject({
      status: 'exception', current_stage: 'failed_attempt', last_status_text: 'O envio encontra-se em espera.' });
    const moved = parse(history);
    expect(moved).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(moved.events!.map((event) => [event.stage, event.stage_source])).toEqual([
      ['in_transit', undefined], ['failed_attempt', 'none'], ['failed_attempt', 'none'], [undefined, undefined],
      ['failed_attempt', undefined], ['out_for_delivery', undefined], ['in_transit', undefined], ['in_transit', undefined],
    ]);
    // Without a failed visit before it, a hold is a step on the way.
    expect(parse(history.slice(6))).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
  });

  it("reads the scans after a return starts as the way back, and never its sender as the recipient", () => {
    const scan = (DateTime: string, StateId: number, Event: string, EventCode: string, Local: string) => ({ DateTime, State: 'x', StateId, Event, EventCode, Local });
    // A parcel from Spain nobody collected from a locker: the record then gives the sender's name, town and country as the recipient's.
    const history = [
      scan('2026-07-20T12:01:00Z', 5, 'O envio foi entregue ao remetente. Processo de devolução terminado.', 'EMM', '009999 - (PL) C.O. EXAMPLE'),
      scan('2026-07-20T09:02:00Z', 7, 'O envio saiu para entrega. Será entregue durante o dia.', 'EMZ', '009999 - (PL) C.O. EXAMPLE'),
      scan('2026-07-18T08:03:00Z', 11, 'Chegou ao centro operacional', 'EMB', 'Centro operacional Exemplo Norte'),
      scan('2026-07-17T19:04:00Z', 1, 'A informação sobre o envio foi recebida.', 'EMO', '999999'),
      scan('2026-07-17T17:05:00Z', 1, 'O envio foi recolhido.', 'EMP', 'Centro operacional Exemplo'),
      scan('2026-07-17T17:04:00Z', 6, 'O envio está em devolução.', 'EMV', 'Centro operacional Exemplo'),
      scan('2026-07-17T16:06:00Z', 13, 'A entrega do envio não foi conseguida.', 'EMH', 'Cacifo Locky Exemplo'),
      scan('2026-07-10T10:20:00Z', 14, 'Chegou ao Cacifo Locky', 'EDH', 'Cacifo Locky Exemplo'),
      scan('2026-07-10T10:07:00Z', 7, 'O envio será entregue durante o dia no Cacifo Locky.', 'EMZ', 'Centro operacional Exemplo'),
    ];
    const parse = (List: unknown[]) => parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record({ RecipientCountryCode: 'ES',
      Recipient: 'EXAMPLE SENDER', RecipientAddress: '', RecipientPostalCodeAndTown: 'Espanha', Events: { List } }) } }, TRACKING_NUMBER);
    const done = parse(history);
    expect(done).toMatchObject({ status: 'exception', current_stage: 'returned' });
    for (const field of ['destination_country', 'receiver_name', 'receiver_address']) expect(done).not.toHaveProperty(field);
    expect(done.events!.map((event) => [event.stage, event.return_state])).toEqual([
      ['returned', undefined],
      ...Array.from({ length: 4 }, () => ['exception', 'under_way']),
      ['exception', undefined], ['failed_attempt', undefined], ['ready_for_pickup', undefined], ['out_for_delivery', undefined],
    ]);
    // The locker is in Portugal, whatever country the record gives once the parcel goes back.
    expect(done.events!.slice(-2).map((event) => event.time)).toEqual(['2026-07-10T10:20:00+01:00', '2026-07-10T10:07:00+01:00']);
    // The round back to the sender, the move before it and the record of the carrier that takes it back are no way to the recipient.
    for (const start of [1, 2, 3, 4]) expect(parse(history.slice(start)), String(start)).toMatchObject({ status: 'exception', current_stage: 'exception' });
    // Before the return starts, the record's recipient is the parcel's own.
    expect(parse(history.slice(6))).toMatchObject({ current_stage: 'failed_attempt', destination_country: 'ES', receiver_name: 'EXAMPLE SENDER' });
    // The recipient can still collect a parcel CTT was sending back.
    const kept = [
      scan('2026-07-21T18:09:00Z', 12, 'O envio foi entregue. O processo de envio terminou.', 'EMI', 'Loja CTT Exemplo'),
      scan('2026-07-21T10:10:00Z', 14, 'O envio está disponível para levantamento no Ponto de Entrega.', 'EMW', 'Loja CTT Exemplo'),
      ...history.slice(5),
    ];
    expect(parse(kept)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(parse(kept.slice(1))).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'Loja CTT Exemplo' });
  });

  it('produces every capability carrier.json declares', () => {
    const result = parseCttTrackingResponse({ data: { ObjectEventsFromQuery: record() } }, TRACKING_NUMBER);
    expect(CAPABILITIES).toEqual(['history', 'location', 'provider_code', 'receiver_name', 'receiver_address', 'signed_by',
      'destination_country', 'pickup_point', 'pickup_deadline', 'sender_name']);
    expect(result.events?.length).toBeGreaterThan(0);
    expect(result.receiver_name && result.receiver_address && result.signed_by && result.sender_name).toBeTruthy();
    expect(result.events?.some((event) => event.location)).toBe(true);
    expect(result.events?.some((event) => event.provider_code)).toBe(true);
  });
});

describe('CttTracker fetch', () => {
  it('bootstraps the session from the 403 cookie and binds the record', async () => {
    const scenario: CttScenario = {};
    mockCttFlow(scenario);
    const result = await new CttTracker({ timeoutMs: 1_000 }).fetch(TRACKING_NUMBER);
    expect(result.status).toBe('delivered');
    expect(scenario.calls?.filter((call) => call.includes('DataActionGetObjectEventsByInputObjectCode'))).toHaveLength(2);
    expect(scenario.calls?.some((call) => call.includes('moduleversioninfo'))).toBe(true);
  });

  it('reports genuine not-found only after the maintenance check clears', async () => {
    const scenario: CttScenario = { record: { ObjectCode: TRACKING_NUMBER, Found: false, Events: { List: [] } }, maintenance: false };
    mockCttFlow(scenario);
    await expect(new CttTracker({ timeoutMs: 1_000 }).fetch(TRACKING_NUMBER))
      .rejects.toMatchObject({ name: 'NotFoundError', status: 404, message: 'CTT could not locate the shipment' });
    expect(scenario.calls?.some((call) => call.includes('DataActionCheckIPLocked'))).toBe(true);
  });

  it('asks a shipment not found again, twice at most, and keeps the not-found unless one answer finds it', async () => {
    vi.useFakeTimers();
    const absent = { ObjectCode: TRACKING_NUMBER, Found: false, RecipientCountryCode: 'PT', Events: { List: [] } };
    const asks = (scenario: CttScenario) => scenario.calls!.filter((call) => call.includes('DataActionGetObjectEventsByInputObjectCode')).length / 2;
    const steps: unknown[] = [];
    const run = async (scenario: CttScenario, foundAfterMs: number) => {
      mockCttFlow(scenario); steps.length = 0;
      setTimeout(() => { scenario.record = undefined; }, foundAfterMs);
      const outcome = new CttTracker({ recorder: { step: (event) => { steps.push(event); }, lookup() {} } }).fetch(TRACKING_NUMBER)
        .then((result) => result.status, (error: { kind?: string }) => error.kind);
      await vi.advanceTimersByTimeAsync(4_000);
      return outcome;
    };
    const again: CttScenario = { record: absent };
    expect(await run(again, 500)).toBe('delivered');
    expect(asks(again)).toBe(2);
    expect(steps).toMatchObject([{ step: 'direct' }, { step: 'recheck', outcome: 'ok', fallbackFrom: 'direct' }]);
    const third: CttScenario = { record: absent };
    expect(await run(third, 2_000)).toBe('delivered');
    expect(asks(third)).toBe(3);
    const unknown: CttScenario = { record: absent };
    expect(await run(unknown, 60_000)).toBe('not_found');
    expect(asks(unknown)).toBe(3);
    expect(unknown.calls!.filter((call) => call.includes('DataActionCheckIPLocked'))).toHaveLength(1);
  });

  describe('the address of the point a parcel waits at', () => {
    const point = (pointName: string, address: string, postalCode: string, locality: string, extra: Record<string, unknown> = {}) =>
      ({ pointCode: '0000000', active: true, pointName, pointTypeDescription: 'Loja CTT', address, postalCode, locality, ...extra });
    const EXAMPLE = point('PRAÇA EXEMPLO ( SETÚBAL )', 'RUA EXEMPLO, 1', '0000-999', 'Setúbal');
    const OTHER = point('OUTRA PRAÇA (SETÚBAL)', 'RUA EXEMPLO, 2', '0000-998', 'Setúbal');

    /** The point a parcel waiting at `Local` is given when the directory answers `replies`, and what it was asked. */
    async function waitingAt(Local: string, replies: (() => Response)[]) {
      mockCttFlow({ record: record({ Events: { List: [{ DateTime: '2026-12-10T14:01:03Z', State: 'x', StateId: 14, EventCode: 'EMW', Local,
        Event: 'O envio está disponível para levantamento no Ponto de Entrega.' }] } }) });
      const tracker = globalThis.fetch;
      const asked: unknown[] = [];
      const result = await new CttTracker({ fetcher: async (input, init) => {
        if (!String(input).startsWith(CTT_POINTS)) return tracker(input, init);
        asked.push(JSON.parse(String(init?.body)));
        return replies[asked.length - 1]!();
      } }).fetch(TRACKING_NUMBER);
      expect(result).toMatchObject({ current_stage: 'ready_for_pickup' });
      return { point: result.pickup_point, asked };
    }
    const listing = (data: unknown[], total = data.length) => () => jsonResponse({ data }, 200, { 'x-total-count': String(total) });

    it("adds the address CTT's directory lists for the office's name", async () => {
      expect(await waitingAt('Loja CTT Praça Exemplo (Setúbal)', [listing([OTHER, EXAMPLE])])).toEqual({
        point: 'Loja CTT Praça Exemplo (Setúbal)\nRUA EXEMPLO, 1\n0000-999 Setúbal',
        asked: [{ address: 'Setúbal', pointTypesDescription: ['Loja CTT'] }] });
      // The postcode that ends a partner shop's name finds it, and the address gives it whole.
      const shop = point('LIVRARIA EXEMPLO', 'RUA EXEMPLO, 3', '1000-001', 'Exemplo', { pointTypeDescription: 'Ponto CTT' });
      expect(await waitingAt('Ponto CTT Livraria Exemplo 1000', [listing([{ ...shop, postalCode: '2000-100' }, shop])])).toEqual({
        point: 'Ponto CTT Livraria Exemplo\nRUA EXEMPLO, 3\n1000-001 Exemplo',
        asked: [{ address: '1000', pointTypesDescription: ['Ponto CTT'] }] });
      // A name found in no address is looked for by its longest word.
      const square = point('LARGO DE EXEMPLOVILA', 'EXEMPLOVILA, 4', '0000-997', 'Setúbal');
      expect(await waitingAt('Loja CTT Largo de Exemplovila', [listing([]), listing([square])])).toEqual({
        point: 'Loja CTT Largo de Exemplovila\nEXEMPLOVILA, 4\n0000-997 Setúbal',
        asked: ['Largo de Exemplovila', 'Exemplovila'].map((address) => ({ address, pointTypesDescription: ['Loja CTT'] })) });
    });

    it('keeps the name alone when the directory lists it never, twice or in part, or fails', async () => {
      const place = 'Loja CTT Praça Exemplo (Setúbal)';
      const twin = { ...EXAMPLE, address: 'RUA EXEMPLO, 5' };
      for (const reply of [listing([OTHER]), listing([EXAMPLE, twin]), listing([EXAMPLE], 101), listing([{ ...EXAMPLE, active: false }]),
        listing([{ ...EXAMPLE, pointTypeDescription: 'Ponto CTT' }]), listing([{ ...EXAMPLE, address: '' }]),
        () => jsonResponse({ data: [EXAMPLE] }), () => new Response('<html>', { status: 200 }), () => new Response('', { status: 403 })]) {
        expect((await waitingAt(place, [reply, reply])).point).toBe(place);
      }
      for (const other of ['Payshop Exemplo', 'Cacifo Locky Exemplo']) expect(await waitingAt(other, [])).toEqual({ point: other, asked: [] });
      expect(cttPointSearch('Centro operacional 2580 Exemplo')).toBeNull();
    });
  });

  it('turns a maintenance outage into a retryable error instead of not-found', async () => {
    mockCttFlow({ record: { ObjectCode: TRACKING_NUMBER, Found: false, Events: { List: [] } }, maintenance: true });
    await expect(new CttTracker({ timeoutMs: 1_000 }).fetch(TRACKING_NUMBER))
      .rejects.toBeInstanceOf(CttMaintenanceError);
  });

  it.each([null, {}, { Found: 'false' }])('keeps an incomplete tracking response inconclusive (%j)', async (record) => {
    const scenario: CttScenario = { record };
    mockCttFlow(scenario);
    await expect(new CttTracker().fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(scenario.calls?.some((call) => call.includes('DataActionCheckIPLocked'))).toBe(false);
  });

  it('requires an explicit healthy answer from the maintenance check before reporting not-found', async () => {
    mockCttFlow({ record: { Found: false }, maintenance: 'false' });
    await expect(new CttTracker().fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it.each(['moduleversioninfo', 'moduleinfo?', '.mvc.js', 'DataActionGetObjectEventsByInputObjectCode', 'DataActionCheckIPLocked'])(
    'retries a transient HTTP failure at %s without losing session state', async (endpoint) => {
      vi.useFakeTimers();
      mockCttFlow({ record: { Found: false } });
      let rejected = false;
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        if (!rejected && String(input).includes(endpoint)
          && (!endpoint.startsWith('DataAction') || new Headers(init?.headers).has('Cookie') || endpoint === 'DataActionCheckIPLocked')) {
          rejected = true;
          return jsonResponse({}, 503);
        }
        return fetch(input, init);
      });
      // A budget too short for the recheck, whose requests would follow the retry.
      const failure = expect(new CttTracker({ fetcher, timeoutMs: 2_500 }).fetch(TRACKING_NUMBER))
        .rejects.toMatchObject({ kind: 'not_found', status: 404 });
      await vi.advanceTimersByTimeAsync(1_000);
      await failure;
      expect(rejected).toBe(true);
      const attempts = fetcher.mock.calls.filter(([input]) => String(input).includes(endpoint));
      const successfulRetry = attempts.at(-1)!;
      const rejectedAttempt = attempts.at(-2)!;
      expect(successfulRetry[1]?.body).toBe(rejectedAttempt[1]?.body);
      expect(successfulRetry[1]?.headers).toEqual(rejectedAttempt[1]?.headers);
    },
  );

  it('preserves maintenance diagnostics and Retry-After without treating the outage as a missing parcel', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('Service maintenance', {
      status: 503, headers: { 'Content-Type': 'text/plain', 'Retry-After': '120' },
    }));
    await expect(new CttTracker({ fetcher }).fetch(TRACKING_NUMBER)).rejects.toMatchObject({
      kind: 'maintenance', status: 503, retryAfterMs: 120_000,
      diagnostics: { body_excerpt: 'Service maintenance' },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('re-derives rotated version tokens once and fails bootstrap loops fast', async () => {
    const scenario: CttScenario = { staleFirst: true };
    mockCttFlow(scenario);
    const result = await new CttTracker({ timeoutMs: 1_000 }).fetch(TRACKING_NUMBER);
    expect(result.status).toBe('delivered');
    expect(scenario.calls?.filter((call) => call.includes('moduleversioninfo'))).toHaveLength(2);
    mockCttFlow({ noCookie: true });
    await expect(new CttTracker({ timeoutMs: 1_000 }).fetch(TRACKING_NUMBER))
      .rejects.toThrow('anonymous session bootstrap failed');
  });

  it('surfaces transport and input failures distinctly', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 503 }));
    await expect(new CttTracker({ timeoutMs: 1_000 }).fetch(TRACKING_NUMBER))
      .rejects.toMatchObject({ name: 'UpstreamHttpError', status: 503 });
    expect(() => new CttTracker({ timeoutMs: 0 })).toThrow(TypeError);
    await expect(new CttTracker({ timeoutMs: 1_000 }).fetch('nope'))
      .rejects.toThrow(InvalidInputError);
  });

  it("gives every request of the ceremony the caller's signal and starts none after an abort", async () => {
    const scenario: CttScenario = {};
    mockCttFlow(scenario);
    const controller = new AbortController();
    const signals: AbortSignal[] = [];
    // The caller cancels while the cookie-less 403 is being answered.
    const fetcher: typeof fetch = async (input, init) => {
      if (init?.signal) signals.push(init.signal);
      const response = await fetch(input, init);
      if (response.status === 403) controller.abort(new Error('caller cancelled'));
      return response;
    };
    await expect(new CttTracker({ timeoutMs: 1_000, fetcher }).fetch(TRACKING_NUMBER, { signal: controller.signal }))
      .rejects.toThrow('caller cancelled');
    expect(scenario.calls).toHaveLength(4);
    expect(scenario.calls?.filter((call) => call.includes('DataActionGetObjectEventsByInputObjectCode'))).toHaveLength(1);
    expect(signals).toHaveLength(4);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });
});
