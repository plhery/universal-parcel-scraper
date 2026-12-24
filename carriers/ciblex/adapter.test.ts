import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { load } from 'cheerio';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IndeterminateError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import type { CarrierResult } from '../../core/result/index.js';
import { createTracker } from '../../facade/index.js';
import { UniversalTracker } from '../../providers/universal.js';
import { viewerText } from '../../testing/viewerText.js';
import {
  CiblexTracker,
  adapter,
  ciblexTrackingUrl,
  normalizeCiblexTrackingNumber,
  parseCiblexTrackingHtml,
} from './adapter.js';
import { sameInstantIdentityPolicy } from '../../app.js';
import { classifyCiblexStatus, comparableText, isCiblexNotice } from './status.js';

// Fully synthetic identifier paired with a deterministic provider-shaped HTML
// fixture. Ciblex does not publish a reusable demo shipment number.
const TEST_TRACKING_NUMBER = '12345678901234';

type Row = [string, string, string, string];

function json(relativePath: string): unknown {
  return JSON.parse(readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8'));
}

const carrier = json('./carrier.json') as { capabilities: readonly string[] };
const timeline = json('./fixtures/delivered-timeline.json') as { rows: Row[]; pickupRows: Row[] };

function trackingPage(options: {
  trackingNumber?: string;
  rows?: Row[];
  privateDetail?: string;
} = {}): string {
  const trackingNumber = options.trackingNumber ?? TEST_TRACKING_NUMBER;
  const rows = options.rows ?? timeline.rows;
  return `<!doctype html><html><body>
    <table class="t_bandeau_detail"><tr><td>&nbsp;SUIVI COLIS : ${trackingNumber}</td></tr></table>
    <table class="private"><tr><td>${options.privateDetail ?? 'PRIVATE CUSTOMER AND ORDER'}</td></tr></table>
    <table border="2" bgcolor="#205AA7" cellpadding="2" cellspacing="2">
      <tr class="t_liste_titre">
        <td>&nbsp;Date&nbsp;</td><td>&nbsp;Heure livraison&nbsp;</td>
        <td>&nbsp;Action&nbsp;</td><td>&nbsp;Lieu&nbsp;</td>
      </tr>
      ${rows.map(([date, time, action, location]) => `<tr class="t_liste_ligne">
        <td>${date}</td><td>${time}</td><td>${action}</td><td>${location}</td>
      </tr>`).join('')}
    </table>
    <script>window.privateEmail = 'private@example.test';</script>
  </body></html>`;
}

/** The block some pages frame above the history. */
const PARTIES = '<table border="2" cellpadding="2"><tr class="t_liste_titre"><td>Expéditeur</td><td>Destinataire</td></tr>'
  + '<tr><td>EXAMPLE SARL</td><td>JANE EXEMPLE</td></tr><tr><td>99998 PRIVATE_SYNTHETIC_TOWN</td><td>99999 VILLE EXEMPLE</td></tr></table>';

function emptyTrackingPage(trackingNumber = TEST_TRACKING_NUMBER): string {
  return trackingPage({ trackingNumber, rows: [] });
}

afterEach(() => vi.restoreAllMocks());

describe('Ciblex anonymous tracking input', () => {
  it('accepts fourteen-digit labels and full twenty-four digit barcodes without extracting aliases', () => {
    expect(normalizeCiblexTrackingNumber('12 3456 7890 1234')).toBe(TEST_TRACKING_NUMBER);
    const url = new URL(ciblexTrackingUrl(TEST_TRACKING_NUMBER));
    expect(url.origin).toBe('https://secure.extranet.ciblex.fr');
    expect(url.pathname).toBe('/extranet/client/corps.php');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      module: 'colis',
      colis: TEST_TRACKING_NUMBER,
    });
    const full = '990000000000000000000001';
    expect(normalizeCiblexTrackingNumber('9900 0000 0000 0000 0000 0001')).toBe(full);
    expect(new URL(ciblexTrackingUrl(full)).searchParams.get('colis')).toBe(full);
  });

  it('rejects unsupported lengths, non-ASCII input, and parameter injection', () => {
    for (const value of [
      '1234567890123',
      '123456789012345',
      '1234567890123A',
      '1234567890123É',
      '12345678901234&module=admin',
      '99000000000000000000001',
      '9900000000000000000000001',
    ]) expect(() => normalizeCiblexTrackingNumber(value)).toThrow('14 or 24 digits');
  });
});

describe('Ciblex status vocabulary', () => {
  it('compares wording without case or diacritics and leaves new wording unmapped', () => {
    expect(comparableText('COLIS LIVRÉ')).toBe('colis livre');
    expect(classifyCiblexStatus('Colis Livré')).toMatchObject({ stage: 'delivered' });
    expect(classifyCiblexStatus('COLIS LIVRE')).toMatchObject({ stage: 'delivered' });
    expect(classifyCiblexStatus('Statut provider nouveau')).toMatchObject({
      status: 'unknown',
      stage: 'in_transit',
      description: 'Statut provider nouveau',
    });
    for (const wording of ['Colis livré demain', 'Sera remis au destinataire', 'Pas livraison effectuée', 'Retour expéditeur prévu']) {
      expect(classifyCiblexStatus(wording).status).toBe('unknown');
    }
  });

  it('keeps the reason of a problem, in one wording for each label', () => {
    const problems = [
      ['COMPLEMENT ADRESSE', 'exception', 'More address details needed'], ['Adresse incorrecte', 'exception', 'Incorrect address'],
      ['Colis refusé', 'exception', 'Parcel refused'], ['PROBLEME DESTINATAIRE', 'exception', 'Problem with the recipient'],
      ['Annulation demandée', 'exception', 'Cancellation requested'], ['Incident', 'exception', 'Shipment exception'],
      ['Anomalie', 'exception', 'Shipment exception'], ['Destinataire absent', 'failed_attempt', 'Recipient absent'],
      ['AVIS DE PASSAGE', 'failed_attempt', 'Delivery notice left'], ['Colis non livré', 'failed_attempt', 'Delivery issue'],
    ] as const;
    for (const [label, stage, description] of problems) {
      expect(classifyCiblexStatus(label), label).toEqual({ status: 'exception', stage, description });
      // The app's review reads the stored English words as it does the label.
      for (const wording of [label, description]) {
        expect(statusMapAnswer({ carrier: 'ciblex', providerCode: null, description: wording }), wording).toEqual({ kind: 'mapped', stage });
      }
    }
  });

  it('leaves the service notice and the ambiguous non-handover without a stage', () => {
    // Seen only before the first scan, where it can mean the shipper did not hand the parcel
    // over; the same words also say a parcel was not delivered.
    expect(classifyCiblexStatus('COLIS NON REMIS')).toMatchObject({ status: 'unknown', description: 'COLIS NON REMIS' });
    expect(classifyCiblexStatus('Acheminement contractuel du colis en 48h00')).toMatchObject({ status: 'unknown' });
    expect(isCiblexNotice('Acheminement contractuel du colis en 48h00')).toBe(true);
    expect(isCiblexNotice('ACHEMINEMENT CONTRACTUEL DU COLIS EN 24H')).toBe(true);
    // The app's review closes them, and the older rows' placeholder, as rows that keep the stage before them.
    for (const description of ['COLIS NON REMIS', 'Acheminement contractuel du colis en 48h00', 'Ciblex tracking update']) {
      expect(statusMapAnswer({ carrier: 'ciblex', providerCode: null, description }), description)
        .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage it had/) });
    }
    expect(statusMapAnswer({ carrier: 'ciblex', providerCode: null, description: 'Statut provider nouveau' }).kind).toBe('unknown');
    for (const wording of ['COLIS NON REMIS', 'Colis Contrôle', 'Acheminement contractuel du colis en retard']) {
      expect(isCiblexNotice(wording)).toBe(false);
    }
  });
});

describe('Ciblex response normalization', () => {
  it('projects a full native banner with the scans’ places while excluding all parenthesized annotations', () => {
    const html = readFileSync(new URL('./fixtures/full-barcode.html', import.meta.url), 'utf8');
    const result = parseCiblexTrackingHtml(html, '000000000000000000000001');
    expect(result.status).toBe('delivered'); expect(result.events).toHaveLength(8);
    expect(result.events?.[0]!.time).toBe('2026-01-23T10:01:23+01:00');
    expect(result.events?.[4]!.stage).toBeUndefined(); expect(result.events?.[7]!.stage).toBeUndefined();
    expect(result.events?.slice(5).map(event => event.location)).toEqual(['SITE EXEMPLE A', 'SITE EXEMPLE B', "10 RUE DE L'EXEMPLE"]);
    expect(result.receiver_address).toBe("10 RUE DE L'EXEMPLE");
    expect(JSON.stringify(result)).not.toContain('PRIVATE_SYNTHETIC');
    for (const invalid of [html.replace('(0000000000001)', 'other shipment 0000000000001'), html.replace('(0000000000001)', '(nested (0000000000001))')]) {
      expect(() => parseCiblexTrackingHtml(invalid, '000000000000000000000001')).toThrow(SchemaError);
    }
  });

  it('reads the history beside a bordered sender and recipient block, and the recipient from it', () => {
    const html = readFileSync(new URL('./fixtures/full-barcode.html', import.meta.url), 'utf8');
    const framed = html.replace('<table border="2"', `${PARTIES}\n<table border="2"`);
    const result = parseCiblexTrackingHtml(framed, '000000000000000000000001');
    expect(result).toMatchObject({ status: 'delivered', events: expect.arrayContaining([expect.objectContaining({ description: expect.any(String) })]) });
    expect(result.events).toHaveLength(8);
    expect(result).toMatchObject({ sender_name: 'EXAMPLE SARL', receiver_name: 'JANE EXEMPLE', receiver_address: '99999 VILLE EXEMPLE' });
    expect(viewerText(result)).not.toMatch(/JANE|VILLE EXEMPLE/);
    expect(result.delivered_at).toBe(result.events!.find(event => event.stage === 'delivered')!.time);
    expect(parseCiblexTrackingHtml(framed.replace('EXAMPLE SARL', '-'), '000000000000000000000001')).not.toHaveProperty('sender_name');
    expect(JSON.stringify(result)).not.toContain('PRIVATE_SYNTHETIC');
    // Two histories, or none under the four columns, are no reading of the shipment.
    const history = html.slice(html.indexOf('<table border="2"'), html.indexOf('</table>', html.indexOf('<table border="2"')) + 8);
    expect(() => parseCiblexTrackingHtml(framed.replace(history, history + history), '000000000000000000000001')).toThrow('ambiguous tracking history');
    expect(() => parseCiblexTrackingHtml(framed.replace(history, ''), '000000000000000000000001')).toThrow('columns changed');
    expect(() => parseCiblexTrackingHtml(html.replace(history, ''), '000000000000000000000001')).toThrow('no tracking table');
  });

  it('keeps ambiguous or nonexistent Paris DST clocks local without inventing an instant', () => {
    for (const [day, local] of [['29/03/2026', '2026-03-29T02:30:00'], ['25/10/2026', '2026-10-25T02:30:00']] as const) {
      const result = parseCiblexTrackingHtml(trackingPage({ rows: [[day, '02:30', 'Colis Livré', ''], ['22/01/2026', '09:00', 'Colis Contrôle', '']] }), TEST_TRACKING_NUMBER);
      expect(result.status).toBe('delivered'); expect(result.last_update).toBeNull(); expect(result.last_update_local).toBe(local);
      expect(result.events?.[0]!.local_time).toBe(local); expect(result.events?.[0]!.time).toBeUndefined(); expect(result.delivered_at).toBeUndefined();
    }
  });
  it('requires the complete full barcode, rejecting suffix aliases, truncated and duplicate banners', () => {
    const full = '990000000000000000000001';
    expect(parseCiblexTrackingHtml(trackingPage({ trackingNumber: full }), full).events).toHaveLength(4);
    for (const [returned, requested] of [[full.slice(-14), full], [full, full.slice(0, 14)], [full + '0', full]] as const) {
      expect(() => parseCiblexTrackingHtml(trackingPage({ trackingNumber: returned }), requested)).toThrow(SchemaError);
    }
    const duplicated = load(trackingPage({ trackingNumber: full })); duplicated('body').append(duplicated('.t_bandeau_detail').clone());
    expect(() => parseCiblexTrackingHtml(duplicated.html(), full)).toThrow(SchemaError);
  });

  it('retains unresolved newest clocks and unknown statuses without borrowing older delivery', () => {
    for (const [day, time] of [['31/02/2026', '09:00'], ['23/01/2026', '24:00'], ['23/01/2026', '09:99'], ['31/02/2026', ''], ['', '']] as const) {
      const rows: Row[] = [[day, time, 'Statut provider nouveau', 'SITE EXEMPLE'], ['22/01/2026', '09:00', 'Colis Livré', '']];
      const result = parseCiblexTrackingHtml(trackingPage({ rows }), TEST_TRACKING_NUMBER);
      expect(result.status).toBe('unknown'); expect(result.current_stage).toBeUndefined(); expect(result.last_update).toBeNull();
      expect(result.events?.[0]!.time).toBeUndefined(); expect(result.events?.[0]!.provider_time_text).toBe([day, time].filter(Boolean).join(' ') || undefined);
      expect(result.events?.[0]!.stage).toBeUndefined(); expect(result.events?.[1]!.stage).toBe('delivered');
      expect(result.events?.[0]!.location).toBe('SITE EXEMPLE'); expect(result).not.toHaveProperty('receiver_address');
    }
    // A scan dated by its day alone keeps that day, and still borrows no older delivery.
    const dayOnly = parseCiblexTrackingHtml(trackingPage({ rows: [['23/01/2026', '', 'Statut provider nouveau', ''], ['22/01/2026', '09:00', 'Colis Livré', '']] }), TEST_TRACKING_NUMBER);
    expect(dayOnly).toMatchObject({ status: 'unknown', last_update: null, last_update_local: '2026-01-23' });
    expect(dayOnly.events?.[0]).toMatchObject({ local_time: '2026-01-23' }); expect(dayOnly.events?.[0]!.provider_time_text).toBeUndefined();
    const knownTime: Row[] = [['23/01/2026', '09:00', 'Statut provider nouveau', ''], ['22/01/2026', '09:00', 'Colis Livré', '']];
    expect(parseCiblexTrackingHtml(trackingPage({ rows: knownTime }), TEST_TRACKING_NUMBER).status).toBe('unknown');
  });

  it('reads the depot town without its department and depot codes, and any other place as written', () => {
    const rows: Row[] = [
      ['22/07/2026', '05:55:02', 'Mis en livraison', 'EXAMPLEVILLE 99 (99 99X)'],
      ['10/07/2026', '06:02', 'Colis Contrôle', 'SAINT-EXEMPLE SUR MER 98 (98 7)'],
      ['10/07/2026', '06:01', 'Colis Contrôle', 'Exampletown 99 (99)'],
      ['09/07/2026', '15:39', 'Colis Contrôle', 'EXAMPLEVILLE 99 (98 99X)'],
      ['09/07/2026', '15:38', 'Colis Contrôle', 'EXAMPLEVILLE 99'],
      ['09/07/2026', '15:37', 'Colis Contrôle', '10 RUE DE L\'EXEMPLE 99 (99 99X)'],
      ['09/07/2026', '15:36', 'COMPLEMENT ADRESSE', 'EXAMPLEVILLE 99 (99 99X)'],
      ['09/07/2026', '15:35', 'Colis Contrôle', '-'],
    ];
    const result = parseCiblexTrackingHtml(trackingPage({ rows }), TEST_TRACKING_NUMBER);
    expect(result.events?.map(event => event.location)).toEqual(['EXAMPLEVILLE', 'SAINT-EXEMPLE SUR MER', 'Exampletown 99 (99)',
      'EXAMPLEVILLE 99', 'EXAMPLEVILLE 99', "10 RUE DE L'EXEMPLE 99", 'EXAMPLEVILLE', '']);
    expect(JSON.stringify(result)).not.toMatch(/99X/);
  });

  it('reads the town alone of a hub written with its department only', () => {
    const rows: Row[] = [
      ['10/07/2026', '06:02', 'Colis Contrôle', 'EXAMPLEVILLE 44 (44 49X)'],
      ['09/07/2026', '15:39', 'Colis Contrôle', 'SAINT-EXEMPLE 69'],
      ['09/07/2026', '15:38', 'Colis Contrôle', "L'EXEMPLE-SUR-MER 06"],
      ['09/07/2026', '15:37', 'Colis Contrôle', 'Exampletown 974'],
      ['09/07/2026', '15:36', 'Colis Contrôle', 'EXAMPLEVILLE 00'],
      ['09/07/2026', '15:35', 'Colis Contrôle', 'EXAMPLEVILLE 96'],
      ['09/07/2026', '15:34', 'Colis Contrôle', 'EXAMPLEVILLE 6'],
      ['09/07/2026', '15:33', 'Colis Contrôle', 'EXAMPLEVILLE 977'],
      ['09/07/2026', '15:32', 'Colis Contrôle', 'RUE EXEMPLE 75 10'],
      ['09/07/2026', '15:31', 'Colis Contrôle', '10 RUE EXEMPLE 75'],
      ['09/07/2026', '15:30', 'COMPLEMENT ADRESSE', 'PLACE EXEMPLE 75'],
    ];
    const result = parseCiblexTrackingHtml(trackingPage({ rows }), TEST_TRACKING_NUMBER);
    expect(result.events?.map(event => event.location)).toEqual([
      'EXAMPLEVILLE', 'SAINT-EXEMPLE', "L'EXEMPLE-SUR-MER", 'Exampletown', 'EXAMPLEVILLE 00', 'EXAMPLEVILLE 96', 'EXAMPLEVILLE 6', 'EXAMPLEVILLE 977',
      'RUE EXEMPLE 75 10', '10 RUE EXEMPLE 75', 'PLACE EXEMPLE',
    ]);
    expect(JSON.stringify(result)).not.toMatch(/49X/);
  });

  it('lets a stored hub scan without its town gain it in place', () => {
    const rows: Row[] = [['09/07/2026', '15:39', 'Colis Contrôle', 'SAINT-EXEMPLE 69'], ['09/07/2026', '15:39', 'Colis Contrôle', 'SAINT-EXEMPLE 69']];
    const [scan] = parseCiblexTrackingHtml(trackingPage({ rows }), TEST_TRACKING_NUMBER).events ?? [];
    const incoming = { stage: scan!.stage ?? '', description: scan!.description ?? '', location: scan!.location ?? '', providerCode: '' };
    const policy = sameInstantIdentityPolicy('ciblex', { supportsScanMatching: true });
    expect(incoming.location).toBe('SAINT-EXEMPLE');
    expect(policy?.matches?.(incoming, { ...incoming, location: '' })).toBe(true);
    expect(policy?.matches?.(incoming, { ...incoming, location: 'EXAMPLEVILLE' })).toBe(false);
  });

  it('lets a problem stored in the general wording, or in Ciblex’s label, take its own words', () => {
    const matches = sameInstantIdentityPolicy('ciblex', { supportsScanMatching: true })!.matches!;
    const notice = { stage: 'failed_attempt', description: 'Delivery notice left', location: '', providerCode: '' };
    expect(matches(notice, { ...notice, description: 'Delivery issue' })).toBe(true);
    const address = { stage: 'exception', description: 'More address details needed', location: 'EXAMPLEVILLE', providerCode: '' };
    expect(matches(address, { ...address, description: 'Shipment exception' })).toBe(true);
    expect(matches(address, { ...address, description: 'Shipment exception', location: '' })).toBe(true);
    const cancelled = { stage: 'exception', description: 'Cancellation requested', location: '', providerCode: '' };
    expect(matches(cancelled, { ...cancelled, description: 'Annulation demandée', stage: '' })).toBe(true);
    // Another reason, stage or place is another scan.
    for (const other of [{ description: 'Parcel refused' }, { description: 'Delivery issue' }, { description: 'Shipment exception', stage: 'returned' },
      { description: 'Shipment exception', location: 'SAINT-EXEMPLE' }]) expect(matches(address, { ...address, ...other })).toBe(false);
    expect(matches({ ...address, stage: 'in_transit', description: 'Parcel processed at Ciblex facility' }, { ...address, description: 'Shipment exception' })).toBe(false);
  });

  it('reads a cancelled shipment as an exception while its parcel is not handed over', () => {
    const rows: Row[] = [['09/07/2026', '08:17', 'COLIS NON REMIS', ''], ['08/07/2026', '10:20:30', 'Annulation demandée', '']];
    const result = parseCiblexTrackingHtml(trackingPage({ rows }), TEST_TRACKING_NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'COLIS NON REMIS', last_update: '2026-07-09T08:17:00+02:00' });
    expect(result.events?.map(event => [event.description, event.stage])).toEqual([['COLIS NON REMIS', undefined], ['Cancellation requested', 'exception']]);
  });

  it('keeps the newest scan deciding over a later service notice', () => {
    const rows: Row[] = [
      ['10/07/2026', '06:03', 'Acheminement contractuel du colis en 48h00', ''],
      ['10/07/2026', '06:02', 'Colis Contrôle', 'EXAMPLEVILLE 99 (99 99X)'],
      ['09/07/2026', '08:17', 'COLIS NON REMIS', ''],
    ];
    const result = parseCiblexTrackingHtml(trackingPage({ rows }), TEST_TRACKING_NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit',
      last_status_text: 'Acheminement contractuel du colis en 48h00', last_update: '2026-07-10T06:03:00+02:00' });
    expect(result.events?.map(event => event.stage)).toEqual([undefined, 'in_transit', undefined]);
    // Before its first scan, the parcel's state stays unknown.
    const waiting = parseCiblexTrackingHtml(trackingPage({ rows: rows.slice(2) }), TEST_TRACKING_NUMBER);
    expect(waiting.status).toBe('unknown');
    expect(waiting.current_stage).toBeUndefined();
    expect(parseCiblexTrackingHtml(trackingPage({ rows: rows.slice(0, 1) }), TEST_TRACKING_NUMBER).status).toBe('unknown');
  });

  it('keeps equal-clock native positions and distinct sites while collapsing only identical scans', () => {
    const rows: Row[] = [['23/01/2026', '09:00', 'Colis Livré', 'SITE A'], ['23/01/2026', '09:00', 'Mis en livraison', 'SITE B'],
      ['23/01/2026', '09:00', 'Colis Livré', 'SITE C'], ['23/01/2026', '09:00', 'Colis Livré', 'SITE A']];
    const result = parseCiblexTrackingHtml(trackingPage({ rows }), TEST_TRACKING_NUMBER);
    expect(result.status).toBe('delivered'); expect(result.events?.map(e => e.stage)).toEqual(['delivered', 'out_for_delivery', 'delivered']);
    expect(result.events?.map(e => e.location)).toEqual(['SITE A', 'SITE B', 'SITE C']);
    // The place of a delivery that is no depot is the recipient's.
    expect(result.receiver_address).toBe('SITE A');
  });

  it('rejects changed, incomplete or excessive histories instead of treating malformed scans as unknown parcels', () => {
    const header = trackingPage().replace('Heure livraison', 'Different heading');
    const malformed = load(trackingPage()); malformed('.t_liste_ligne').first().children().last().remove();
    const table = load(trackingPage()); table('body').append(table('table[border="2"]').clone());
    for (const html of [header, malformed.html(), table.html(), trackingPage({ rows: [['23/01/2026', '09:00', '', '']] }),
      trackingPage({ rows: Array(501).fill(['23/01/2026', '09:00', 'Colis Contrôle', '']) })]) {
      expect(() => parseCiblexTrackingHtml(html, TEST_TRACKING_NUMBER)).toThrow(SchemaError);
    }
    const many: Row[] = Array.from({ length: 120 }, (_,i) => ['23/01/2026', '09:00', `Provider wording ${i}`, '']);
    const capped = parseCiblexTrackingHtml(trackingPage({ rows: many }), TEST_TRACKING_NUMBER);
    expect(capped.events).toHaveLength(100);
    expect(capped.history_truncated).toBe(true);
  });

  it('keeps complete histories complete at the cap and counts distinct scans before capping', () => {
    const rows: Row[] = Array.from({ length: 100 }, (_,i) => ['23/01/2026', '09:00', `Provider wording ${i}`, '']);
    const complete = parseCiblexTrackingHtml(trackingPage({ rows }), TEST_TRACKING_NUMBER);
    expect(complete.events).toHaveLength(100);
    expect(complete).not.toHaveProperty('history_truncated');
    const repeated = parseCiblexTrackingHtml(trackingPage({ rows: Array<Row>(120).fill(rows[0]!) }), TEST_TRACKING_NUMBER);
    expect(repeated.events).toHaveLength(1);
    expect(repeated).not.toHaveProperty('history_truncated');
  });

  it('lets an enabled provider complete a capped native history', async () => {
    const number = '41872605390182';
    const rows: Row[] = Array.from({ length: 101 }, (_,i) => {
      const minutes = 100 - i;
      return ['23/01/2026', `${String(9 + Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`, 'Colis Contrôle', ''];
    });
    const page = trackingPage({ trackingNumber: number, rows }), native = parseCiblexTrackingHtml(page, number);
    const events = native.events!;
    const fuller: CarrierResult = { ...native, history_truncated: undefined, events: [...events,
      { ...events[events.length - 1]!, time: '2026-01-23T09:00:00+01:00' }] };
    const provider = vi.spyOn(UniversalTracker.prototype, 'fetchSource').mockResolvedValue(fuller);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(page));
    try {
      const tracker = createTracker({ fetcher, providers: ['17TRACK'], env: {}, trawlUrl: '', chromiumPath: '' });
      const answer = await tracker.track({ number, carrier: 'ciblex' });
      expect(answer.attempts.map(({ source, kind }) => ({ source, kind }))).toEqual([
        { source: 'ciblex', kind: 'ok' }, { source: '17TRACK', kind: 'ok' },
      ]);
      expect(answer.source).toBe('17TRACK');
      expect(answer.result.events).toHaveLength(101);
      expect(answer.direct).toMatchObject({ history_truncated: true, events: expect.any(Array) });
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(provider).toHaveBeenCalledTimes(1);
    } finally { provider.mockRestore(); }
  });
  it('normalizes a provider-shaped history without retaining unrelated or unsafe fields', () => {
    const result = parseCiblexTrackingHtml(trackingPage(), TEST_TRACKING_NUMBER);

    expect(result).toMatchObject({
      status: 'delivered',
      last_status_text: 'Delivered',
      last_update: '2021-12-30T05:29:00+01:00',
      expected_delivery: null,
      timezone: 'Europe/Paris',
    });
    expect(result.events).toEqual([{
      time: '2021-12-30T05:29:00+01:00',
      location: '',
      description: 'Delivered',
      stage: 'delivered',
      provider_status: 'Colis Livré',
    }, {
      time: '2021-12-30T05:24:00+01:00',
      location: 'Sausheim 68 (68)',
      description: 'Out for delivery',
      stage: 'out_for_delivery',
      provider_status: 'Mis en livraison',
    }, {
      time: '2021-12-30T05:24:00+01:00',
      location: 'Sausheim 68 (68)',
      description: 'Parcel processed at Ciblex facility',
      stage: 'in_transit',
      provider_status: 'Colis Contrôle',
    }, {
      time: '2021-12-28T09:27:00+01:00',
      location: "10 RUE DE L'EXEMPLE (75)",
      description: 'More address details needed',
      stage: 'exception',
      provider_status: 'COMPLEMENT ADRESSE',
    }]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('PRIVATE CUSTOMER AND ORDER');
    expect(serialized).not.toContain('private@example.test');
    expect(result.receiver_address).toBe("10 RUE DE L'EXEMPLE (75)");
  });

  it('produces every capability carrier.json declares', () => {
    const result: CarrierResult = parseCiblexTrackingHtml(trackingPage().replace('<table border="2"', `${PARTIES}<table border="2"`), TEST_TRACKING_NUMBER);
    const events = result.events ?? [];
    const produced = new Set([
      ...(events.length > 0 ? ['history'] : []),
      ...(events.some((event) => event.location) ? ['location'] : []),
      ...(events.some((event) => event.provider_code) ? ['provider_code'] : []),
      ...(result.expected_delivery ? ['eta'] : []),
      ...(result.expected_delivery_from ? ['eta_window'] : []),
      ...(result.sender_name ? ['sender_name'] : []),
      ...(result.receiver_name ? ['receiver_name'] : []),
      ...(result.receiver_address ? ['receiver_address'] : []),
      ...(result.pickup_point ? ['pickup_point'] : []),
      ...(result.weight_kg != null ? ['weight'] : []),
      ...(result.dimensions_text ? ['dimensions'] : []),
      ...(result.delivered_at ? ['delivered_at'] : []),
    ]);
    expect(carrier.capabilities.length).toBeGreaterThan(0);
    for (const capability of carrier.capabilities) expect([...produced]).toContain(capability);
  });

  it('maps pickup, returned, unknown, and accepted events to safe descriptions', () => {
    const result = parseCiblexTrackingHtml(
      trackingPage({ rows: timeline.pickupRows }),
      TEST_TRACKING_NUMBER,
    );
    expect(result).toMatchObject({
      status: 'exception',
      events: [
        { description: 'Returned to sender', stage: 'returned' },
        { description: 'Ready for pickup', stage: 'ready_for_pickup' },
        { description: 'Shipment collected', stage: 'accepted' },
        { description: 'Statut provider nouveau', provider_status: 'Statut provider nouveau' },
      ],
    });
  });

  it('separates the echoed empty table from a bare empty response', () => {
    let error: unknown;
    try {
      parseCiblexTrackingHtml(emptyTrackingPage(), TEST_TRACKING_NUMBER);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(NoHistoryError);
    expect(error).toMatchObject({
      kind: 'indeterminate',
      reason: 'portal_not_found',
      status: 502,
      provider: 'Ciblex',
      message: 'Ciblex returned no parcel history',
    });

    let empty: unknown;
    try {
      parseCiblexTrackingHtml('', TEST_TRACKING_NUMBER);
    } catch (caught) {
      empty = caught;
    }
    expect(empty).toBeInstanceOf(IndeterminateError);
    expect(empty).not.toBeInstanceOf(NoHistoryError);
    expect(empty).toMatchObject({
      kind: 'indeterminate',
      status: 502,
      message: 'Ciblex returned an empty tracking response',
    });
  });

  it('rejects mismatched and malformed provider pages', () => {
    expect(() => parseCiblexTrackingHtml(
      trackingPage({ trackingNumber: '99999999999999' }),
      TEST_TRACKING_NUMBER,
    )).toThrow(SchemaError);
    expect(() => parseCiblexTrackingHtml(
      trackingPage({ trackingNumber: '99999999999999' }),
      TEST_TRACKING_NUMBER,
    )).toThrow('different shipment');
    expect(() => parseCiblexTrackingHtml('<html>generic page</html>', TEST_TRACKING_NUMBER))
      .toThrow('shipment identifier');
    let form: unknown;
    try {
      parseCiblexTrackingHtml('<html><p class="f_erreur">CODE BORDEREAU OBLIGATOIRE !</p></html>', TEST_TRACKING_NUMBER);
    } catch (caught) {
      form = caught;
    }
    expect(form).toBeInstanceOf(IndeterminateError);
    expect(form).not.toBeInstanceOf(NoHistoryError);
  });
});

describe('Ciblex tracker', () => {
  it('tracks full barcodes through the factory without rewriting them and skips unsupported recognition shapes', async () => {
    const full = '990000000000000000000001';
    const fetcher = vi.fn<typeof fetch>(async url => {
      expect(new URL(String(url)).searchParams.get('colis')).toBe(full);
      return new Response(trackingPage({ trackingNumber: full }));
    });
    const instance = adapter({ fetcher, env: {}, recorder: { step() {}, lookup() {} }, trawl: null, browserExecutablePath: null });
    expect(await instance.recognize!('unsupported')).toEqual({ known: false }); expect(fetcher).not.toHaveBeenCalled();
    expect((await instance.track({ number: full })).status).toBe('delivered'); expect(fetcher).toHaveBeenCalledTimes(1);
    // The empty table is Ciblex's own answer that it shows no parcel, as for a label not scanned yet.
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(new Response(emptyTrackingPage(full)));
    await expect(adapter({ fetcher: unknown, env: {}, recorder: { step() {}, lookup() {} }, trawl: null, browserExecutablePath: null }).recognize!(full))
      .resolves.toEqual({ known: false });
  });

  it('classifies endpoint errors and bounds actual response allocation', async () => {
    for (const [status,kind] of [[302,'indeterminate'],[404,'indeterminate'],[410,'indeterminate'],[403,'challenge'],[429,'rate_limited'],[503,'maintenance']] as const) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('',{status}));
      await expect(new CiblexTracker({fetcher}).fetch(TEST_TRACKING_NUMBER)).rejects.toMatchObject({kind}); expect(fetcher).toHaveBeenCalledTimes(1);
    }
    const oversized = vi.fn<typeof fetch>().mockResolvedValue(new Response(new Uint8Array(750_001)));
    await expect(new CiblexTracker({fetcher:oversized}).fetch(TEST_TRACKING_NUMBER)).rejects.toThrow('unexpectedly large');
  });

  it('honors the current HTTP encoding over the stale HTML meta tag', async () => {
    const body = trackingPage().replace('<body>', '<meta charset="ISO-8859-1"><body>');
    const utf8 = vi.fn<typeof fetch>().mockResolvedValue(new Response(body,{headers:{'Content-Type':'text/html;charset=UTF-8'}}));
    expect((await new CiblexTracker({fetcher:utf8}).fetch(TEST_TRACKING_NUMBER)).status).toBe('delivered');
    const latin = vi.fn<typeof fetch>().mockResolvedValue(new Response(Buffer.from(body,'latin1'),{headers:{'Content-Type':'text/html;charset=ISO-8859-1'}}));
    expect((await new CiblexTracker({fetcher:latin}).fetch(TEST_TRACKING_NUMBER)).status).toBe('delivered');
    const changed = vi.fn<typeof fetch>().mockResolvedValue(new Response(body,{headers:{'Content-Type':'text/html;charset=UTF-16'}}));
    await expect(new CiblexTracker({fetcher:changed}).fetch(TEST_TRACKING_NUMBER)).rejects.toMatchObject({kind:'schema'});
  });

  it('propagates caller cancellation and rejects late successes after a fractional total deadline', async () => {
    const immediate = vi.fn<typeof fetch>().mockResolvedValue(new Response(trackingPage()));
    await expect(new CiblexTracker({fetcher:immediate}).fetch(TEST_TRACKING_NUMBER,{signal:AbortSignal.abort()})).rejects.toBeInstanceOf(Error);
    await expect(new CiblexTracker({fetcher:immediate}).fetch(TEST_TRACKING_NUMBER,{budgetMs:0})).rejects.toMatchObject({kind:'budget'}); expect(immediate).not.toHaveBeenCalled();
    const controller=new AbortController();
    const pending=vi.fn<typeof fetch>(async (_url,init)=>{await new Promise((_resolve,reject)=>{init?.signal?.addEventListener('abort',()=>reject(init.signal?.reason),{once:true});});return new Response('');});
    const active=new CiblexTracker({fetcher:pending}).fetch(TEST_TRACKING_NUMBER,{signal:controller.signal}); controller.abort();
    await expect(active).rejects.toMatchObject({kind:'transport'});
    const late=vi.fn<typeof fetch>(async()=>{await new Promise(resolve=>setTimeout(resolve,35));return new Response(trackingPage());});
    await expect(new CiblexTracker({fetcher:late}).fetch(TEST_TRACKING_NUMBER,{budgetMs:20.5})).rejects.toMatchObject({kind:'budget'});
  });
  it('asks once more after an empty reply or a failed connection, and no other answer', async () => {
    for (const first of [() => Promise.resolve(new Response('')), () => Promise.reject(new TypeError('fetch failed'))]) {
      const step = vi.fn();
      const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(first).mockResolvedValue(new Response(trackingPage()));
      const instance = adapter({ fetcher, env: {}, recorder: { step, lookup() {} }, trawl: null, browserExecutablePath: null });
      expect(instance.steps).toEqual(['direct', 'retry']);
      await expect(instance.track({ number: TEST_TRACKING_NUMBER })).resolves.toMatchObject({ status: 'delivered' });
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(step.mock.calls.map(([record]) => record.step)).toEqual(['direct', 'retry']);
    }
    const down = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
    await expect(new CiblexTracker({ fetcher: down }).fetch(TEST_TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    expect(down).toHaveBeenCalledTimes(2);
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(new Response(emptyTrackingPage()));
    await expect(new CiblexTracker({ fetcher: unknown }).fetch(TEST_TRACKING_NUMBER)).rejects.toBeInstanceOf(NoHistoryError);
    expect(unknown).toHaveBeenCalledTimes(1);
  });

  it('fetches and parses the bounded anonymous official page', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      trackingPage(),
      { headers: { 'Content-Type': 'text/html; charset=UTF-8' } },
    ));

    await expect(new CiblexTracker({ timeoutMs: 1_000 }).fetch(TEST_TRACKING_NUMBER))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0]?.[0])).toBe(ciblexTrackingUrl(TEST_TRACKING_NUMBER));
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ cache: 'no-store', redirect: 'manual' });
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).has('cookie')).toBe(false);
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).has('authorization')).toBe(false);
  });

  it('recognizes the live wrong-number shape even though Ciblex returns HTTP 200', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(emptyTrackingPage('12345678901234')));
    await expect(new CiblexTracker({ timeoutMs: 1_000 }).fetch('12345678901234')).rejects.toMatchObject({
      name: 'NoHistoryError',
      kind: 'indeterminate',
      status: 502,
      message: 'Ciblex returned no parcel history',
    });

    fetcher.mockResolvedValueOnce(new Response('')).mockResolvedValueOnce(new Response(''));
    await expect(new CiblexTracker({ timeoutMs: 1_000 }).fetch('12345678901234'))
      .rejects.toThrow('empty tracking response');
  });
});
