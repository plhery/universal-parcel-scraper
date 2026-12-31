import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { AdapterRegistry } from '../../core/adapter/index.js';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { recognitionAskedCarriers, recognitionCandidates } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { CarrierError, NoHistoryError, NotFoundError } from '../../core/errors/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { resolveResult } from '../../core/result/resolve.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecord } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { viewerText } from '../../testing/viewerText.js';
import { createTracker } from '../../facade/index.js';
import { sameInstantIdentityPolicy } from '../../app.js';
import { LOCATOR_SEARCH } from '../la-poste/locator.js';
import { adapter, ChronopostTracker } from './adapter.js';
import { chronopostSentence, chronopostWorded } from './language.js';
import { normalizeChronopostNumber, parseChronopostTrackingXml } from './parser.js';
import { chronopostStage, statusMap } from './status.js';

const number = 'XT123456799TS';
const fixture = readFileSync(new URL('./fixtures/international.xml', import.meta.url), 'utf8');
const envelope = (body: string) => `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>${body}</s:Body></s:Envelope>`;
const empty = envelope(`<t:trackSkybillV2Response xmlns:t="http://cxf.tracking.soap.chronopost.fr/"><return><errorCode>0</errorCode><listEventInfoComp><skybillNumber>${number}</skybillNumber></listEventInfoComp></return></t:trackSkybillV2Response>`);
const scan = (code: string, date: string, label: string, infos: Record<string, string> = {}) => `<events><code>${code}</code>`
  + `<eventDate>${date}</eventDate><eventLabel>${label}</eventLabel><officeLabel>EXAMPLE HUB</officeLabel>`
  + Object.entries(infos).map(([name, value]) => `<infoCompList><name>${name}</name><value>${value}</value></infoCompList>`).join('')
  + '</events>';
const history = (...scans: string[]) => empty.replace('<skybillNumber>', scans.join('') + '<skybillNumber>');
const appointment = { 'Début créneau RDV': '27/06/2026 10:00', 'Fin créneau RDV': '27/06/2026 12:00' };
const prepared = scan('DC', '2026-06-26T18:00:00+02:00', "Colis en cours de préparation chez l'expéditeur", appointment);
const outForDelivery = scan('TA', '2026-06-27T07:05:43+02:00', 'Colis en cours de livraison par le livreur',
  { 'Début créneau RDV': '27/06/2026 10:00:00', 'Fin créneau RDV': '27/06/2026 12:00:00' });
const relay = { 'Type de retrait': 'Relais CHRONOPOST', 'Point de livraison': 'EXAMPLE RELAY - 1 EXAMPLE STREET - 00000 - EXAMPLE CITY - FR' };

describe('Chronopost direct tracking', () => {
  it("names La Poste for another post's letter or parcel item it scans on the way, but not for EMS or its own codes", () => {
    const transit = scan('TS ', '2026-06-26T22:00:00+02:00', "Colis en cours d'acheminement");
    const reply = (skybill: string) => parseChronopostTrackingXml(history(transit).split(number).join(skybill), skybill);
    expect(reply('LX123456785TW')).toMatchObject({ delivery_carrier: 'la-poste' });
    expect(reply('CP123456785CN')).toMatchObject({ delivery_carrier: 'la-poste' });
    for (const own of ['EE123456785TW', 'LX123456785FR', 'XT999999987TS', 'LX123456785JF']) {
      expect(reply(own)).not.toHaveProperty('delivery_carrier');
    }
  });
  it("holds back a row dated after the read, as the sender's announcement dated at its planned drop-off, as a step written ahead", () => {
    const sorted = scan('EC', '2026-06-26T16:13:38+02:00', 'Tri effectué dans l\'agence de départ');
    const moving = scan('TS', '2026-06-26T16:13:39+02:00', "Colis en cours d'acheminement");
    const announced = scan('DC', '2026-06-28T17:00:00+02:00', "Colis en cours de préparation chez l'expéditeur");
    const readAt = Date.parse('2026-06-26T17:30:00+02:00');
    const result = parseChronopostTrackingXml(history(sorted, moving, announced), number, readAt);
    expect(result).toMatchObject({ current_stage: 'in_transit', last_update: '2026-06-26T16:13:39+02:00',
      written_ahead: ['2026-06-28T17:00:00+02:00'] });
    expect(result.events?.map((event) => event.provider_code)).toEqual(['TS', 'EC']);
    expect(result.planned_events).toEqual([{ time: '2026-06-28T17:00:00+02:00', description: "Colis en cours de préparation chez l'expéditeur",
      stage: 'registered' }]);
    // A few minutes past the read is the clocks' drift, not a step written ahead.
    expect(parseChronopostTrackingXml(history(sorted, moving), number, Date.parse('2026-06-26T16:05:00+02:00')).events).toHaveLength(2);
    expect(() => parseChronopostTrackingXml(history(announced), number, readAt)).toThrow(NoHistoryError);
  });

  it('keeps the complete international history, precise clocks and a checked partner reference', () => {
    const result = parseChronopostTrackingXml(fixture, number);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit',
      last_update: '2026-01-04T18:38:28+01:00', delivery_carrier: 'dpd-de',
      delivery_tracking_number: '12340678901235R', destination_country: 'DE' });
    expect(result.events).toHaveLength(7);
    expect(result.events?.map(event => event.provider_code)).toEqual(['SM', 'TP', 'O', 'TS', 'SC', 'DB', 'DC']);
    expect(result.events?.[1]).toMatchObject({ location: 'EXAMPLE DEPOT - DE (depot 0001)', time: '2026-01-04T18:09:18+01:00' });
    expect(result.events?.[5]).toMatchObject({ location: 'EXAMPLE TOWN, FR', stage: 'accepted' });
    expect(result.events?.[6]).toMatchObject({ location: '', stage: 'registered' });
    // The point the sender announces is a shop, not where the recipient lives.
    expect(result.receiver_address).toBeUndefined();
    // Chronopost's comments follow its labels.
    expect(result.events?.map(event => event.description).slice(2, 5)).toEqual([
      "Colis en cours d'acheminement (Acheminé sur une liaison internationale)", "Colis en cours d'acheminement",
      "Tri effectué dans l'agence de départ (Colis pris en charge par Chronopost, en cours d'acheminement)"]);
    expect(JSON.stringify(result)).not.toMatch(/Point de livraison|Média utilisé|Rang/);
  });

  it('reads a scan with a comment after its label by the label, in either language, and lets it take over its row without one', () => {
    const [plain, commented] = ["Colis en cours d'acheminement", "Colis en cours d'acheminement (Acheminé sur une liaison internationale)"];
    expect(statusMap.stage('O', normalizeStatusWording(commented))).toBe('in_transit');
    expect(statusMap.stage('O', normalizeStatusWording('Outbound linehaul scan (Acheminé sur une liaison internationale)'))).toBe('in_transit');
    expect(statusMap.stage('S', normalizeStatusWording('Colis bloqué : documents manquants (facture ou documents douaniers) (Synthetic comment)'))).toBe('exception');
    expect(statusMap.gapNote?.('CL', normalizeStatusWording('Instruction de livraison reçue (Synthetic comment)'))).toBeTruthy();
    const worded = chronopostWorded(parseChronopostTrackingXml(fixture, number), 'en');
    expect(worded.events?.[2]?.description).toBe('Outbound linehaul scan (Carried on an international line)');
    const matches = sameInstantIdentityPolicy('chronopost', { supportsScanMatching: true })!.matches!;
    const stored = { stage: 'in_transit', description: plain, location: 'EXAMPLE HUB', providerCode: 'O' };
    expect(chronopostSentence('O', commented, 'en')).toBe('Outbound linehaul scan (Carried on an international line)');
    expect(chronopostSentence('O', `${plain} (Synthetic comment)`, 'en')).toBe('Outbound linehaul scan (Synthetic comment)');
    expect(matches({ ...stored, description: chronopostSentence('O', commented, 'en') }, stored)).toBe(true);
    expect(matches({ ...stored, description: commented }, stored)).toBe(true);
    expect(matches({ ...stored, description: commented }, { ...stored, description: 'Outbound linehaul scan' })).toBe(true);
    expect(matches({ ...stored, description: commented }, { ...stored, providerCode: 'TS' })).toBe(false);
  });

  it("reads a delivery partner's missed rounds as attempts by their reason, and its postponement as a delay", () => {
    const missed = readFileSync(new URL('./fixtures/partner-missed-rounds.xml', import.meta.url), 'utf8');
    const result = parseChronopostTrackingXml(missed, number);
    expect(result).toMatchObject({ current_stage: 'failed_attempt', last_update: '2026-01-08T10:33:12+01:00' });
    const rows = (result.events ?? []).filter(event => event.provider_code === 'N')
      .map(event => [event.description, event.stage, event.stage_source]);
    expect(rows).toEqual([
      ['Colis non livré : entreprise fermée', 'failed_attempt', 'carrier_map'],
      ['Colis non livré : client absent', 'failed_attempt', 'carrier_map'],
      ['Livraison reportée', 'in_transit', 'carrier_map'],
      // Two minutes after the first, past the recipient's instruction: the same attempt told again.
      ["Colis non livré : changement d'adresse nécessaire", 'failed_attempt', 'none'],
      ['Colis non livré', 'failed_attempt', 'carrier_map'],
    ]);
    // A reason not seen yet, which may be no attempt (a refusal, a damaged parcel), is left to review.
    expect(statusMap.stage('N', normalizeStatusWording('Colis non livré : colis refusé'))).toBeUndefined();
  });

  it("shows a scan filed under a depot's own name and the network's once, at the depot's own", () => {
    const row = (code: string, date: string, office: string, place = '') => scan(code, date, 'Colis en transit', place ? { Lieu: place } : {})
      .replace('EXAMPLE HUB', office);
    const places = (...rows: string[]) => parseChronopostTrackingXml(history(...rows), number).events!.map(event => event.location);
    const own = row('TS', '2026-07-21T10:00:00+02:00', 'EXAMPLETOWN INTER CHRONOPOST');
    const network = row('TS', '2026-07-21T10:00:00+02:00', 'EXAMPLETOWN', 'Exampletown - Paris - FR');
    expect(places(own, network)).toEqual(['EXAMPLETOWN INTER CHRONOPOST']);
    expect(places(network, own)).toEqual(['EXAMPLETOWN INTER CHRONOPOST']);
    expect(places(network)).toEqual(['Exampletown - Paris - FR']);
    // Another code, second or town is another scan.
    expect(places(own, row('O', '2026-07-21T10:00:00+02:00', 'EXAMPLETOWN', 'Exampletown - Paris - FR'))).toHaveLength(2);
    expect(places(own, row('TS', '2026-07-21T10:00:01+02:00', 'EXAMPLETOWN', 'Exampletown - Paris - FR'))).toHaveLength(2);
    expect(places(own, row('TS', '2026-07-21T10:00:00+02:00', 'SAMPLEVILLE', 'Sampleville - FR'))).toHaveLength(2);
  });

  it("dates a partner depot's scan on its town's clock when Chronopost gives it Paris's offset", () => {
    const depot = (date: string, place: string) => scan('TS', date, "Colis en cours d'acheminement", { Lieu: place });
    const result = parseChronopostTrackingXml(history(
      depot('2026-07-21T19:48:00+02:00', 'Example Town - DE (depot 0001)'),
      depot('2026-07-22T09:49:10+02:00', 'Lisboa - PT (depot 0002)'),
      depot('2026-07-23T08:30:00+02:00', 'Ponta Delgada - PT (depot 0003)'),
    ), number);
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-07-23T08:30:00' });
    expect(result.events?.map(event => event.time ?? null)).toEqual([null, null, '2026-07-21T19:48:00+02:00']);
    expect(result.events?.map(event => event.local_time ?? null)).toEqual(['2026-07-23T08:30:00', '2026-07-22T09:49:10', null]);
    const dated = dateLocalClocks('chronopost', normalizeCarrierResult(result));
    expect(dated).toMatchObject({ last_update: '2026-07-23T08:30:00+00:00' });
    expect(dated.events?.slice(0, 2)).toMatchObject([
      { time: '2026-07-23T08:30:00+00:00', time_zone: 'Atlantic/Azores', time_zone_basis: 'place' },
      { time: '2026-07-22T09:49:10+01:00', time_zone: 'Europe/Lisbon', time_zone_basis: 'place' }]);
    // Another offset is the scan's own, and stays.
    for (const date of ['2026-07-22T09:49:10+01:00', '2026-07-22T08:49:10Z']) {
      expect(parseChronopostTrackingXml(history(depot(date, 'Lisboa - PT (depot 0002)')), number).events?.[0])
        .toMatchObject({ time: date });
    }
  });

  it("dates a scan at a partner's town without a depot, or in Guadeloupe, on that place's clock", () => {
    const at = (code: string, date: string, label: string, officeLabel: string, place = '') => `<events><code>${code}</code>`
      + `<eventDate>${date}</eventDate><eventLabel>${label}</eventLabel><officeLabel>${officeLabel}</officeLabel>`
      + `${place ? `<infoCompList><name>Lieu</name><value>${place}</value></infoCompList>` : ''}</events>`;
    const moving = "Colis en cours d'acheminement";
    const dated = (...scans: string[]) => dateLocalClocks('chronopost', normalizeCarrierResult(parseChronopostTrackingXml(history(...scans), number)))
      .events!.map(event => event.time).reverse();
    expect(dated(
      at('O', '2026-01-05T06:19:00+01:00', moving, 'CHRONOPOST NETWORKS', 'Birmingham - GB'),
      at('O', '2026-01-05T06:19:00+01:00', moving, 'CHRONOPOST NETWORKS', 'Hinckley - GB (depot 0001)'),
      at('TS', '2026-01-05T18:00:00+01:00', moving, 'CHRONOPOST NETWORKS', 'Roissy - Paris - FR'),
    )).toEqual(['2026-01-05T06:19:00+00:00', '2026-01-05T06:19:00+00:00', '2026-01-05T18:00:00+01:00']);
    expect(dated(
      at('TP', '2026-01-05T11:30:00+01:00', moving, 'ROISSY CHRONOPOST'),
      at('TP', '2026-01-05T15:52:00+01:00', moving, 'GUADELOUPE CHRONOPOST'),
      at('ST', '2026-01-05T17:34:00+01:00', 'Colis dédouané', 'CHRONOPOST NETWORKS', 'Chronopost networks - GUADELOUPE - GP'),
      at('TA', '2026-01-06T06:47:00+01:00', 'Colis en cours de livraison par le livreur', 'GUADELOUPE CEI'),
      at('AB', '2026-01-06T11:40:00+01:00', 'Colis mis à disposition au point de retrait', 'LE GOSIER - GP - 05.90.00.00.00'),
      at('SM', '2026-01-06T17:10:00+01:00', 'Destinataire informé par SMS ou mail', "Service d'avisage"),
    )).toEqual(['2026-01-05T11:30:00+01:00', '2026-01-05T15:52:00-04:00', '2026-01-05T17:34:00-04:00',
      '2026-01-06T06:47:00-04:00', '2026-01-06T11:40:00-04:00', '2026-01-06T17:10:00+01:00']);
    // The other overseas departments keep the instant.
    expect(dated(at('ST', '2026-01-05T05:20:00+01:00', 'Colis dédouané', 'CHRONOPOST NETWORKS', 'Chronopost networks - REUNION - RE')))
      .toEqual(['2026-01-05T05:20:00+01:00']);
  });

  it('drops office labels that name a service or the sender, and the stored scan that had one keeps its row', () => {
    const office = (code: string, at: string, label: string, officeLabel: string) => `<events><code>${code}</code>`
      + `<eventDate>${at}</eventDate><eventLabel>${label}</eventLabel><officeLabel>${officeLabel}</officeLabel></events>`;
    const notice = 'Destinataire informé par SMS ou mail';
    const result = parseChronopostTrackingXml(history(
      office('DC', '2026-01-01T11:51:21+01:00', "Colis en cours de préparation chez l'expéditeur", 'EXAMPLE SHOP SARL'),
      office('TS', '2026-01-03T15:01:15+01:00', "Colis en cours d'acheminement", 'EXAMPLE HUB CHRONOPOST'),
      office('TP', '2026-01-04T18:09:18+01:00', "Colis en cours d'acheminement", 'CHRONOPOST NETWORKS'),
      office('SM', '2026-01-04T18:09:18+01:00', notice, "Service d'avisage"),
    ), number);
    const scans = (result.events ?? []).map(event => ({ time: event.time, stage: event.stage ?? '',
      description: event.description ?? '', location: event.location ?? '', providerCode: event.provider_code ?? '' }));
    expect(scans.map(event => [event.providerCode, event.location])).toEqual([
      ['SM', ''], ['TP', ''], ['TS', 'EXAMPLE HUB CHRONOPOST'], ['DC', ''],
    ]);
    // The rows an earlier release stored with the label; the hub's scan keeps its identity and is not asked.
    const labels: Record<string, string> = { SM: "Service d'avisage", TP: 'CHRONOPOST NETWORKS', DC: 'EXAMPLE SHOP SARL' };
    const stored = scans.filter(scan => labels[scan.providerCode]).map(scan => ({ ...scan, location: labels[scan.providerCode]! }));
    const policy = sameInstantIdentityPolicy('chronopost', { supportsScanMatching: true })!;
    // As the app matches: one row at the scan's instant, and that row matching no other scan of the batch.
    const takenOver = scans.filter(scan => labels[scan.providerCode]).map((scan) => {
      const rows = stored.filter(row => row.time === scan.time && policy.matches!(scan, row));
      const others = scans.filter(other => other.time === scan.time && rows[0] && policy.matches!(other, rows[0]));
      return rows.length === 1 && others.length === 1 ? rows[0]!.location : null;
    });
    expect(takenOver).toEqual(["Service d'avisage", 'CHRONOPOST NETWORKS', 'EXAMPLE SHOP SARL']);
    // A preparation scan at one of Chronopost's agencies keeps it.
    const agency = parseChronopostTrackingXml(history(
      office('DC', '2026-01-01T11:51:21+01:00', "Colis en cours de préparation chez l'expéditeur", 'EXAMPLE TOWN CHRONOPOST')), number);
    expect(agency.events).toMatchObject([{ location: 'EXAMPLE TOWN CHRONOPOST' }]);
  });

  it("lets a scan take over the row an earlier release stored from La Poste's feed, less than a minute away", () => {
    const office = (code: string, at: string, label: string, officeLabel = 'EXAMPLE HUB CHRONOPOST') => `<events><code>${code}</code>`
      + `<eventDate>${at}</eventDate><eventLabel>${label}</eventLabel><officeLabel>${officeLabel}</officeLabel></events>`;
    const [preparation, sorting, transit, round, notice, instruction, delivery] = [
      "Colis en cours de préparation chez l'expéditeur", "Tri effectué dans l'agence de départ", "Colis en cours d'acheminement",
      'Colis en cours de livraison par le livreur', 'Destinataire informé par SMS ou mail', 'Instruction de livraison reçue',
      'Livraison effectuée'];
    const result = parseChronopostTrackingXml(history(
      office('DC', '2026-01-01T09:14:51+01:00', preparation, 'Web Services'),
      office('SC', '2026-01-01T17:32:19+01:00', sorting),
      office('TS', '2026-01-01T17:32:20+01:00', transit),
      office('TS', '2026-01-02T04:10:05+01:00', transit),
      office('O', '2026-01-02T04:10:40+01:00', transit),
      office('TA', '2026-01-02T08:00:00+01:00', round),
      office('CL', '2026-01-02T08:00:00+01:00', instruction),
      office('SM', '2026-01-02T08:00:00+01:00', notice, "Service d'avisage"),
      office('D', '2026-01-02T11:59:46+01:00', delivery),
    ), number);
    const scans = (result.events ?? []).map(event => ({ time: event.time ?? '', stage: event.stage ?? '',
      description: event.description ?? '', location: event.location ?? '', providerCode: event.provider_code ?? '' }));
    // The transit written again under O at the same office 35 s later is the same scan.
    expect(scans.map(scan => scan.providerCode)).toEqual(['D', 'SM', 'CL', 'TA', 'TS', 'TS', 'SC', 'DC']);
    // La Poste's feed gave the same scans to the minute, under its codes and stages, with no office.
    const copy = (providerCode: string, time: string, description: string, stage: string) => ({ time, stage, description, location: '', providerCode });
    const stored = [
      copy('DR1', '2026-01-01T09:14:00+01:00', preparation, 'registered'),
      copy('ET1', '2026-01-01T17:32:00+01:00', sorting, 'in_transit'),
      copy('ET1', '2026-01-01T17:32:00+01:00', transit, 'in_transit'),
      copy('ET1', '2026-01-02T04:10:00+01:00', transit, 'in_transit'),
      copy('MD1', '2026-01-02T08:00:00+01:00', round, 'out_for_delivery'),
      copy('MD2', '2026-01-02T08:00:00+01:00', instruction, 'in_transit'),
      copy('DI1', '2026-01-02T11:59:00+01:00', delivery, 'delivered'),
      // Another notice, stored from Chronopost's own reply, which the history no longer lists.
      copy('SM', '2026-01-02T08:00:30+01:00', notice, 'out_for_delivery'),
    ];
    const policy = sameInstantIdentityPolicy('chronopost', { supportsScanMatching: true })!;
    expect(policy).toMatchObject({ matchEachScan: true, matchWithinMinute: true });
    // As the app matches: rows less than a minute away, each scan's one row matching no other scan.
    const near = (scan: typeof stored[number], row: typeof stored[number]) =>
      Math.abs(Date.parse(scan.time) - Date.parse(row.time)) < 60_000 && policy.matches!(scan, row);
    const takenOver = scans.map((scan) => {
      const rows = stored.filter(row => near(scan, row));
      return rows.length === 1 && scans.filter(other => near(other, rows[0]!)).length === 1 ? stored.indexOf(rows[0]!) : null;
    });
    // The notice is no copy.
    expect(takenOver).toEqual([6, null, 5, 4, 3, 2, 1, 0]);
    expect(policy.matches!(scans[0]!, { ...stored[6]!, location: 'EXAMPLE TOWN' })).toBe(false);
    expect(policy.matches!(scans[0]!, { ...stored[6]!, description: 'Livraison effectuée en relais' })).toBe(false);
    expect(policy.matches!({ ...scans[0]!, providerCode: 'DI1' }, stored[6]!)).toBe(false);
  });

  it('keeps delivery when a later notification records activity', () => {
    const xml = fixture.replace('<code>TP </code>', '<code>DL </code>')
      .replace(/(<code>DL <\/code>[\s\S]*?<eventLabel>)[^<]+/, '$1Livraison effectuée');
    const result = parseChronopostTrackingXml(xml, number);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(result.events?.[0]).toMatchObject({ stage: 'delivered', stage_source: 'none' });
    expect(result.events?.[1]).toMatchObject({ stage: 'delivered', stage_source: 'wording:language' });
  });

  describe('redelivery day', () => {
    const scan = (code: string, at: string, label: string, extras = '') => `<events><code>${code}</code><eventDate>${at}</eventDate>`
      + `<eventLabel>${label}</eventLabel><officeLabel>EXAMPLE HUB CHRONOPOST</officeLabel>${extras}</events>`;
    const extra = (name: string, value: string) => `<infoCompList><name>${name}</name><value>${value}</value></infoCompList>`;
    const instruction = (day: string, at = '2026-01-05T10:00:00+01:00') => scan('CL ', at, 'Instruction de livraison reçue',
      extra('Origine', 'Client via page de suivi') + extra('Date de relivraison', day)
      + extra('Instruction choisie', 'Reprogrammation de la date de livraison'));
    const tracked = (...scans: string[]) => parseChronopostTrackingXml(fixture.replace('<skybillNumber>', `${scans.join('')}<skybillNumber>`), number);
    const sorting = (at: string) => scan('SD ', at, "Tri effectué dans l'agence de distribution");
    const round = (at: string) => scan('TA ', at, 'Colis en cours de livraison par le livreur');

    it('reads the day the recipient chose without projecting the instruction details', () => {
      const result = tracked(instruction('07/01/2026'), sorting('2026-01-07T05:40:00+01:00'), round('2026-01-07T07:50:00+01:00'));
      expect(result).toMatchObject({ status: 'out_for_delivery', expected_delivery: '2026-01-07' });
      expect(result.events?.[2]).toMatchObject({ description: 'Instruction de livraison reçue', provider_code: 'CL' });
      expect(JSON.stringify(result)).not.toMatch(/Client via page|Reprogrammation|07\/01\/2026/);
      expect(parseChronopostTrackingXml(fixture, number).expected_delivery).toBeNull();
    });

    it('uses only the newest instruction', () => {
      expect(tracked(instruction('07/01/2026'), instruction('09/01/2026', '2026-01-06T09:00:00+01:00')).expected_delivery).toBe('2026-01-09');
      expect(tracked(instruction('07/01/2026'), instruction('9/1/2026', '2026-01-06T09:00:00+01:00')).expected_delivery).toBe('2026-01-09');
      for (const day of ['31/02/2026', '2026-01-09', 'Samedi']) {
        expect(tracked(instruction('07/01/2026'), instruction(day, '2026-01-06T09:00:00+01:00')).expected_delivery).toBeNull();
      }
    });

    it('ends the day after delivery, a failed attempt, a pickup point or a later scan', () => {
      const notice = scan('SM ', '2026-01-07T12:45:00+01:00', 'Destinataire informé par SMS ou mail', extra('Type du message', 'Echec de livraison'));
      expect(tracked(instruction('07/01/2026'), round('2026-01-07T07:50:00+01:00'), notice).expected_delivery).toBe('2026-01-07');
      for (const ending of [
        scan('D  ', '2026-01-07T10:55:00+01:00', 'Livraison effectuée'),
        scan('NA ', '2026-01-07T12:20:00+01:00', "Echec de livraison, en attente d'instructions pour nouvelle livraison"),
        scan('AB ', '2026-01-07T10:10:00+01:00', 'Colis mis à disposition au point de retrait'),
        sorting('2026-01-08T05:40:00+01:00'),
      ]) {
        expect(tracked(instruction('07/01/2026'), round('2026-01-07T07:50:00+01:00'), ending).expected_delivery).toBeNull();
      }
    });
  });

  it('does not let a relayed code override contradictory wording', () => {
    expect(chronopostStage('DC', 'Livraison effectuée')).toMatchObject({ stage: 'delivered', source: 'wording:language' });
    expect(chronopostStage('UNKNOWN', 'Unmapped carrier message')).toEqual({ stage: 'pending', source: 'none' });
  });

  it.each([
    ['EA', "Colis faisant partie d'une expédition groupée", 'registered'],
    ['PC', 'Colis pris en charge par le transporteur', 'accepted'],
    ['PE', 'Colis pris en charge par le transporteur', 'accepted'],
    ['E', 'Colis dédouané', 'in_transit'],
    ['DY', 'Colis enregistré par le bureau de poste', 'accepted'],
    ['DV', 'Colis déposé en point de vente Chronopost', 'accepted'],
    ['EC', "Tri effectué dans l'agence de départ", 'in_transit'],
    ['T', "Entrée dans l'agence", 'in_transit'],
    ['TT', 'Colis remis par le relais Pickup au chauffeur', 'accepted'],
    ['EI', 'Colis entré dans le pays de destination', 'in_transit'],
    ['SJ', "Problème douanier résolu, colis en cours d'acheminement", 'in_transit'],
    ['SD', "Tri effectué dans l'agence de distribution", 'in_transit'],
    ['A2', "Colis retardé à l'agence de distribution", 'in_transit'],
    ['CR', "Colis retardé durant l'acheminement", 'in_transit'],
    ['AT', "Colis retardé durant l'acheminement", 'in_transit'],
    ['IS', 'Livraison prévue lundi prochain', 'in_transit'],
    ['SD', 'Livraison reportée de 24h', 'in_transit'],
    ['IA', 'Livraison reportée de 24h', 'in_transit'],
    ['N', 'Livraison reportée', 'in_transit'],
    ['N', 'Livraison reportée à la demande du destinataire', 'in_transit'],
    ['N', 'Colis non livré', 'failed_attempt'],
    ['N', 'Colis non livré : client absent', 'failed_attempt'],
    ['N', "Colis non livré : changement d'adresse nécessaire", 'failed_attempt'],
    ['N', 'Colis non livré : entreprise fermée', 'failed_attempt'],
    ['N', 'Colis non livré : destinataire en congés', 'failed_attempt'],
    ['TA', 'Colis en cours de livraison', 'out_for_delivery'],
    ['TA', 'Colis en cours de livraison par le livreur', 'out_for_delivery'],
    ['RB', 'Colis en cours de livraison au point de retrait', 'in_transit'],
    ['IP', 'Colis en instance au point de retrait', 'in_transit'],
    ['AB', 'Colis mis à disposition au point de retrait', 'ready_for_pickup'],
    ['AB', 'Colis réceptionné par le point de retrait.', 'ready_for_pickup'],
    ['SD', 'Colis mis à disposition au point de retrait', 'ready_for_pickup'],
    ['MD', 'Colis mis à disposition au point de retrait', 'ready_for_pickup'],
    ['D', 'Livraison effectuée', 'delivered'],
    ['D1', 'Livraison effectuée', 'delivered'],
    ['RI', 'Colis remis au destinataire au point de retrait', 'delivered'],
    ['P', "Echec de livraison suite à l'absence du destinataire.", 'failed_attempt'],
    ['RC', "Echec de livraison, en attente d'instructions pour nouvelle livraison", 'failed_attempt'],
    ['NA', "Echec de livraison, en attente d'instructions pour nouvelle livraison", 'failed_attempt'],
    ['SK', "Colis en attente d'informations complémentaires de votre part", 'exception'],
    ['S', 'Colis bloqué : colis endommagé ou emballage insuffisant', 'exception'],
    ['S', 'Colis bloqué : documents manquants (facture ou documents douaniers)', 'exception'],
    ['S', 'Colis bloqué : documents incorrects (valeur, description marchandise..)', 'exception'],
    ['AV', "En attente d'informations complémentaires pour nouvelle livraison", 'exception'],
    ['S', 'Colis non connecté', 'in_transit'],
    ['S', 'Retard probable', 'in_transit'],
    ['S', 'Colis retardé', 'in_transit'],
    // An X-ray screening on the way abroad, before customs releases the parcel.
    ['S', 'Colis retardé : contrôle rayon X', 'in_transit'],
    ['S', 'Colis non connecté : retard probable de 24h', 'in_transit'],
    ['R', 'Colis en retour expéditeur', 'exception'],
    ['FI', "Fin d'instance", 'exception'],
    ['RO', "Colis reconditionné pendant l'acheminement", 'in_transit'],
    ['FC', 'Colis sorti du CRESA', 'in_transit'],
  ])('maps the observed %s scan when its wording agrees', (code, label, stage) => {
    expect(chronopostStage(code, label)).toEqual({ stage, source: 'carrier_map' });
    expect(chronopostStage(code, 'Unmapped carrier message')).toEqual({ stage: 'pending', source: 'none' });
    expect(statusMap.stage(code, normalizeStatusWording(label))).toBe(stage);
  });

  it('reads a wording a provider relays without its code', () => {
    expect(statusMap.stage(null, normalizeStatusWording(" Colis déposé par l'expéditeur "))).toBe('accepted');
    expect(statusMap.stage(null, normalizeStatusWording('COLIS EN RETOUR EXPÉDITEUR'))).toBe('exception');
    expect(statusMap.stage(null, normalizeStatusWording('Unmapped carrier message'))).toBeUndefined();
  });

  it('maps each wording a code carries on its own, and no other code\'s', () => {
    expect(statusMap.stage('SD', normalizeStatusWording('Livraison reportée de 24h'))).toBe('in_transit');
    expect(statusMap.stage('SD', normalizeStatusWording("Tri effectué dans l'agence de distribution"))).toBe('in_transit');
    expect(statusMap.stage('IA', normalizeStatusWording("Tri effectué dans l'agence de distribution"))).toBeUndefined();
    expect(statusMap.stage('IA', normalizeStatusWording("Colis retardé à l'agence de distribution"))).toBeUndefined();
    expect(statusMap.stage('EA', normalizeStatusWording('Livraison reportée de 24h'))).toBeUndefined();
    // Without a code, every code that carries it gives it the same stage.
    expect(statusMap.stage(null, normalizeStatusWording('Livraison reportée de 24h'))).toBe('in_transit');
  });

  it('reads the newest appointment window or redelivery day until it passes or the parcel stops moving', () => {
    expect(parseChronopostTrackingXml(history(prepared), number)).toMatchObject({
      current_stage: 'registered', expected_delivery: '2026-06-27 10:00–12:00' });
    expect(parseChronopostTrackingXml(history(prepared, outForDelivery), number)).toMatchObject({
      current_stage: 'out_for_delivery', expected_delivery: '2026-06-27 10:00–12:00' });
    const failed = scan('P', '2026-06-27T11:02:54+02:00', "Echec de livraison suite à l'absence du destinataire.");
    expect(parseChronopostTrackingXml(history(prepared, outForDelivery, failed), number)).toMatchObject({
      status: 'exception', current_stage: 'failed_attempt', expected_delivery: null });
    const instruction = scan('CL', '2026-06-27T11:10:00+02:00', 'Instruction de livraison reçue',
      { ...appointment, 'Date de relivraison': '29/06/2026' });
    expect(parseChronopostTrackingXml(history(prepared, outForDelivery, failed, instruction), number)).toMatchObject({
      current_stage: 'failed_attempt', expected_delivery: '2026-06-29' });
    const delayed = scan('A2', '2026-06-30T09:00:00+02:00', "Colis retardé à l'agence de distribution");
    expect(parseChronopostTrackingXml(history(prepared, outForDelivery, failed, instruction, delayed), number))
      .toMatchObject({ current_stage: 'in_transit', expected_delivery: null });
    const invalid: Record<string, string>[] = [{ 'Début créneau RDV': '31/02/2026 10:00', 'Fin créneau RDV': '31/02/2026 12:00' },
      { 'Début créneau RDV': '27/06/2026 12:00', 'Fin créneau RDV': '27/06/2026 10:00' },
      { 'Début créneau RDV': '28/06/2026 10:00', 'Fin créneau RDV': '27/06/2026 12:00' },
      { 'Début créneau RDV': '27/06/2026 10:00' }, { 'Date de relivraison': '2026-06-29' }];
    for (const infos of invalid) {
      const xml = history(scan('DC', '2026-06-26T18:00:00+02:00', "Colis en cours de préparation chez l'expéditeur", infos));
      expect(parseChronopostTrackingXml(xml, number).expected_delivery).toBeNull();
    }
  });

  it('plans the delivery for the coming Monday from a weekend "lundi prochain" until Monday passes', () => {
    // 27 June 2026 is a Saturday.
    const sorted = scan('SD', '2026-06-27T04:46:04+02:00', "Tri effectué dans l'agence de distribution");
    const monday = scan('IS', '2026-06-27T04:47:04+02:00', 'Livraison prévue lundi prochain');
    expect(parseChronopostTrackingXml(history(sorted, monday), number)).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-06-29' });
    const round = scan('TA', '2026-06-29T07:05:00+02:00', 'Colis en cours de livraison par le livreur');
    expect(parseChronopostTrackingXml(history(sorted, monday, round), number)).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-06-29' });
    const tuesday = scan('SD', '2026-06-30T06:25:00+02:00', "Tri effectué dans l'agence de distribution");
    expect(parseChronopostTrackingXml(history(sorted, monday, tuesday), number).expected_delivery).toBeNull();
    // Early in the week "lundi prochain" could be a week on: no day.
    const midweek = scan('IS', '2026-06-30T06:26:00+02:00', 'Livraison prévue lundi prochain');
    const booked = scan('IS', '2026-06-29T09:00:00+02:00', 'Rendez-vous',
      { 'Début créneau RDV': '01/07/2026 09:00', 'Fin créneau RDV': '01/07/2026 12:00' });
    expect(parseChronopostTrackingXml(history(booked, midweek), number).expected_delivery).toBeNull();
    expect(parseChronopostTrackingXml(history(tuesday, midweek), number).expected_delivery).toBeNull();
  });

  it('keeps both days of an appointment across two days until its last day passes', () => {
    const twoDays = { 'Début créneau RDV': '27/06/2026 08:00', 'Fin créneau RDV': '28/06/2026 18:00:00' };
    const booked = scan('DC', '2026-06-26T18:00:00+02:00', "Colis en cours de préparation chez l'expéditeur", twoDays);
    const window = { expected_delivery_from: '2026-06-27', expected_delivery: '2026-06-28' };
    expect(normalizeCarrierResult(parseChronopostTrackingXml(history(booked), number))).toMatchObject(window);
    const firstDay = scan('SD', '2026-06-27T06:25:00+02:00', "Tri effectué dans l'agence de distribution");
    expect(parseChronopostTrackingXml(history(booked, firstDay), number)).toMatchObject({ current_stage: 'in_transit', ...window });
    const lastDay = scan('TA', '2026-06-28T07:05:00+02:00', 'Colis en cours de livraison par le livreur');
    expect(parseChronopostTrackingXml(history(booked, firstDay, lastDay), number))
      .toMatchObject({ current_stage: 'out_for_delivery', ...window });
    const later = scan('SD', '2026-06-29T06:25:00+02:00', "Tri effectué dans l'agence de distribution");
    const lapsed = parseChronopostTrackingXml(history(booked, firstDay, later), number);
    expect(lapsed.expected_delivery).toBeNull();
    expect(lapsed).not.toHaveProperty('expected_delivery_from');
    // A redelivery day on a later scan replaces the window, start and all.
    const chosen = scan('CL', '2026-06-27T11:10:00+02:00', 'Instruction de livraison reçue', { 'Date de relivraison': '30/06/2026' });
    const redelivered = parseChronopostTrackingXml(history(booked, firstDay, chosen), number);
    expect(redelivered.expected_delivery).toBe('2026-06-30');
    expect(redelivered).not.toHaveProperty('expected_delivery_from');
    // A window within one day stays its slot, without a start.
    expect(parseChronopostTrackingXml(history(prepared), number)).not.toHaveProperty('expected_delivery_from');
  });

  it('never tells the relay or agency a recipient asks for as their address', () => {
    const point = { Origine: 'Client via page de suivi', 'Point de livraison': 'EXAMPLE RELAY - 1 EXAMPLE STREET - 00000 - EXAMPLE CITY - FR' };
    const asked = (wish: string) => parseChronopostTrackingXml(history(prepared, outForDelivery,
      scan('CL', '2026-06-27T10:07:00+02:00', 'Instruction de livraison reçue', { ...point, 'Instruction choisie': wish })), number);
    for (const wish of ['Mise à disposition dans un relais Pickup', "Mise à disposition a l'agence"]) {
      expect(asked(wish).receiver_address).toBeUndefined();
      expect(asked(wish)).toMatchObject({ current_stage: 'out_for_delivery', delivery_note: wish });
      expect(asked(wish).pickup_point).toBeUndefined();
    }
    // Another address the recipient gives is theirs.
    expect(asked("Changement d'adresse").receiver_address).toBe('EXAMPLE RELAY\n1 EXAMPLE STREET\n00000 EXAMPLE CITY');
  });

  it("keeps the stage the parcel had through the recipient's delivery instruction", () => {
    const instruction = (at: string) => scan('CL', at, 'Instruction de livraison reçue', { Origine: 'Destinataire' });
    const during = parseChronopostTrackingXml(history(prepared, outForDelivery, instruction('2026-06-27T10:07:00+02:00')), number);
    expect(during).toMatchObject({ current_stage: 'out_for_delivery', current_stage_source: 'carrier_map',
      last_status_text: 'Instruction de livraison reçue' });
    expect(during.events?.[0]).toMatchObject({ provider_code: 'CL', stage: 'out_for_delivery', stage_source: 'none' });
    const asked = scan('SK', '2026-06-27T12:00:00+02:00', "Colis en attente d'informations complémentaires de votre part");
    expect(parseChronopostTrackingXml(history(prepared, asked, instruction('2026-06-27T12:30:00+02:00')), number))
      .toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(parseChronopostTrackingXml(history(instruction('2026-06-27T10:07:00+02:00')), number))
      .toMatchObject({ current_stage: 'pending', current_stage_source: 'none' });
    expect(statusMap.stage('CL', normalizeStatusWording('Instruction de livraison reçue'))).toBeUndefined();
    expect(statusMap.gaps.map(gap => gap.code)).toEqual(['SM', 'CL', 'PM', 'I', 'NN', 'S']);
  });

  it('keeps the stage the parcel already had through a payment notice', () => {
    const arrived = scan('EI', '2026-06-28T09:00:00+02:00', 'Colis entré dans le pays de destination');
    const notified = scan('SM', '2026-06-30T08:00:00+02:00', 'Destinataire informé par SMS ou mail');
    const payment = scan('PM', '2026-06-30T08:01:00+02:00', 'Information paiement');
    const result = parseChronopostTrackingXml(history(prepared, arrived, notified, payment), number);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Information paiement' });
    expect(result.events?.[0]).toMatchObject({ provider_code: 'PM', stage: 'in_transit', stage_source: 'none' });
    expect(statusMap.stage('PM', normalizeStatusWording('Information paiement'))).toBeUndefined();
  });

  it("reads the departure agency's sort right after the sender's announcement as the collection", () => {
    const sorted = (code: string, at: string) => scan(code, at, "Tri effectué dans l'agence de départ");
    const collected = parseChronopostTrackingXml(history(prepared, sorted('EC', '2026-06-27T08:46:52+02:00')), number);
    expect(collected).toMatchObject({ status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier_map' });
    const moved = parseChronopostTrackingXml(history(prepared, sorted('SC', '2026-06-27T08:46:52+02:00'),
      scan('TS', '2026-06-27T08:46:53+02:00', "Colis en cours d'acheminement")), number);
    expect(moved.events?.map(event => [event.provider_code, event.stage])).toEqual([['TS', 'in_transit'], ['SC', 'accepted'], ['DC', 'registered']]);
    // After the sender's drop-off, the sort is on the way.
    const dropped = scan('DB', '2026-06-27T08:00:00+02:00', "Colis déposé par l'expéditeur");
    expect(parseChronopostTrackingXml(history(prepared, dropped, sorted('SC', '2026-06-27T08:46:52+02:00')), number))
      .toMatchObject({ current_stage: 'in_transit' });
    // So after a drop-off at a Chronopost counter.
    const counter = scan('DV', '2026-06-27T08:00:00+02:00', 'Colis déposé en point de vente Chronopost');
    expect(parseChronopostTrackingXml(history(prepared, counter, sorted('SC', '2026-06-27T08:46:52+02:00')), number).events
      ?.map(event => [event.provider_code, event.stage])).toEqual([['SC', 'in_transit'], ['DV', 'accepted'], ['DC', 'registered']]);
  });

  it("keeps the stage through the sender's announcement dated after the departure sort", () => {
    const sorted = scan('EC', '2026-06-27T16:01:23+02:00', "Tri effectué dans l'agence de départ");
    const onward = scan('TS', '2026-06-27T16:01:24+02:00', "Colis en cours d'acheminement");
    const announced = scan('DC', '2026-06-27T16:38:00+02:00', "Colis en cours de préparation chez l'expéditeur");
    const result = parseChronopostTrackingXml(history(sorted, onward, announced), number);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.events?.[0]).toMatchObject({ provider_code: 'DC', stage: 'in_transit', stage_source: 'none' });
    const held = scan('I', '2026-06-28T11:38:10+02:00', 'Colis en attente');
    expect(parseChronopostTrackingXml(history(sorted, onward, held), number).events?.[0])
      .toMatchObject({ provider_code: 'I', stage: 'in_transit', stage_source: 'none' });
    const accepted = scan('PC', '2026-06-27T15:00:00+02:00', 'Colis pris en charge par le transporteur');
    // A collection that found nothing to take, minutes after the carrier took the parcel, keeps its stage.
    const empty = scan('S', '2026-06-27T15:24:00+02:00', 'Colis non collecté, aucun colis à remettre/colis non prêt');
    expect(parseChronopostTrackingXml(history(accepted, empty), number)).toMatchObject({ current_stage: 'accepted' });
    expect(parseChronopostTrackingXml(history(accepted, empty), number).events?.[0])
      .toMatchObject({ provider_code: 'S', stage: 'accepted', stage_source: 'none' });
    expect(parseChronopostTrackingXml(history(accepted, announced), number)).toMatchObject({ current_stage: 'accepted' });
  });

  it('tells who took a delivered parcel, or that it is in the letterbox', () => {
    const round = scan('TA', '2026-06-27T07:05:43+02:00', 'Colis en cours de livraison par le livreur', { 'Type de livraison': 'Livraison Standard' });
    const taken = (name: string, ...before: string[]) => parseChronopostTrackingXml(history(...before, round,
      scan('D', '2026-06-27T09:01:00+02:00', 'Livraison effectuée', { 'Nom du réceptionnaire': name })), number);
    expect(taken('Ann Example')).toMatchObject({ current_stage: 'delivered', signed_by: 'Ann Example' });
    expect(viewerText(taken('Ann Example'))).not.toContain('Ann Example');
    expect(taken('Ann Example').events?.[1]?.description).toBe('Colis en cours de livraison par le livreur');
    expect(taken('bal')).toMatchObject({ delivery_note: 'Boîte aux lettres' });
    for (const name of ['bal', '-', '1']) expect(taken(name).signed_by).toBeUndefined();
    // After a return, it is the sender who took it.
    expect(taken('Ann Example', scan('R', '2026-06-26T14:49:00+02:00', 'Colis en retour expéditeur')).signed_by).toBeUndefined();
  });

  it("tells what the recipient asked for, a round against a Chrono Pass and a delay's reason", () => {
    const asked = (at: string, choice: string) => scan('CL', at, 'Instruction de livraison reçue', { Origine: 'Destinataire', 'Instruction choisie': choice });
    const note = asked('2026-06-26T10:07:15+02:00', "Lieu sûr ou complément d'adresse");
    const relayed = asked('2026-06-26T11:02:54+02:00', 'Mise à disposition dans un relais Chronopost');
    expect(parseChronopostTrackingXml(history(note, relayed), number).delivery_note).toBe('Mise à disposition dans un relais Chronopost');
    const late = scan('A2', '2026-06-26T18:42:20+02:00', "Colis retardé à l'agence de distribution",
      { Raison: 'Zone de livraison temporairement non livrable', Commentaire: 'Colis prêt pour la livraison' });
    const round = scan('TA', '2026-06-27T07:05:43+02:00', 'Colis en cours de livraison par le livreur', { 'Type de livraison': 'Livraison avec Chrono Pass sécurisé' });
    const result = parseChronopostTrackingXml(history(note, late, round), number);
    expect(result).toMatchObject({ current_stage: 'out_for_delivery', delivery_note: "Lieu sûr ou complément d'adresse" });
    expect(result.events?.map((event) => event.description).slice(0, 2)).toEqual([
      'Colis en cours de livraison par le livreur (Livraison avec Chrono Pass sécurisé)',
      "Colis retardé à l'agence de distribution (Zone de livraison temporairement non livrable, Colis prêt pour la livraison)"]);
    expect(chronopostSentence('TA', result.events![0]!.description!, 'en')).toBe('Shipment in delivery to the consignee (Delivery against a secure Chrono Pass)');
    const delivered = scan('D', '2026-06-27T09:01:00+02:00', 'Livraison effectuée', { Commentaire: 'Colis remis contre Chrono Pass sécurisé', Raison: 'Colis remis contre Chrono Pass sécurisé' });
    const done = parseChronopostTrackingXml(history(note, round, delivered), number);
    expect(done.delivery_note).toBeUndefined();
    expect(done.events?.[0]?.description).toBe('Livraison effectuée (Colis remis contre Chrono Pass sécurisé)');
  });

  it('reads a delivery after the parcel started back to the sender as returned', () => {
    const customs = scan('SJ', '2026-04-22T14:42:00+02:00', "Problème douanier résolu, colis en cours d'acheminement");
    const sentBack = scan('R', '2026-04-22T14:49:00+02:00', 'Colis en retour expéditeur', { Motif: 'Synthetic reason' });
    const sorted = scan('SC', '2026-04-22T15:42:00+02:00', "Tri effectué dans l'agence de départ");
    const depot = scan('SD', '2026-04-23T06:25:00+02:00', "Tri effectué dans l'agence de distribution");
    const round = scan('TA', '2026-04-23T07:02:00+02:00', 'Colis en cours de livraison par le livreur',
      { 'Début créneau RDV': '23/04/2026 10:00', 'Fin créneau RDV': '23/04/2026 12:00' });
    const delivered = scan('D', '2026-04-23T09:01:00+02:00', 'Livraison effectuée');
    expect(parseChronopostTrackingXml(history(customs, sentBack), number)).toMatchObject({
      status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map' });
    const underWay = parseChronopostTrackingXml(history(customs, sentBack, sorted, depot, round), number);
    expect(underWay).toMatchObject({ status: 'exception', current_stage: 'exception', expected_delivery: null });
    const back = parseChronopostTrackingXml(history(customs, sentBack, sorted, depot, round, delivered), number);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'returned', current_stage_source: 'carrier_map',
      expected_delivery: null });
    expect(back.delivered_at).toBeUndefined();
    expect(back.events?.map(event => [event.provider_code, event.stage])).toEqual([
      ['D', 'returned'], ['TA', 'exception'], ['SD', 'exception'], ['SC', 'exception'], ['R', 'exception'], ['SJ', 'in_transit']]);
    expect(back.events?.map(event => event.provider_leg)).toEqual(['return', 'return', 'return', 'return', undefined, undefined]);
    expect(back.events?.find(event => event.provider_code === 'R')?.description).toBe('Colis en retour expéditeur (Synthetic reason)');
    // Without the return, the same delivery is the recipient's.
    expect(parseChronopostTrackingXml(history(customs, sorted, depot, round, delivered), number)).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', delivered_at: '2026-04-23T09:01:00+02:00' });
    // The returns centre's second number for the return keeps its stage, and its exit moves it on.
    const numbered = scan('NN', '2026-04-22T14:50:00+02:00', "Attribution d'un numéro de colis complémentaire");
    const left = scan('FC', '2026-04-22T15:10:00+02:00', 'Colis sorti du CRESA');
    expect(parseChronopostTrackingXml(history(customs, sentBack, numbered), number).events?.[0])
      .toMatchObject({ provider_code: 'NN', stage: 'exception', stage_source: 'none' });
    expect(parseChronopostTrackingXml(history(customs, sentBack, numbered, left, sorted, depot, round, delivered), number))
      .toMatchObject({ current_stage: 'returned' });
    // Only the return's own code and wording start it.
    expect(parseChronopostTrackingXml(history(customs, scan('RX', '2026-04-22T14:49:00+02:00', 'Colis en retour expéditeur'),
      sorted, delivered), number)).toMatchObject({ current_stage: 'delivered' });
  });

  it('names the pickup point and its address while the parcel waits there and once it was collected, and dates the delivery', () => {
    const arrived = scan('AB', '2026-06-27T11:07:04+02:00', 'Colis mis à disposition au point de retrait', relay);
    const dropOff = scan('RB', '2026-06-27T11:08:00+02:00', 'Colis en cours de livraison au point de retrait',
      { 'Point de retrait': relay['Point de livraison'] });
    const waiting = parseChronopostTrackingXml(history(prepared, outForDelivery, arrived, dropOff), number);
    expect(waiting).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup',
      pickup_point: 'EXAMPLE RELAY\n1 EXAMPLE STREET\n00000 EXAMPLE CITY', expected_delivery: null });
    expect(waiting.events?.[0]).toMatchObject({ provider_code: 'RB', stage: 'ready_for_pickup', stage_source: 'none' });
    expect(waiting.events?.map(event => event.location)).not.toContain(expect.stringMatching(/EXAMPLE STREET|00000/));
    const collected = scan('D', '2026-06-27T16:04:28+02:00', 'Livraison effectuée', relay);
    const notified = scan('SM', '2026-06-27T16:05:00+02:00', 'Destinataire informé par SMS ou mail');
    const delivered = parseChronopostTrackingXml(history(prepared, arrived, collected, notified), number);
    expect(delivered).toMatchObject({ current_stage: 'delivered', delivered_at: '2026-06-27T16:04:28+02:00', expected_delivery: null });
    expect(delivered.pickup_point).toBe(waiting.pickup_point);
    // So does the recipient's collection at the pickup point.
    const handedOver = scan('RI', '2026-06-27T16:04:28+02:00', 'Colis remis au destinataire au point de retrait', relay);
    expect(parseChronopostTrackingXml(history(prepared, arrived, notified, handedOver), number)).toMatchObject({
      status: 'delivered', current_stage: 'delivered', delivered_at: '2026-06-27T16:04:28+02:00', expected_delivery: null,
      pickup_point: waiting.pickup_point });
    // Collected at another relay than the one it waited at, or taken from there to an address, a letterbox or by a step unknown.
    const [there, other] = ['OTHER RELAY - 2 EXAMPLE STREET - 00000 - EXAMPLE CITY - FR', 'OTHER RELAY\n2 EXAMPLE STREET\n00000 EXAMPLE CITY'];
    const after = (...scans: ReturnType<typeof scan>[]) => parseChronopostTrackingXml(history(prepared, arrived, ...scans), number).pickup_point;
    expect(after(scan('D', '2026-06-27T16:04:28+02:00', 'Livraison effectuée', { ...relay, 'Point de livraison': there }))).toBe(other);
    expect(after(scan('D', '2026-06-27T16:04:28+02:00', 'Livraison effectuée'))).toBe(waiting.pickup_point);
    for (const last of [scan('D', '2026-06-27T16:04:28+02:00', 'Livraison effectuée', { 'Point de livraison': there }),
      scan('D', '2026-06-27T16:04:28+02:00', 'Livraison effectuée (Colis livré en Boîte à lettres)')]) expect(after(last)).toBeUndefined();
    expect(after(scan('ZZ', '2026-06-27T14:00:00+02:00', 'Example wording'), scan('D', '2026-06-27T16:04:28+02:00', 'Livraison effectuée'))).toBeUndefined();
    // The pickup point can be named as such, without a collection type. An
    // address in another layout leaves the name alone.
    const named = (point: string) => parseChronopostTrackingXml(history(prepared, scan('AB', '2026-06-27T11:07:04+02:00',
      'Colis mis à disposition au point de retrait', { 'Point de retrait': point })), number).pickup_point;
    expect(named('EXAMPLE KIOSK - EXAMPLESTR. 1  - 00000 - EXAMPLE CITY - DE')).toBe('EXAMPLE KIOSK\nEXAMPLESTR. 1\n00000 EXAMPLE CITY');
    expect(named('EXAMPLE RELAY - EXAMPLE STREET - EXAMPLE CITY - FR')).toBe('EXAMPLE RELAY');
    expect(named('EXAMPLE RELAY - 1 EXAMPLE STREET - 00000 - FR')).toBe('EXAMPLE RELAY');
    // The relay's own reference beside the delivery point says it is one.
    const referenced = { 'Point de proximité': 'FR-00000-000', 'Point de livraison': relay['Point de livraison'] };
    expect(parseChronopostTrackingXml(history(prepared, scan('AB', '2026-06-27T11:07:04+02:00',
      'Colis mis à disposition au point de retrait', referenced)), number).pickup_point).toBe('EXAMPLE RELAY\n1 EXAMPLE STREET\n00000 EXAMPLE CITY');
    // A post office comes as its name alone; a point's reference is no name. Of the two scans of
    // one arrival, the one that names no point does not take it away.
    expect(named('EXAMPLE CENTRE BP')).toBe('EXAMPLE CENTRE BP');
    expect(named('99999Y')).toBeUndefined();
    const receipt = scan('AB', '2026-06-27T11:07:04+02:00', 'Colis réceptionné par le point de retrait.',
      { 'Point de proximité': '000000', 'Point de livraison': 'EXAMPLE CENTRE BP' });
    const twin = scan('MD', '2026-06-27T11:07:40+02:00', 'Colis mis à disposition au point de retrait');
    expect(parseChronopostTrackingXml(history(outForDelivery, receipt, twin), number)).toMatchObject({
      current_stage: 'ready_for_pickup', pickup_point: 'EXAMPLE CENTRE BP' });
    // Another point than the one planned that goes unnamed is not the first one.
    expect(parseChronopostTrackingXml(history(outForDelivery, receipt, scan('AB', '2026-06-27T12:07:40+02:00',
      'Colis mis à disposition dans un point de retrait différent de celui prévu')), number).pickup_point).toBeUndefined();
    // A home address or an unexpected layout never becomes a pickup point.
    const unnamed: Record<string, string>[] = [{ 'Point de livraison': relay['Point de livraison'] },
      { ...relay, 'Point de livraison': 'EXAMPLE RELAY - FR' }];
    for (const infos of unnamed) {
      const result = parseChronopostTrackingXml(history(scan('AB', '2026-06-27T11:07:04+02:00',
        'Colis mis à disposition au point de retrait', infos)), number);
      expect(result).toMatchObject({ current_stage: 'ready_for_pickup' });
      expect(result.pickup_point).toBeUndefined();
      // Without a word on how it is collected, the delivery point is the recipient's address.
      expect(result.receiver_address).toBe('Type de retrait' in infos ? undefined : 'EXAMPLE RELAY\n1 EXAMPLE STREET\n00000 EXAMPLE CITY');
    }
  });

  it('names no pickup point on a parcel delivered to the door or on its way back', () => {
    const arrived = scan('AB', '2026-06-27T11:07:04+02:00', 'Colis mis à disposition au point de retrait', relay);
    const takenBack = scan('TT', '2026-06-29T10:50:12+02:00', 'Colis remis par le relais Pickup au chauffeur');
    const round = scan('TA', '2026-06-29T11:30:00+02:00', 'Colis en cours de livraison par le livreur');
    const delivered = scan('D', '2026-06-29T14:04:28+02:00', 'Livraison effectuée');
    const back = scan('R', '2026-06-29T12:00:00+02:00', 'Colis en retour expéditeur');
    // Straight to the door, after a wait at a point the courier took it back from, with a round or without one.
    for (const scans of [[outForDelivery, delivered], [arrived, takenBack, round, delivered], [arrived, round, delivered], [arrived, takenBack, delivered]]) {
      const result = parseChronopostTrackingXml(history(prepared, ...scans), number);
      expect(result).toMatchObject({ current_stage: 'delivered' });
      expect(result.pickup_point).toBeUndefined();
    }
    for (const scans of [[arrived, back], [arrived, back, delivered]]) {
      const result = parseChronopostTrackingXml(history(prepared, ...scans), number);
      expect(result).toMatchObject({ current_stage: scans.length === 2 ? 'exception' : 'returned' });
      expect(result.pickup_point).toBeUndefined();
    }
  });

  it('reads the carrier taking the parcel over again after a round as the parcel going on', () => {
    const sorted = scan('SD', '2026-06-27T06:02:00+02:00', "Tri effectué dans l'agence de distribution");
    const round = scan('TA', '2026-06-27T07:05:43+02:00', 'Colis en cours de livraison');
    const again = scan('PC', '2026-07-02T11:33:00+02:00', 'Colis pris en charge par le transporteur');
    const result = parseChronopostTrackingXml(history(prepared, sorted, round, again), number);
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.events?.slice(0, 2)).toMatchObject([
      { provider_code: 'PC', stage: 'in_transit', stage_source: 'carrier_map' },
      { provider_code: 'TA', stage: 'out_for_delivery', stage_source: 'carrier_map' }]);
    // Before any movement it is the acceptance.
    const first = parseChronopostTrackingXml(history(prepared, scan('PC', '2026-06-26T18:00:00+02:00', 'Colis pris en charge par le transporteur')), number);
    expect(first).toMatchObject({ current_stage: 'accepted', current_stage_source: 'carrier_map' });
  });

  it('stages the round, the courier on the way to a pickup point and its arrival there from the map', () => {
    const round = scan('TA', '2026-06-27T07:05:43+02:00', 'Colis en cours de livraison');
    const onTheWay = scan('RB', '2026-06-27T11:06:45+02:00', 'Colis en cours de livraison au point de retrait');
    const arrived = scan('AB', '2026-06-27T11:07:04+02:00', 'Colis mis à disposition au point de retrait', relay);
    const result = parseChronopostTrackingXml(history(prepared, round, onTheWay, arrived), number);
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map',
      pickup_point: 'EXAMPLE RELAY\n1 EXAMPLE STREET\n00000 EXAMPLE CITY' });
    expect(result.events?.slice(0, 3)).toMatchObject([
      { provider_code: 'AB', stage: 'ready_for_pickup', stage_source: 'carrier_map' },
      { provider_code: 'RB', stage: 'out_for_delivery', stage_source: 'none' },
      { provider_code: 'TA', stage: 'out_for_delivery', stage_source: 'carrier_map' }]);
    // The drop-off can come hours after the round and its notices, before the point's arrival
    // scan: the parcel is still on the round, not back in transit.
    const notice = (at: string) => scan('SM', at, 'Destinataire informé par SMS ou mail');
    const sorted = scan('TP', '2026-06-27T02:44:33+02:00', "Colis en cours d'acheminement");
    const dropped = parseChronopostTrackingXml(history(prepared, sorted, round,
      notice('2026-06-27T07:05:43+02:00'), notice('2026-06-27T11:16:06+02:00'),
      scan('RB', '2026-06-27T13:38:37+02:00', 'Colis en cours de livraison au point de retrait')), number);
    expect(dropped).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map' });
    expect(dropped.events?.[0]).toMatchObject({ provider_code: 'RB', stage: 'out_for_delivery', stage_source: 'none' });
    // Without a round before it, the courier on the way to the point is in transit.
    expect(parseChronopostTrackingXml(history(prepared, sorted, onTheWay), number)).toMatchObject({
      current_stage: 'in_transit', current_stage_source: 'carrier_map' });
  });

  it('stages the round that takes a parcel to a pickup point after a missed delivery, and its receipt there', () => {
    const missed = scan('P', '2026-06-26T11:26:45+02:00', "Echec de livraison suite à l'absence du destinataire.");
    const round = scan('TA', '2026-06-27T08:16:29+02:00', 'Colis en cours de livraison par le livreur');
    const held = scan('IP', '2026-06-27T08:16:29+02:00', 'Colis en instance au point de retrait');
    const received = scan('AB', '2026-06-27T09:05:00+02:00', 'Colis réceptionné par le point de retrait.', relay);
    const available = scan('MD', '2026-06-27T09:05:00+02:00', 'Colis mis à disposition au point de retrait', relay);
    const onTheWay = parseChronopostTrackingXml(history(prepared, missed, round, held), number);
    expect(onTheWay).toMatchObject({ current_stage: 'out_for_delivery', current_stage_source: 'carrier_map' });
    expect(onTheWay.events?.[0]).toMatchObject({ provider_code: 'IP', stage: 'out_for_delivery', stage_source: 'none' });
    const waiting = parseChronopostTrackingXml(history(prepared, missed, round, held, received, available), number);
    expect(waiting).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'EXAMPLE RELAY\n1 EXAMPLE STREET\n00000 EXAMPLE CITY' });
    expect(waiting.events?.slice(0, 2)).toMatchObject([
      { provider_code: 'MD', stage: 'ready_for_pickup', stage_source: 'carrier_map' },
      { provider_code: 'AB', stage: 'ready_for_pickup', stage_source: 'carrier_map' }]);
    // Without a round before it, the parcel on its way to the point is in transit.
    expect(parseChronopostTrackingXml(history(prepared, missed, held), number)).toMatchObject({
      current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    // It can also come alone, hours after the point's arrival scan: the parcel waits there, and the scan keeps that stage
    // without a source of its own, as RB does.
    const heldLater = scan('IP', '2026-06-27T10:30:37+02:00', 'Colis en instance au point de retrait');
    const kept = parseChronopostTrackingXml(history(prepared, round, received, available, heldLater), number);
    expect(kept).toMatchObject({ current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map' });
    expect(kept.events?.[0]).toMatchObject({ provider_code: 'IP', stage: 'ready_for_pickup', stage_source: 'none' });
    // With a comment that a point will get the parcel within 24 hours, the round is over; the point's arrival scan stays.
    const comment = { Commentaire: 'Votre colis sera déposé dans un point de proximité dans un délai de 24h.' };
    const toCome = scan('IP', '2026-06-27T10:30:37+02:00', 'Colis en instance au point de retrait', comment);
    expect(parseChronopostTrackingXml(history(prepared, round, toCome), number)).toMatchObject({
      current_stage: 'in_transit', current_stage_source: 'carrier_map', events: [{ stage: 'in_transit' }, { stage: 'out_for_delivery' }, {}] });
    expect(parseChronopostTrackingXml(history(prepared, round, received, available, toCome), number)).toMatchObject({ current_stage: 'ready_for_pickup' });
  });

  it("reads a pickup point's scan at another point than planned, before the parcel moves, as the sender's drop-off", () => {
    const dropped = scan('DB', '2026-06-26T20:47:47+02:00', "Colis déposé par l'expéditeur");
    const otherPoint = (at: string) => scan('AB', at, 'Colis mis à disposition dans un point de retrait différent de celui prévu', relay);
    const toCourier = scan('TT', '2026-06-27T10:59:06+02:00', 'Colis remis par le relais Pickup au chauffeur');
    const result = parseChronopostTrackingXml(history(prepared, dropped, otherPoint('2026-06-27T10:59:02+02:00'), toCourier), number);
    expect(result).toMatchObject({ current_stage: 'accepted' });
    expect(result.pickup_point).toBeUndefined();
    expect(result.events?.slice(0, 2)).toMatchObject([
      { provider_code: 'TT', stage: 'accepted' }, { provider_code: 'AB', stage: 'accepted', stage_source: 'carrier_map' }]);
    // On its way to the recipient, the parcel waits there.
    const sorted = scan('SD', '2026-06-28T06:25:00+02:00', "Tri effectué dans l'agence de distribution");
    expect(parseChronopostTrackingXml(history(prepared, dropped, toCourier, sorted, otherPoint('2026-06-28T11:07:04+02:00')), number))
      .toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'EXAMPLE RELAY\n1 EXAMPLE STREET\n00000 EXAMPLE CITY' });
    // A point that gives the parcel back to the courier on the round sends it on to another point, where it waits.
    const round = scan('TA', '2026-06-28T08:47:14+02:00', 'Colis en cours de livraison par le livreur');
    const handedBack = scan('TT', '2026-06-28T10:50:12+02:00', 'Colis remis par le relais Pickup au chauffeur');
    const notice = scan('SM', '2026-06-28T12:16:23+02:00', 'Destinataire informé par SMS ou mail');
    const moved = parseChronopostTrackingXml(history(prepared, dropped, toCourier, sorted, round, handedBack,
      otherPoint('2026-06-28T11:14:29+02:00'), notice), number);
    expect(moved).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'EXAMPLE RELAY\n1 EXAMPLE STREET\n00000 EXAMPLE CITY' });
    expect(moved.events?.slice(0, 3)).toMatchObject([
      { provider_code: 'SM', stage: 'ready_for_pickup', stage_source: 'none' },
      { provider_code: 'AB', stage: 'ready_for_pickup', stage_source: 'carrier_map' },
      { provider_code: 'TT', stage: 'in_transit', stage_source: 'carrier_map' }]);
  });

  it("keeps a delivery when the drop-off point records its hand-over to the courier after it", () => {
    const dropped = scan('DB', '2026-06-26T15:25:00+02:00', "Colis déposé par l'expéditeur");
    const sorted = scan('SD', '2026-06-27T04:38:00+02:00', "Tri effectué dans l'agence de distribution");
    const delivered = scan('D', '2026-06-27T10:53:00+02:00', 'Livraison effectuée');
    const toCourier = scan('TT', '2026-06-27T11:38:35+02:00', 'Colis remis par le relais Pickup au chauffeur');
    const result = parseChronopostTrackingXml(history(prepared, dropped, sorted, delivered, toCourier), number);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-06-27T10:53:00+02:00' });
    expect(result.events?.slice(0, 2)).toMatchObject([
      { provider_code: 'TT', stage: 'delivered', stage_source: 'none' }, { provider_code: 'D', stage: 'delivered', stage_source: 'carrier_map' }]);
  });

  it('shows a scan once when Chronopost writes it again, under another code or the same', () => {
    const arrival = (code: string, at: string) => scan(code, at, 'Colis mis à disposition au point de retrait', relay);
    const result = parseChronopostTrackingXml(history(prepared, arrival('SD', '2026-06-27T07:56:46+02:00'),
      arrival('MD', '2026-06-27T07:57:46+02:00')), number);
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map',
      last_update: '2026-06-27T07:56:46+02:00', pickup_point: 'EXAMPLE RELAY\n1 EXAMPLE STREET\n00000 EXAMPLE CITY' });
    expect(result.events?.map(event => event.provider_code)).toEqual(['SD', 'DC']);
    // A later arrival, or one in other words, is another scan.
    const later = parseChronopostTrackingXml(history(prepared, arrival('SD', '2026-06-27T07:56:46+02:00'),
      arrival('AB', '2026-06-27T09:12:00+02:00')), number);
    expect(later.events?.map(event => event.provider_code)).toEqual(['AB', 'SD', 'DC']);
    // So is a depot's sort written twice under one code.
    const sorted = parseChronopostTrackingXml(history(prepared, scan('SD', '2026-06-27T07:56:46+02:00', "Tri effectué dans l'agence de distribution"),
      scan('SD', '2026-06-27T07:57:06+02:00', "Tri effectué dans l'agence de distribution")), number);
    expect(sorted.events).toHaveLength(2);
  });

  it('keeps a failed attempt in the words that give its reason when Chronopost lists it bare too at the same second', () => {
    const attempt = (label: string) => scan('N', '2026-06-27T18:32:35+02:00', label);
    for (const order of [['Colis non livré', 'Colis non livré : client absent'], ['Colis non livré : client absent', 'Colis non livré']]) {
      const result = parseChronopostTrackingXml(history(prepared, ...order.map(attempt)), number);
      expect(result.events?.map(event => event.description)).toEqual(['Colis non livré : client absent', "Colis en cours de préparation chez l'expéditeur"]);
      expect(result).toMatchObject({ current_stage: 'failed_attempt', last_status_text: 'Colis non livré : client absent' });
    }
    // A bare attempt a second later is another scan.
    const later = parseChronopostTrackingXml(history(prepared, attempt('Colis non livré : client absent'),
      scan('N', '2026-06-27T18:32:36+02:00', 'Colis non livré')), number);
    expect(later.events).toHaveLength(3);
  });

  it('reads a failed attempt told again minutes later, after the recipient\'s instruction, as the same attempt', () => {
    const result = parseChronopostTrackingXml(history(prepared,
      scan('TA', '2026-06-27T18:30:33+02:00', 'Colis en cours de livraison'),
      scan('N', '2026-06-27T18:32:35+02:00', 'Colis non livré : client absent'),
      scan('CL', '2026-06-27T18:32:40+02:00', 'Instruction de livraison reçue'),
      scan('N', '2026-06-27T18:34:34+02:00', "Colis non livré : changement d'adresse nécessaire"),
      scan('N', '2026-06-27T19:07:19+02:00', 'Livraison reportée')), number);
    expect(result.events?.map(event => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['N', 'in_transit', 'carrier_map'], ['N', 'failed_attempt', 'none'], ['CL', 'failed_attempt', 'none'],
      ['N', 'failed_attempt', 'carrier_map'], ['TA', 'out_for_delivery', 'carrier_map'], ['DC', expect.any(String), expect.any(String)],
    ]);
    // A failed attempt the next day, even with no round scanned before it, is another.
    const nextDay = parseChronopostTrackingXml(history(prepared,
      scan('N', '2026-06-27T18:32:35+02:00', 'Colis non livré : client absent'),
      scan('N', '2026-06-28T11:02:00+02:00', 'Colis non livré : entreprise fermée')), number);
    expect(nextDay.events?.[0]).toMatchObject({ stage: 'failed_attempt', stage_source: 'carrier_map' });
  });

  it('preserves local and invalid clocks without inventing instants', () => {
    const xml = fixture.replaceAll('+01:00', '').replace('2026-01-04T18:38:28', '2026-02-30T18:38:28+99:00');
    const result = resolveResult(parseChronopostTrackingXml(xml, number));
    expect(result.last_update).toBeNull();
    expect(result.events[0]).toMatchObject({ provider_time_text: '2026-02-30T18:38:28+99:00', instant: null });
    expect(result.events[1]).toMatchObject({ local_time: '2026-01-04T18:09:18', instant: null });
    expect(result.events.every(event => !event.time)).toBe(true);
  });

  it('sorts verified instants, including different offsets, before choosing the status', () => {
    const xml = fixture.replace('2026-01-04T18:09:18+01:00', '2026-01-05T01:09:18+09:00')
      .replace('2026-01-04T18:38:28+01:00', '2026-01-04T16:38:28Z');
    const result = parseChronopostTrackingXml(xml, number);
    expect(result.events?.map(event => event.provider_code).slice(0, 2)).toEqual(['SM', 'TP']);
  });

  it.each([
    ['GEO/12340678901235A', 'DE'], ['12340678901235R', 'DE'], ['GEO/12340678901235R', 'GB'],
  ])('does not assign the German network from %s and %s alone', (reference, country) => {
    const result = parseChronopostTrackingXml(fixture.replace('GEO/12340678901235R', reference)
      .replace('EXAMPLE CITY - DE', `EXAMPLE CITY - ${country}`), number);
    expect(result.delivery_carrier).toBeUndefined();
    expect(result.delivery_tracking_number).toBe(reference.replace('GEO/', ''));
  });

  it('proposes DPD Portugal for a checked Geopost reference to Portugal, with the same reference', () => {
    const german = parseChronopostTrackingXml(fixture, number);
    const result = parseChronopostTrackingXml(fixture.replace('EXAMPLE CITY - DE', 'EXAMPLE CITY - PT'), number);
    expect(result).toMatchObject({ delivery_carrier: 'dpd-pt', delivery_tracking_number: german.delivery_tracking_number, destination_country: 'PT' });
    expect(deliveryHandoff('chronopost', number, result)).toEqual({ carrier: 'dpd-pt', number: german.delivery_tracking_number, basis: 'partner' });
  });

  it('drops the reference that repeats the skybill, and keeps a partner reference beside it', () => {
    const own = '<infoCompList><name>Numéro partenaire</name><value>GEO/XT123456799248R</value></infoCompList>';
    for (const reference of ['GEO/XT123456799248R', `GEO/${number}`]) {
      const result = parseChronopostTrackingXml(fixture.replace('GEO/12340678901235R', reference), number);
      expect(result.delivery_tracking_number).toBeUndefined();
      expect(result.delivery_carrier).toBeUndefined();
    }
    expect(parseChronopostTrackingXml(fixture.replace('<infoCompList><name>Rang</name>', `${own}<infoCompList><name>Rang</name>`), number))
      .toMatchObject({ delivery_carrier: 'dpd-de', delivery_tracking_number: '12340678901235R' });
  });

  it('refuses conflicting partner references and destination countries', () => {
    const xml = fixture.replace('<infoCompList><name>Rang</name>',
      '<infoCompList><name>Numéro partenaire</name><value>GEO/OTHER12345</value></infoCompList>'
      + '<infoCompList><name>Point de livraison</name><value>EXAMPLE CITY - CH</value></infoCompList><infoCompList><name>Rang</name>');
    const result = parseChronopostTrackingXml(xml, number);
    expect(result.delivery_carrier).toBeUndefined();
    expect(result.delivery_tracking_number).toBeUndefined();
    expect(result.destination_country).toBeUndefined();
  });

  it('recognizes only a bound empty history as not-found', () => {
    expect(() => parseChronopostTrackingXml(empty, number)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const xml of [empty.replace(number, 'XY123456785FR'), empty.replace('<errorCode>0', '<errorCode>9'),
      empty.replace(/<listEventInfoComp>.*?<\/listEventInfoComp>/, ''), '']) {
      expect(() => parseChronopostTrackingXml(xml, number)).toThrow(expect.objectContaining({ kind: expect.stringMatching(/schema|indeterminate/) }));
    }
  });

  it.each([
    fixture.replace(number, number + 'ABCD'),
    fixture.replace(`<skybillNumber>${number}</skybillNumber>`, `<skybillNumber>${number}</skybillNumber><skybillNumber>${number}</skybillNumber>`),
    fixture.replace('<errorCode>0</errorCode>', '<errorCode><value>0</value></errorCode>'),
    fixture.replace('<eventLabel>', '<eventLabel><value>').replace('</eventLabel>', '</value></eventLabel>'),
    fixture.replace('http://cxf.tracking.soap.chronopost.fr/', 'https://example.invalid/'),
    fixture.replace('<?xml version="1.0" encoding="UTF-8"?>', '<!DOCTYPE soap:Envelope [<!ENTITY test "invalid">]>'),
    fixture.replace('</soap:Body>', '<return/></soap:Body>'),
    fixture.slice(0, -40),
  ])('rejects malformed, ambiguous or mismatched replies', xml => {
    expect(() => parseChronopostTrackingXml(xml, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('bounds the XML body and event count', () => {
    expect(() => parseChronopostTrackingXml(' '.repeat(2_000_001), number)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const scan = '<events><eventLabel>Colis en cours d\'acheminement</eventLabel></events>';
    expect(() => parseChronopostTrackingXml(empty.replace('<skybillNumber>', scan.repeat(501) + '<skybillNumber>'), number))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('distinguishes SOAP faults and blocked HTML from missing parcels', () => {
    expect(() => parseChronopostTrackingXml(envelope('<s:Fault><faultstring>Unavailable</faultstring></s:Fault>'), number))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseChronopostTrackingXml('<html><title>Just a moment...</title></html>', number))
      .toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('shares the whole-number validation, claims its own prefixes and asks Chronopost for a generic postal number over HTTP', async () => {
    expect(normalizeChronopostNumber('xt 123456799 ts')).toBe(number);
    expect(normalizeChronopostNumber('99999999999984E')).toBe('99999999999984E');
    expect(normalizeChronopostNumber('1234 5678 9012 34')).toBe('12345678901234');
    expect(normalizeChronopostNumber('xn 9999 9999 9980')).toBe('XN999999999980');
    expect(normalizeChronopostNumber('xn 99999 99999 017')).toBe('XN9999999999017');
    expect(normalizeChronopostNumber('xr 99999 99999 980')).toBe('XR9999999999980');
    expect(normalizeChronopostNumber('xr 99999 99999 97a')).toBe('XR999999999997A');
    expect(normalizeChronopostNumber('xw 99999 99999 960')).toBe('XW9999999999960');
    expect(normalizeChronopostNumber('xw 9999 9999 9996')).toBe('XW999999999996');
    expect(normalizeChronopostNumber('xs 9999 9999 9996')).toBe('XS999999999996');
    expect(normalizeChronopostNumber('xs 99999 99999 96b')).toBe('XS999999999996B');
    expect(normalizeChronopostNumber('xu 99999 99999 99p')).toBe('XU999999999999P');
    expect(normalizeChronopostNumber('xm 99999 99999 97b')).toBe('XM999999999997B');
    expect(normalizeChronopostNumber('pc 99999 99999 98w')).toBe('PC999999999998W');
    expect(normalizeChronopostNumber('zm 99999 99999 99h')).toBe('ZM999999999999H');
    expect(normalizeChronopostNumber('fz 99999 99999 99e')).toBe('FZ999999999999E');
    // Its tracker answers other letters too, with the check character or without it.
    expect(normalizeChronopostNumber('dm 99999 99999 99t')).toBe('DM999999999999T');
    expect(normalizeChronopostNumber('zm 9999 9999 9999')).toBe('ZM999999999999');
    for (const invalid of ['12345678901234A', '6A00000000000', '1234567890123', 'XN24681357902', 'XN99999999999999',
      'XR99999999999980', 'XR99999999999A', 'XR99999999999AB', 'XR9999999999A7A', 'XN99999999999A', 'XS99999999999', 'XS99999999999960',
      'XW99999999999960', 'XU99999999999P', 'XU999999999999PP', 'PC99999999999W', 'PC999999999998WW', 'ZM99999999999H',
      'FZ9999999999999E', 'D9999999999999T', 'DMX999999999999T', number + '<tag>']) {
      expect(() => normalizeChronopostNumber(invalid)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'chronopost', confidence: 'high' });
    expect(detectCarrierMatch('XN999999999980')).toEqual({ carrier: 'unknown', confidence: 'low', candidates: ['chronopost'], preferred: [] });
    expect(recognitionAskedCarriers('XN999999999980')[0]).toBe('chronopost');
    // Twelve digits and their check character, a digit or a letter, name Chronopost: its tracker answered such parcels with its own scans.
    for (const checked of ['XN9999999999017', 'XR9999999999988', 'XR999999999997A', 'XW9999999999960', 'XS999999999996Q', 'XU999999999999P', 'XM999999999997B',
      'PC999999999998W', 'ZM999999999999H', 'FZ999999999999E']) {
      expect(detectCarrierMatch(checked), checked).toMatchObject({ carrier: 'chronopost', confidence: 'high', candidates: ['chronopost'] });
    }
    // One character off only suggests it, except behind FZ and ZM.
    for (const mistyped of ['XN9999999999018', 'XR9999999999980', 'XS999999999996B', 'PC999999999998X']) {
      expect(detectCarrierMatch(mistyped), mistyped).toEqual({ carrier: 'unknown', confidence: 'low', candidates: ['chronopost'], preferred: [] });
      expect(recognitionAskedCarriers(mistyped)[0], mistyped).toBe('chronopost');
    }
    for (const mistyped of ['FZ999999999999A', 'ZM999999999999A']) {
      expect(detectCarrierMatch(mistyped).candidates ?? [], mistyped).not.toContain('chronopost');
    }
    // Behind any other letters the check character suggests it, asked after the other carriers for a reader outside France.
    for (const lettered of ['DM999999999999T', 'AH999999999999Q']) {
      expect(detectCarrierMatch(lettered), lettered).toEqual({ carrier: 'unknown', confidence: 'low', candidates: ['chronopost'], preferred: [] });
      expect(recognitionAskedCarriers(lettered, { countryHint: 'FR' })[0], lettered).toBe('chronopost');
    }
    expect(detectCarrierMatch('SG9999999999991').candidates).toEqual(['chronopost', 'spx-sg']);
    for (const other of ['DM999999999999U', 'DM999999999999', 'SG9999999999992', 'DMX999999999999']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('chronopost');
    }
    // XS and XW with twelve digits and no check character too: Chronopost's tracker answered such parcels with its own scans.
    for (const shopNumber of ['XW999999999996', 'XS999999999996']) {
      expect(detectCarrierMatch(shopNumber), shopNumber).toEqual({ carrier: 'unknown', confidence: 'low', candidates: ['chronopost'], preferred: [] });
      expect(recognitionAskedCarriers(shopNumber)[0], shopNumber).toBe('chronopost');
    }
    for (const other of ['XW99999999999960', 'XW99999999999', 'XS99999999999960', 'XV9999999999960']) expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('chronopost');
    for (const other of ['XU99999999999P', 'XU999999999999PP']) expect(detectCarrierMatch(other).candidates ?? []).not.toContain('chronopost');
    for (const other of ['PC99999999999W', 'PC999999999998WW', 'PD999999999998W']) expect(detectCarrierMatch(other).candidates ?? []).not.toContain('chronopost');
    for (const other of ['XN24681357902', 'XN99999999999999', 'XM246813579024', 'XR99999999999A', 'XR99999999999AB', 'XR9999999999A7A', 'XN99999999999A']) {
      expect(detectCarrierMatch(other).candidates ?? []).not.toContain('chronopost');
    }
    // GC and FR without an S10 check digit: Chronopost's own scans answered such a parcel.
    expect(detectCarrierMatch('GC999999998FR')).toEqual({ carrier: 'unknown', confidence: 'low', candidates: ['chronopost'], preferred: [] });
    expect(recognitionAskedCarriers('GC999999998FR')[0]).toBe('chronopost');
    expect(normalizeChronopostNumber('gc 999 999 998 fr')).toBe('GC999999998FR');
    for (const other of ['GC99999998FR', 'GC9999999998FR', 'GD999999998FR', 'GC999999998FX']) expect(detectCarrierMatch(other).candidates ?? []).not.toContain('chronopost');
    // EL keeps its check digit and is Chronopost's alone: La Poste's feed does not know these parcels.
    expect(detectCarrierMatch('EL999999987FR')).toMatchObject({ carrier: 'chronopost', confidence: 'high', candidates: ['chronopost'] });
    expect(detectCarrierMatch('EL999999988FR').candidates ?? []).not.toContain('la-poste');
    // So are the other letters its own scans answer, which La Poste's feed relays.
    for (const prefix of ['AH', 'DM', 'EE', 'FL', 'GC', 'GL', 'KU', 'MK', 'NT', 'NX', 'PC', 'XN', 'XS']) {
      expect(detectCarrierMatch(`${prefix}999999987FR`), prefix).toMatchObject({ carrier: 'chronopost', confidence: 'high', candidates: ['chronopost'] });
      expect(detectCarrierMatch(`${prefix}999999988FR`).candidates ?? [], prefix).not.toContain('la-poste');
    }
    for (const prefix of ['CB', 'EW', 'GA', 'KA', 'LD', 'NA', 'RK', 'ZA']) {
      expect(detectCarrierMatch(`${prefix}999999987FR`), prefix).toMatchObject({ carrier: 'la-poste', confidence: 'high' });
    }
    // GL too: Chronopost's own scans answered such a parcel.
    expect(detectCarrierMatch('GL999999998FR')).toEqual({ carrier: 'unknown', confidence: 'low', candidates: ['chronopost'], preferred: [] });
    expect(recognitionAskedCarriers('GL999999998FR')[0]).toBe('chronopost');
    for (const other of ['GL99999998FR', 'GL9999999998FR', 'GL999999998FX']) expect(detectCarrierMatch(other).candidates ?? []).not.toContain('chronopost');
    // MK too: Chronopost's tracker answered such a parcel with its shipper's pre-advice.
    expect(detectCarrierMatch('MK999999998FR')).toEqual({ carrier: 'unknown', confidence: 'low', candidates: ['chronopost'], preferred: [] });
    expect(recognitionAskedCarriers('MK999999998FR')[0]).toBe('chronopost');
    for (const other of ['MK99999998FR', 'MK9999999998FR', 'ML999999998FR', 'MK999999998FX']) expect(detectCarrierMatch(other).candidates ?? []).not.toContain('chronopost');
    // FL, HY, MC, MP, NX and SA too: Chronopost's own tracker answered one of each.
    for (const prefix of ['FL', 'HY', 'MC', 'MP', 'NX', 'SA']) {
      expect(detectCarrierMatch(`${prefix}999999998FR`)).toEqual({ carrier: 'unknown', confidence: 'low', candidates: ['chronopost'], preferred: [] });
      expect(recognitionAskedCarriers(`${prefix}999999998FR`)[0]).toBe('chronopost');
    }
    expect(recognitionCandidates('RA123456785IR').map(candidate => candidate.carrier)).toContain('chronopost');
    // From abroad, another post's item and DPD's fourteen digits are asked of Chronopost once the others miss them.
    const chronopost = (number: string, countryHint: string) =>
      recognitionCandidates(number, { countryHint }).find(candidate => candidate.carrier === 'chronopost');
    for (const other of ['RA123456785IR', '13999999999999']) {
      expect(chronopost(other, 'FR'), other).not.toHaveProperty('lastResort');
      expect(chronopost(other, 'DE'), other).toMatchObject({ outsideCountry: true, lastResort: true });
    }
    expect(chronopost('RR123456785RV', 'DE')).not.toHaveProperty('lastResort');
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(fixture));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(instance.recognize!(number)).resolves.toMatchObject({ known: true, lastActivityAt: '2026-01-04T17:38:28.000Z' });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('uses the supplied transport, user agent, signal and remaining budget and records one lookup', async () => {
    const steps: unknown[] = [];
    const lookups: unknown[] = [];
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(fixture));
    const tracker = new ChronopostTracker({ fetcher, userAgent: 'Synthetic host/1.0',
      recorder: { step: step => steps.push(step), lookup: lookup => lookups.push(lookup) } });
    await tracker.fetch(number, { signal: new AbortController().signal, budgetMs: 900 });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://ws.chronopost.fr/tracking-cxf/TrackingServiceWS');
    expect(init).toMatchObject({ method: 'POST', headers: { 'User-Agent': 'Synthetic host/1.0' }, cache: 'no-store', signal: expect.any(AbortSignal) });
    expect(init!.body).toContain(`<skybillNumber>${number}</skybillNumber>`);
    // The 400 ms the history leaves are too few to ask for an estimate, which the estimate step says.
    expect(steps).toMatchObject([{ step: 'direct', outcome: 'ok' }, { step: 'estimate', attempt: 2, outcome: 'budget' }]);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(lookups).toHaveLength(1);
  });

  describe("the public page's delivery estimate", () => {
    const page = (path: string, skybill = number) => `https://www.chronopost.fr/tracking-no-cms/${path}?listeNumerosLT=${skybill}&langue=fr`;
    // The public page's fragment: its banner states the estimate once for large screens and once for small ones.
    const fragment = (banner: string, small = banner, skybill = number, shown = true) => JSON.stringify({ top: '<div class="suivi-de-colis clearfix">'
      + `<script>console.log("LT : ${skybill}, EstimationDateShowValue: ${shown}");</script>`
      + `<div class="ch-block-content-title">Informations concernant votre envoi ${skybill}</div>`
      + `<div class="ch-colis-information"><img src="resources/images/icons/information_bleu.png" alt='Information'/>\t${banner}\t</div>`
      + `<div class="ch-colis-information no-desktop">${small}</div></div>`, boutons: null, error: null });
    const estimated = 'Date de livraison estimée<br/>\t\t\t06/01/2026 de 08:00 à 13:00';
    const lookup = (reply: () => Response, history = fixture) => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(history)).mockImplementationOnce(async () => reply());
      return { fetcher, result: new ChronopostTracker({ fetcher, userAgent: 'Synthetic host/1.0' }).fetch(number) };
    };

    it('reads the day and slot it gives a parcel on its way, asked as its page asks', async () => {
      const { fetcher, result } = lookup(() => new Response(fragment(estimated)));
      await expect(result).resolves.toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-01-06 08:00–13:00' });
      const [url, init] = fetcher.mock.calls[1]!;
      expect(url).toBe(page('suivi-colis'));
      expect(init).toMatchObject({ headers: { Referer: page('suivi-page'),
        'X-Requested-With': 'XMLHttpRequest', 'User-Agent': 'Synthetic host/1.0' } });
      await expect(lookup(() => new Response(fragment('Date de livraison estimée<br/>07/01/2026'))).result)
        .resolves.toMatchObject({ expected_delivery: '2026-01-07' });
    });

    it.each<[string, () => Response, string, string?]>([
      ['a day', () => new Response(fragment(estimated)), 'ok'],
      ['no day', () => new Response(fragment('', '', number, false)), 'not_found', 'no_estimate'],
      ['an empty day', () => new Response(fragment('Date de livraison estimée<br/>\t de \t à ')), 'not_found', 'no_estimate'],
      ['a day before the newest scan', () => new Response(fragment('Date de livraison estimée<br/>03/01/2026 de 08:00 à 18:00')),
        'not_found', 'estimate_passed'],
      ['a day in other words', () => new Response(fragment('Date de livraison estimée<br/>mardi 6 janvier')), 'schema', 'estimate_unread'],
      ['no banner on a page that shows one', () => new Response(fragment("Colis en cours d'acheminement")), 'schema', 'estimate_unread'],
      ['another parcel', () => new Response(fragment(estimated, estimated, 'XT123456802TS')), 'schema', 'estimate_unread'],
      ['a page', () => new Response('<html><body>Suivi</body></html>'), 'schema', 'estimate_unread'],
      ['a refusal without a browser service', () => new Response('<html><title>Just a moment...</title></html>', { status: 403 }),
        'challenge', 'estimate_refused'],
      ['a failed request', () => new Response('Unavailable', { status: 503 }), 'maintenance'],
    ])('records the read for %s as the estimate step, with why it gave no day', async (_, reply, outcome, reason) => {
      const steps: Array<[string, number, string, string?]> = [];
      const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(fixture)).mockImplementationOnce(async () => reply());
      const recorder = { step: ({ step, attempt, outcome: kind, error }: StepRecord) => {
        steps.push(error instanceof CarrierError && error.reason ? [step, attempt, kind, error.reason] : [step, attempt, kind]);
      }, lookup() {} };
      await new ChronopostTracker({ fetcher, recorder }).fetch(number);
      expect(steps).toEqual([['direct', 1, 'ok'], reason ? ['estimate', 2, outcome, reason] : ['estimate', 2, outcome]]);
    });

    it.each<[string, () => Response]>([
      ['a refusal', () => new Response('<html><title>Just a moment...</title></html>', { status: 403 })],
      ['another parcel', () => new Response(fragment(estimated, estimated, 'XT123456802TS'))],
      ['no estimate', () => new Response(fragment("Colis en cours d'acheminement<br/>lundi 05/01/2026 à 05:21"))],
      ['two estimates', () => new Response(fragment(estimated, 'Date de livraison estimée<br/>07/01/2026 de 08:00 à 18:00'))],
      ['a day before the newest scan', () => new Response(fragment('Date de livraison estimée<br/>03/01/2026 de 08:00 à 18:00'))],
      ['an invalid day', () => new Response(fragment('Date de livraison estimée<br/>31/02/2026'))],
      ['a page', () => new Response('<html><body>Suivi</body></html>')],
    ])('keeps the history without an estimate for %s', async (_, reply) => {
      const { fetcher, result } = lookup(reply);
      const found = await result;
      expect(found).toMatchObject({ current_stage: 'in_transit', expected_delivery: null });
      expect(found.events).toHaveLength(7);
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

    describe('when Cloudflare challenges the fragment', () => {
      const challenge = () => new Response('<!DOCTYPE html><html lang="en-US"><head><title>Just a moment...</title></head></html>',
        { status: 403, headers: { 'cf-mitigated': 'challenge' } });
      // The page as the browser renders it: the page's own fields name the parcel, and its script inserts the fragment.
      const rendered = (banner: string, url = page('suivi-page')) => new Response(JSON.stringify({ url, tier: 2, statusCode: 200,
        html: `<html><body><input type="hidden" id="numeroLT" value="${number}"/>${(JSON.parse(fragment(banner)) as { top: string }).top}</body></html>` }));
      const challenged = (reply: () => Response, first = challenge) => {
        const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(fixture)).mockImplementationOnce(async () => first())
          .mockImplementationOnce(async () => reply());
        const trawl = new TrawlClient('http://trawl.internal:8191', fetcher);
        return { fetcher, result: new ChronopostTracker({ fetcher, trawl, userAgent: 'Synthetic host/1.0' }).fetch(number) };
      };

      it('reads the estimate from the page the browser service renders', async () => {
        const { fetcher, result } = challenged(() => rendered(estimated.replace('<br/>', '<br>')));
        await expect(result).resolves.toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-01-06 08:00–13:00' });
        const [url, init] = fetcher.mock.calls[2]!;
        expect(String(url)).toBe('http://trawl.internal:8191/scrape');
        expect(JSON.parse(String(init!.body))).toMatchObject({ url: page('suivi-page'), skipHttp: true, maxTier: 3 });
      });

      it.each<[string, () => Response]>([
        ['another page', () => rendered(estimated, 'https://www.chronopost.fr/fr')],
        ['a page without an estimate', () => rendered("Colis en cours d'acheminement")],
        ['an unsolved page', () => new Response(JSON.stringify({ url: page('suivi-page'), tier: 1, statusCode: 200, html: '<html></html>' }))],
        ['a failed browser', () => new Response('{"error":"Max tier reached without success"}', { status: 500 })],
      ])('keeps the history without an estimate for %s', async (_, reply) => {
        const { fetcher, result } = challenged(reply);
        await expect(result).resolves.toMatchObject({ current_stage: 'in_transit', expected_delivery: null, events: expect.any(Array) });
        expect(fetcher).toHaveBeenCalledTimes(3);
      });

      it("records the browser's read as the lookup's trawl step, without it for recognition", async () => {
        const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(fixture)).mockResolvedValueOnce(challenge())
          .mockResolvedValueOnce(new Response('{"error":"Max tier reached without success"}', { status: 500 }));
        const steps: Array<[string, number, string]> = [];
        const recorder = { step: ({ step, attempt, outcome }: { step: string; attempt: number; outcome: string }) => {
          steps.push([step, attempt, outcome]);
        }, lookup() {} };
        const made = adapter({ fetcher, trawl: new TrawlClient('http://trawl.internal:8191'), browserExecutablePath: null, env: {}, recorder });
        await expect(made.track({ number })).resolves.toMatchObject({ expected_delivery: null });
        expect(steps).toEqual([['direct', 1, 'ok'], ['trawl', 2, 'indeterminate'], ['estimate', 3, 'indeterminate']]);
        fetcher.mockResolvedValueOnce(new Response(fixture));
        await made.recognize!(number);
        expect(fetcher).toHaveBeenCalledTimes(4);
      });

      it.each<[string, () => Response, string]>([
        ['an estimate', () => rendered(estimated), 'ok'],
        ['another page', () => rendered(estimated, 'https://www.chronopost.fr/fr'), 'schema'],
        ['a page without its banner', () => rendered("Colis en cours d'acheminement"), 'schema'],
      ])("counts the browser's read of %s apart from the estimate it gives", async (_, reply, outcome) => {
        const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(fixture)).mockResolvedValueOnce(challenge())
          .mockImplementationOnce(async () => reply());
        const steps: Array<[string, number, string]> = [];
        const recorder = { step: ({ step, attempt, outcome: kind }: StepRecord) => { steps.push([step, attempt, kind]); }, lookup() {} };
        await new ChronopostTracker({ fetcher, trawl: new TrawlClient('http://trawl.internal:8191', fetcher), recorder }).fetch(number);
        expect(steps).toEqual([['direct', 1, 'ok'], ['trawl', 2, 'ok'], ['estimate', 3, outcome]]);
      });

      it('asks the browser service only after a refusal', async () => {
        const { fetcher, result } = challenged(() => rendered(estimated), () => new Response('Unavailable', { status: 503 }));
        await expect(result).resolves.toMatchObject({ expected_delivery: null });
        expect(fetcher.mock.calls.map(([url]) => String(url))).not.toContain('http://trawl.internal:8191/scrape');
      });
    });

    it('is not asked once the parcel is delivered, beside a chosen day or window, nor to recognize a parcel', async () => {
      const delivered = history(scan('D  ', '2026-01-07T10:55:00+01:00', 'Livraison effectuée'));
      for (const reply of [delivered, history(prepared)]) {
        const { fetcher, result } = lookup(() => new Response(fragment(estimated)), reply);
        await result;
        expect(fetcher).toHaveBeenCalledOnce();
      }
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(fixture));
      const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
      await instance.recognize!(number);
      expect(fetcher).toHaveBeenCalledOnce();
    });
  });

  describe('the hours of the relay the parcel waits at', () => {
    const arrived = history(scan('D  ', '2026-01-07T10:55:00+01:00', 'Colis disponible en relais Pickup', relay));
    const point = 'EXAMPLE RELAY\n1 EXAMPLE STREET\n00000 EXAMPLE CITY';
    const located = { response: { entities: [{ profile: { name: 'Relais Pickup', geomodifier: 'EXAMPLE RELAY', timezone: 'Europe/Paris', closed: false,
      address: { line1: '1 EXAMPLE STREET', line2: null, postalCode: '00000', countryCode: 'FR' },
      hours: { normalHours: [{ day: 'MONDAY', isClosed: false, intervals: [{ start: 930, end: 1900 }] }, { day: 'SUNDAY', isClosed: true, intervals: [] }], holidayHours: [] } } }] } };
    const waiting = (locator: () => Response) => vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url).startsWith(LOCATOR_SEARCH) ? locator() : new Response(arrived)));

    it("come from La Poste's locator, which lists the Pickup network", async () => {
      const fetcher = waiting(() => Response.json(located));
      await expect(new ChronopostTracker({ fetcher }).fetch(number)).resolves.toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: point,
        pickup_hours: { time_zone: 'Europe/Paris', week: [[['09:30', '19:00']], null, null, null, null, null, []] } });
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it('are not asked for to recognize a parcel, and their failure leaves the history', async () => {
      const failing = waiting(() => new Response('', { status: 503 }));
      const result = await new ChronopostTracker({ fetcher: failing }).fetch(number);
      expect(result).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: point });
      expect(result).not.toHaveProperty('pickup_hours');
      const fetcher = waiting(() => Response.json(located));
      await adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER }).recognize!(number);
      expect(fetcher).toHaveBeenCalledOnce();
    });
  });

  it.each([404, 410, 429, 500])('preserves a rejected HTTP %i as an upstream failure', async status => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(status === 500
      ? envelope('<s:Fault/>') : '<html>Unavailable</html>', { status, headers: { 'Retry-After': '30' } }));
    await expect(new ChronopostTracker({ fetcher }).fetch(number)).rejects.toMatchObject({ kind: status === 429 ? 'rate_limited' : 'indeterminate' });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('retries a request that hangs once, inside the budget, but not a not-found', async () => {
    fakeBudgetClock();
    // The public page, asked for an estimate after the history, does not answer either.
    const { fetcher, ended } = delayedFetcher([{ afterMs: Infinity }, { afterMs: 300, reply: () => new Response(fixture) },
      { afterMs: Infinity }]);
    const steps: Array<[string, string]> = [];
    const lookup = new ChronopostTracker({ fetcher, recorder: { step: step => { steps.push([step.step, step.outcome]); }, lookup() {} } })
      .fetch(number);
    await vi.advanceTimersByTimeAsync(11_800);
    await expect(lookup).resolves.toMatchObject({ status: expect.any(String), expected_delivery: null });
    expect(ended).toEqual([7_500, 7_800, 11_800]);
    expect(steps).toEqual([['direct', 'transport'], ['retry', 'ok'], ['estimate', 'transport']]);
    const missing = delayedFetcher([{ afterMs: 10, reply: () => new Response(empty) }]);
    const unknown = expect(new ChronopostTracker({ fetcher: missing.fetcher }).fetch(number)).rejects.toMatchObject({ kind: 'not_found' });
    await vi.advanceTimersByTimeAsync(10);
    await unknown;
    expect(missing.fetcher).toHaveBeenCalledOnce();
  });

  it('does not accept an empty success-shaped body on HTTP 500 as not-found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(empty, { status: 500 }));
    await expect(new ChronopostTracker({ fetcher }).fetch(number)).rejects.toMatchObject({ kind: 'indeterminate', status: 500 });
  });

  it('returns negative recognition only for invalid inputs or the bound unknown reply', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(empty));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(instance.recognize!('123')).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
    await expect(instance.recognize!(number)).resolves.toEqual({ known: false });
    fetcher.mockImplementation(async () => new Response(empty.replace(number, 'XY123456785FR')));
    await expect(instance.recognize!(number)).rejects.toMatchObject({ kind: 'schema' });
  });

  it('does not make a request after caller cancellation', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const reason = new Error('cancelled');
    await expect(new ChronopostTracker({ fetcher }).fetch(number, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([true, false])('routes the checked foreign reference to its own adapter, confirmed=%s', async known => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(fixture));
    const partner = vi.fn().mockImplementation(async () => {
      if (!known) throw new NotFoundError('DPD Germany');
      return { status: 'in_transit', events: [{ time: '2026-01-04T18:09:18+01:00',
        description: 'Your parcel is on its way', stage: 'in_transit' }] };
    });
    const registry = new AdapterRegistry({ factories: { chronopost: adapter,
      'dpd-de': () => ({ id: 'dpd-de', steps: ['direct'], track: partner }) },
    carriers: { chronopost: 'chronopost', 'dpd-de': 'dpd-de' } },
    { fetcher, recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null, env: {} });
    const response = await createTracker({ registry, providers: [] }).track({ number, carrier: 'chronopost' });
    expect(response).toMatchObject({ carrier: 'chronopost', source: 'chronopost', handoff: {
      carrier: 'dpd-de', number: '12340678901235R', confirmed: known }, attempts: [
      { source: 'chronopost', kind: 'ok' }, { source: 'dpd-de', kind: known ? 'ok' : 'not_found' },
    ] });
    // The hub's second forwarding scan, five minutes after the first, says more in its comment and stays.
    expect(response.result.events).toHaveLength(7);
    expect(Boolean(response.handoff?.result)).toBe(known);
    expect(partner).toHaveBeenCalledWith({ number: '12340678901235R' },
      expect.objectContaining({ signal: expect.any(AbortSignal), budgetMs: expect.any(Number) }));
    // The tracking service once, and the public page for an estimate.
    expect(fetcher.mock.calls.map(([url]) => String(url).split('?')[0])).toEqual(['https://ws.chronopost.fr/tracking-cxf/TrackingServiceWS',
      'https://www.chronopost.fr/tracking-no-cms/suivi-colis']);
  });
});
