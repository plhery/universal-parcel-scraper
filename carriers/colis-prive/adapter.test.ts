import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { InputRequiredError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { scanTemplate } from '../../core/status/templates.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import {
  adapter,
  ColisPriveTracker,
  ColisPriveTrackingError,
  colisPriveTrackingUrl,
  normalizeColisPriveCredential,
  parseColisPriveTrackingHtml,
} from './adapter.js';
import { classifyStatus } from './status.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_SYNTHETIC_CREDENTIAL = '99112233445575012';
const CAPABILITIES: readonly string[] = JSON.parse(
  readFileSync(path.join(here, 'carrier.json'), 'utf8'),
).capabilities;

interface PageFixture {
  shipment: string;
  status: string;
  rows: Array<[string, string]>;
  recipientBlock: string[];
  recipientContact: string;
}

const FIXTURE: PageFixture = JSON.parse(
  readFileSync(path.join(here, 'fixtures', 'failed-attempt.json'), 'utf8'),
);

// The relay's block, as the page prints it: its name and number, its address and its opening hours.
const RELAY = `<div class="infosRelais">
  <div class="relaisName"><span>
RELAIS EXEMPLE</span><br />
N° de Relais :
HS00000</div>
  <div class="address">
1 RUE DU MODELE
<br />
75012
VILLE EXEMPLE
</div>
  <div class="locationhint"></div>
  <div class="openinghours"><table><tr><td>Lundi</td><td>09:00-19:00</td></tr></table></div>
</div>`;

function trackingPage(options: {
  shipment?: string;
  status?: string;
  rows?: Array<[string, string]>;
  sender?: string;
  relay?: boolean;
  appointment?: string;
  note?: string;
} = {}): string {
  const shipment = options.shipment ?? FIXTURE.shipment;
  const status = options.status ?? FIXTURE.status;
  const rows = options.rows ?? FIXTURE.rows;
  return `<!doctype html>
    <html><body>
      <div class="BandeauInfoColis">
        ${options.sender === undefined ? '' : `<h1 class="box-title">
Suivi de votre colis
expédié par
<span>
${options.sender}</span>
</h1>`}
        <div class="divColis"><div class="tdText">${shipment}</div></div>
        <div class="divStatut"><div class="tdText">${status}</div></div>
        ${options.appointment === undefined ? '' : `<div class="divRDV"><div class="tdTitre">
Date RDV
</div><div class="tdText">
${options.appointment}
</div></div>`}
        <div class="divDesti"><div class="tdText">
          ${FIXTURE.recipientBlock.join('<br>')}
        </div></div>
      </div>
      <table class="tableHistoriqueColis">
        ${rows.map(([date, description]) => `
          <tr class="bandeauText">
            <td class="tdText" headers="th-date">${date}</td>
            <td class="tdText" headers="th-statut">${description}</td>
          </tr>`).join('')}
      </table>
      ${options.relay ? RELAY : ''}
      ${options.note === undefined ? '' : `<div class="NoInstNoRecla" style="text-align: left">
<b>Définir une date de livraison :</b><br />
${options.note}
</div>`}
      <div class="recipient-contact">${FIXTURE.recipientContact}</div>
    </body></html>`;
}

afterEach(() => vi.restoreAllMocks());

describe('Colis Privé combined tracking credential', () => {
  it('accepts only 12 alphanumeric shipment characters followed by a French, Belgian or Luxembourg postcode', () => {
    expect(normalizeColisPriveCredential(`  ${PUBLIC_SYNTHETIC_CREDENTIAL}  `))
      .toBe(PUBLIC_SYNTHETIC_CREDENTIAL);
    expect(normalizeColisPriveCredential('ab123456789075001')).toBe('AB123456789075001');
    expect(normalizeColisPriveCredential('ab1234567890b1000')).toBe('AB1234567890B1000');
    expect(normalizeColisPriveCredential('AB1234567890L9999')).toBe('AB1234567890L9999');
    // Colis Privé's own links also write a Belgian postcode without its letter.
    expect(normalizeColisPriveCredential('9911223344557501')).toBe('9911223344557501');

    for (const value of [
      '99112233445575',
      '991122334455750123',
      '991122334455ABCDE',
      '9911223344557501É',
      '99112233445575012&admin=true',
      '991 122 334 455 75012',
      '99112233445500000',
      '99112233445596000',
      '99112233445599000',
      '991122334455B0999',
      '991122334455B100',
      '991122334455BE1000',
      '991122334455D1000',
    ]) {
      expect(() => normalizeColisPriveCredential(value)).toThrow(InvalidInputError);
      expect(() => normalizeColisPriveCredential(value)).toThrow('12-character shipment number');
    }
  });

  it('takes the postcode apart from a bare shipment number', () => {
    for (const [postcode, credential] of [
      ['75012', '99112233445575012'],
      [' 75 012 ', '99112233445575012'],
      ['1000', '9911223344551000'],
      ['b1000', '991122334455B1000'],
      ['B-1000', '991122334455B1000'],
      ['BE 1000', '991122334455B1000'],
      ['L-1234', '991122334455L1234'],
      ['LU1234', '991122334455L1234'],
    ] as const) {
      expect(normalizeColisPriveCredential(' 991122334455 ', postcode)).toBe(credential);
    }
    for (const postcode of ['96000', '0999', '123', '750012', 'D1000', 'BL1000', 'SW1A 1AA', '75012&admin=true']) {
      expect(() => normalizeColisPriveCredential('991122334455', postcode)).toThrow(InvalidInputError);
    }
    // A number that already ends in its postcode takes no second one.
    expect(() => normalizeColisPriveCredential(PUBLIC_SYNTHETIC_CREDENTIAL, '75012')).toThrow(InvalidInputError);
  });

  it('asks for the postcode when a bare shipment number has none', () => {
    for (const postcode of ['', '  ']) {
      expect(() => normalizeColisPriveCredential('991122334455', postcode)).toThrow(InputRequiredError);
    }
    expect(() => normalizeColisPriveCredential('991122334455')).toThrow('12-character shipment number');
  });

  it('builds the official detail URL without allowing parameter injection', () => {
    const url = new URL(colisPriveTrackingUrl(PUBLIC_SYNTHETIC_CREDENTIAL));
    expect(url.origin).toBe('https://www.colisprive.com');
    expect(url.pathname).toBe('/moncolis/pages/DetailColis.aspx');
    expect(url.searchParams.get('numColis')).toBe(PUBLIC_SYNTHETIC_CREDENTIAL);
    expect(url.searchParams.get('lang')).toBe('fr');
    expect([...url.searchParams]).toHaveLength(2);
  });
});

describe('Colis Privé wording classifier', () => {
  it('checks the exception wording before the delivery wording', () => {
    expect(classifyStatus('Nous avons tenté de livrer votre colis.'))
      .toEqual({ status: 'exception', stage: 'failed_attempt' });
    expect(classifyStatus('Votre colis a été livré en boîte aux lettres'))
      .toEqual({ status: 'delivered', stage: 'delivered' });
    // The way back, announced then begun: the sender does not have the parcel yet.
    for (const description of ["Le délai d'instance de 10 jours est échu. Nous allons renvoyer le colis à l'expéditeur.",
      "Votre colis a été renvoyé à l'expéditeur suite à l expiration de la période d'instance."]) {
      expect(classifyStatus(description), description).toEqual({ status: 'exception', stage: 'exception' });
    }
    expect(classifyStatus("Votre colis est retourné à l'expéditeur"))
      .toEqual({ status: 'exception', stage: 'returned' });
  });

  it("reads a shipping partner's rows before Colis Privé has the parcel as transit", () => {
    for (const description of ["votre colis est arrivé chez le partenaire d'expédition.", 'votre colis est en transit vers colis privé']) {
      expect(classifyStatus(description), description).toEqual({ status: 'in_transit', stage: 'in_transit' });
      expect(statusMapAnswer({ carrier: 'colis-prive', description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
  });

  it('reads Colis Privé taking the parcel in as the acceptance, and its notice that it will as transit', () => {
    const description = 'Votre colis est pris en charge par Colis Privé. Il va être expédié vers notre agence régionale de distribution.';
    expect(classifyStatus(description)).toEqual({ status: 'in_transit', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'colis-prive', description })).toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(classifyStatus('Votre colis va être pris en charge par Colis Privé')).toEqual({ status: 'in_transit', stage: 'in_transit' });
  });

  it('reads the parcel sent on to another relay point after missed deliveries as transit', () => {
    const description = "Votre colis va être livré dans un autre relais. Vous serez informé de l'adresse et horaires par mail.";
    expect(classifyStatus(description)).toEqual({ status: 'in_transit', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'colis-prive', description })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  });

  it('reads the relay point the recipient asked for as a notice on the scan before it', () => {
    const description = 'Votre demande de mise en relais est confirmée';
    expect(classifyStatus(description)).toEqual({ status: 'unknown' });
    expect(statusMapAnswer({ carrier: 'colis-prive', description }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
    expect(scanTemplate('colis-prive', { providerCode: null, description, stage: 'accepted' })).toMatchObject({ id: 'redirected_to_pickup_point' });
  });

  it('leaves wording it does not know unmapped', () => {
    expect(classifyStatus('Une phrase que le transporteur vient d’ajouter'))
      .toEqual({ status: 'unknown' });
  });
});

describe('Colis Privé HTML normalization', () => {
  it('verifies the requested shipment and parses status history with the recipient block, without the contact line', () => {
    const result = parseColisPriveTrackingHtml(
      trackingPage(),
      PUBLIC_SYNTHETIC_CREDENTIAL,
    );

    expect(result).toMatchObject({
      status: 'exception',
      last_status_text: 'Nous avons tenté de livrer votre colis.',
      last_update: null,
      last_update_local: '2026-08-28',
      expected_delivery: null,
      timezone: 'Europe/Paris',
    });
    expect(result.events).toEqual([
      {
        local_time: '2026-08-28',
        location: '',
        description: 'Nous avons tenté de livrer votre colis.',
        stage: 'failed_attempt',
      },
      {
        local_time: '2026-08-28',
        location: '',
        description: 'Votre colis est en cours de distribution par le livreur',
        stage: 'out_for_delivery',
      },
      {
        local_time: '2026-08-26',
        location: '',
        description: 'Votre colis est arrivé sur notre agence régionale de distribution.',
        stage: 'in_transit',
      },
      {
        local_time: '2026-08-25',
        location: '',
        description: "Votre colis est en cours de préparation par l'expéditeur.",
        stage: 'registered',
      },
    ]);
    // The block's name, then its street and its postcode and town.
    expect(result).toMatchObject({ receiver_name: FIXTURE.recipientBlock[0], receiver_address: FIXTURE.recipientBlock.slice(1).join('\n') });
    // Its text is not read again as a status, and the contact line is not kept.
    expect(result.events!.map((event) => event.description).join('|')).not.toContain(FIXTURE.recipientBlock[0]);
    expect(JSON.stringify(result)).not.toContain(FIXTURE.recipientContact);
  });

  it('reads the recipient block as far as it goes, and a page without one as no recipient', () => {
    const block = (lines: string[]) => parseColisPriveTrackingHtml(trackingPage().replace(FIXTURE.recipientBlock.join('<br>'), lines.join('<br/>')),
      PUBLIC_SYNTHETIC_CREDENTIAL);
    expect(block(['PRIVATE RECIPIENT', '10 PRIVATE STREET', 'BAT PRIVATE', '75012 PRIVATE CITY']))
      .toMatchObject({ receiver_name: 'PRIVATE RECIPIENT', receiver_address: '10 PRIVATE STREET, BAT PRIVATE\n75012 PRIVATE CITY' });
    expect(block(['PRIVATE RECIPIENT', '75012 PRIVATE CITY'])).toMatchObject({ receiver_address: '75012 PRIVATE CITY' });
    // A block without the name opens at the street.
    for (const street of ['10 PRIVATE STREET', '10B PRIVATE STREET', '10 BIS PRIVATE STREET', '10, PRIVATE STREET',
      // Belgian addresses end with the number, and a street can have none.
      'PRIVATE STREET 10', 'PRIVATE STREET 10/2', 'PRIVATE STREET 10, 2', 'RUE PRIVATE']) {
      const unnamed = block([street, '75012 PRIVATE CITY']);
      expect(unnamed).toMatchObject({ receiver_address: `${street}\n75012 PRIVATE CITY` });
      expect(unnamed).not.toHaveProperty('receiver_name');
    }
    // A number longer than a house's is the sender's, behind the name.
    expect(block(['PRIVATE RECIPIENT 12345', 'PRIVATE STREET 10', '75012 PRIVATE CITY']))
      .toMatchObject({ receiver_name: 'PRIVATE RECIPIENT 12345', receiver_address: 'PRIVATE STREET 10\n75012 PRIVATE CITY' });
    const town = block(['75012 PRIVATE CITY']);
    expect(town).toMatchObject({ receiver_address: '75012 PRIVATE CITY' });
    expect(town).not.toHaveProperty('receiver_name');
    const none = block([]);
    expect(none).not.toHaveProperty('receiver_name');
    expect(none).not.toHaveProperty('receiver_address');
  });

  it("takes the destination from the postcode the page was opened with, and never writes the postcode itself", () => {
    const read = (postcode: string, town?: string) => parseColisPriveTrackingHtml(town === undefined ? trackingPage()
      : trackingPage().replace(FIXTURE.recipientBlock.join('<br>'), ['PRIVATE STREET 10', town].join('<br/>')), `991122334455${postcode}`);
    for (const [postcode, country] of [['75012', 'FR'], ['20000', 'FR'], ['98000', 'MC'], ['B1000', 'BE'], ['L1234', 'LU']] as const) {
      expect(read(postcode).destination_country, postcode).toBe(country);
    }
    expect(read('97400')).not.toHaveProperty('destination_country');
    // Four digits without a letter: the town of the address tells the country.
    expect(read('1000', '1000 BRUXELLES').destination_country).toBe('BE');
    expect(read('1234', '1234 LUXEMBOURG').destination_country).toBe('LU');
    expect(read('1000')).not.toHaveProperty('destination_country');
    expect(JSON.stringify(read('75001'))).not.toContain('75001');
  });

  it('reads the newest announced appointment or relay drop-off day until the parcel settles or passes it', () => {
    const appointment: [string, string] = ['29/08/2026', 'Votre rendez-vous est confirmé. le 31/08/2026'];
    const relay: [string, string] = ['29/08/2026', 'Votre colis va être prochainement déposé en Point Relais. le 30/08/2026'];
    const estimate = (status: string, rows: Array<[string, string]>) => parseColisPriveTrackingHtml(
      trackingPage({ status, rows }), PUBLIC_SYNTHETIC_CREDENTIAL).expected_delivery;
    expect(classifyStatus(appointment[1])).toEqual({ status: 'in_transit', stage: 'in_transit' });
    expect(estimate(appointment[1], [appointment, ...FIXTURE.rows])).toBe('2026-08-31');
    expect(estimate(relay[1], [relay, ...FIXTURE.rows])).toBe('2026-08-30');
    expect(estimate(appointment[1], [['01/09/2026', "Votre colis est arrivé sur notre agence régionale de distribution."],
      appointment, ...FIXTURE.rows])).toBeNull();
    expect(estimate('Votre Colis a été livré avec signature', [['31/08/2026', 'Votre Colis a été livré avec signature'],
      appointment, ...FIXTURE.rows])).toBeNull();
    expect(estimate(FIXTURE.status, [['30/08/2026', FIXTURE.status], appointment])).toBeNull();
    expect(estimate(appointment[1], [['29/08/2026', 'Votre rendez-vous est confirmé. le 31/02/2026']])).toBeNull();
  });

  it("reads the banner's appointment as the next delivery day, after a missed delivery too", () => {
    const estimate = (appointment: string, rows: Array<[string, string]>) => parseColisPriveTrackingHtml(
      trackingPage({ status: rows[0]![1], rows, appointment }), PUBLIC_SYNTHETIC_CREDENTIAL).expected_delivery;
    expect(estimate('29/08/2026', FIXTURE.rows)).toBe('2026-08-29');
    // The day of the missed delivery is not the next one.
    expect(estimate('28/08/2026', FIXTURE.rows)).toBeNull();
    expect(estimate('28/08/2026', FIXTURE.rows.slice(1))).toBe('2026-08-28');
    expect(estimate('27/08/2026', FIXTURE.rows.slice(1))).toBeNull();
    expect(estimate('31/02/2026', FIXTURE.rows)).toBeNull();
    // The banner has the newer day than a row that announced one.
    expect(estimate('31/08/2026', [['29/08/2026', 'Votre rendez-vous est confirmé. le 30/08/2026'], ...FIXTURE.rows])).toBe('2026-08-31');
    expect(estimate('31/08/2026', [['29/08/2026', 'Votre colis a été livré en boîte aux lettres'], ...FIXTURE.rows])).toBeNull();
  });

  it('says that an incident is a parcel on its way back when the page says it was sent back', () => {
    const note = "Nous n'avons pas pu livrer votre colis.\nIl a été retourné à l'expéditeur.\nLa replanification est donc impossible";
    const back = (status: string, text?: string) => parseColisPriveTrackingHtml(
      trackingPage({ status, rows: [['29/08/2026', status], ...FIXTURE.rows], note: text }), PUBLIC_SYNTHETIC_CREDENTIAL);
    const incident = 'Incident - veuillez contacter votre expéditeur';
    expect(back(incident, note)).toMatchObject({ status: 'exception', current_stage: 'exception', return_state: 'under_way' });
    expect(back(incident)).not.toHaveProperty('return_state');
    expect(back(incident, 'Votre colis ne peut être replanifié')).not.toHaveProperty('return_state');
    expect(back('Votre colis a été livré en boîte aux lettres', note)).not.toHaveProperty('return_state');
    expect(back("Votre colis est retourné à l'expéditeur", note)).not.toHaveProperty('return_state');
  });

  it('gives the relay as the pickup point while the parcel is announced there, waits there or was collected there, and not after', () => {
    const POINT = 'RELAIS EXEMPLE\n1 RUE DU MODELE\n75012 VILLE EXEMPLE';
    const announced: [string, string] = ['29/08/2026', 'Votre colis va être prochainement déposé en Point Relais. le 30/08/2026'];
    const round: [string, string] = ['30/08/2026', 'Votre colis est en cours de distribution par le livreur'];
    const waiting: [string, string] = ['30/08/2026', 'Votre colis vous attend au relais'];
    const point = (...rows: Array<[string, string]>) => parseColisPriveTrackingHtml(
      trackingPage({ status: rows[0]![1], rows, relay: true }), PUBLIC_SYNTHETIC_CREDENTIAL).pickup_point;
    expect(point(announced, ...FIXTURE.rows)).toBe(POINT);
    expect(point(round, announced, ...FIXTURE.rows)).toBe(POINT);
    expect(point(waiting, round, announced, ...FIXTURE.rows)).toBe(POINT);
    const collected: [string, string] = ['31/08/2026', 'Votre colis vous a été remis au relais'];
    expect(point(collected, waiting, round, announced, ...FIXTURE.rows)).toBe(POINT);
    // Taken out again and delivered to the door, delivered without a wait, or collected from another relay.
    expect(point(['31/08/2026', 'Votre colis a été livré en boîte aux lettres'], ['31/08/2026', round[1]], waiting, round, announced)).toBeUndefined();
    expect(point(['30/08/2026', 'Votre colis a été livré en boîte aux lettres'], round, announced)).toBeUndefined();
    expect(point(['31/08/2026', 'Votre colis a été livré en boîte aux lettres'], waiting, round, announced)).toBeUndefined();
    expect(point(collected, waiting, ['29/08/2026', "Votre colis va être livré dans un autre relais. Vous serez informé de l'adresse et horaires par mail."])).toBeUndefined();
    for (const newer of ["Votre colis a été renvoyé à l'expéditeur suite à l expiration de la période d'instance.",
      "Le délai d'instance de 10 jours est échu. Nous allons renvoyer le colis à l'expéditeur."]) {
      expect(point(['31/08/2026', newer], waiting, round, announced), newer).toBeUndefined();
    }
    // Another relay, or an appointment at the door, takes the place of the one announced before.
    for (const newer of ["Votre colis va être livré dans un autre relais. Vous serez informé de l'adresse et horaires par mail.",
      'Votre rendez-vous est confirmé. le 01/09/2026']) {
      expect(point(['30/08/2026', newer], announced, ...FIXTURE.rows), newer).toBeUndefined();
      expect(point(['31/08/2026', round[1]], ['30/08/2026', newer], announced), newer).toBeUndefined();
    }
    expect(point(...FIXTURE.rows)).toBeUndefined();
    expect(parseColisPriveTrackingHtml(trackingPage({ status: waiting[1], rows: [waiting] }), PUBLIC_SYNTHETIC_CREDENTIAL))
      .not.toHaveProperty('pickup_point');
  });

  it("names the sender the page's heading names, but not a dot or B2C", () => {
    const sender = (name?: string) => parseColisPriveTrackingHtml(trackingPage({ sender: name }), PUBLIC_SYNTHETIC_CREDENTIAL).sender_name;
    expect(sender('AMAZON')).toBe('AMAZON');
    expect(sender('POST NL')).toBe('POST NL');
    for (const nobody of ['.', 'B2C', '', undefined]) expect(sender(nobody)).toBeUndefined();
  });

  it('returns every capability declared in carrier.json', () => {
    const planned = 'Votre colis va être prochainement déposé en Point Relais. le 31/08/2026';
    const result = parseColisPriveTrackingHtml(trackingPage({ status: planned, rows: [['29/08/2026', planned], ...FIXTURE.rows],
      sender: 'AMAZON', relay: true }), PUBLIC_SYNTHETIC_CREDENTIAL);
    const checks: Record<string, () => boolean> = {
      history: () => (result.events?.length ?? 0) > 0,
      eta: () => Boolean(result.expected_delivery),
      pickup_point: () => Boolean(result.pickup_point),
      sender_name: () => Boolean(result.sender_name),
      receiver_name: () => Boolean(result.receiver_name),
      receiver_address: () => Boolean(result.receiver_address),
      destination_country: () => Boolean(result.destination_country),
    };
    expect(CAPABILITIES.length).toBeGreaterThan(0);
    for (const capability of CAPABILITIES) {
      expect(checks[capability], `no check for capability ${capability}`).toBeDefined();
      expect(checks[capability]!(), `capability ${capability} is declared but never returned`).toBe(true);
    }
  });

  it('emits an unmapped row without a stage', () => {
    const result = parseColisPriveTrackingHtml(trackingPage({
      status: 'Un nouveau libellé du transporteur',
      rows: [['29/08/2026', 'Un nouveau libellé du transporteur']],
    }), PUBLIC_SYNTHETIC_CREDENTIAL);
    expect(result.status).toBe('unknown');
    expect(result).not.toHaveProperty('current_stage');
    expect(result.events).toEqual([{
      local_time: '2026-08-29',
      location: '',
      description: 'Un nouveau libellé du transporteur',
    }]);
  });

  it("gives the banner's stage as its map reads it, so the sync does not read the banner by the shared rules", () => {
    const status = 'Votre colis est pris en charge par Colis Privé. Il va être expédié vers notre agence régionale de distribution.';
    const result = parseColisPriveTrackingHtml(trackingPage({ status, rows: [['29/08/2026', status]] }), PUBLIC_SYNTHETIC_CREDENTIAL);
    expect(result).toMatchObject({ current_stage: 'accepted', current_stage_source: 'carrier_map', last_status_text: status });
    expect(result.events).toEqual([expect.objectContaining({ stage: 'accepted' })]);
  });

  it('reads the parcel lent to Colissimo as transit, and Colis Privé taking it in again as a step on the way', () => {
    const taken = 'Votre colis est pris en charge par Colis Privé. Il va être expédié vers notre agence régionale de distribution.';
    const rows: [string, string][] = [['16/09/2026', 'Votre colis est en cours de distribution par Colissimo'], ['13/09/2026', taken],
      ['09/09/2026', 'Votre colis a été confié à notre partenaire Colissimo'], ['04/09/2026', 'Votre colis est arrivé sur notre agence régionale de distribution.'],
      ['03/09/2026', taken]];
    const result = parseColisPriveTrackingHtml(trackingPage({ status: rows[0]![1], rows }), PUBLIC_SYNTHETIC_CREDENTIAL);
    expect(result.events?.map((event) => event.stage)).toEqual(['in_transit', 'in_transit', 'in_transit', 'in_transit', 'accepted']);
    expect(parseColisPriveTrackingHtml(trackingPage({ status: taken, rows: rows.slice(1) }), PUBLIC_SYNTHETIC_CREDENTIAL).current_stage).toBe('in_transit');
    expect(classifyStatus('Votre livraison est retardée suite à un évènement ponctuel').stage).toBe('in_transit');
  });

  it('maps delivered and relay-pickup statuses', () => {
    const delivered = parseColisPriveTrackingHtml(trackingPage({
      status: 'Votre colis a été livré en boîte aux lettres',
      rows: [['29/08/2026', 'Votre colis a été livré en boîte aux lettres']],
    }), PUBLIC_SYNTHETIC_CREDENTIAL);
    expect(delivered.status).toBe('delivered');
    expect(delivered.events).toEqual([expect.objectContaining({ stage: 'delivered' })]);

    const pickup = parseColisPriveTrackingHtml(trackingPage({
      status: 'Votre colis vous attend au relais',
      rows: [['29/08/2026', 'Votre colis vous attend au relais']],
    }), PUBLIC_SYNTHETIC_CREDENTIAL);
    expect(pickup.status).toBe('out_for_delivery');
    expect(pickup.events).toEqual([expect.objectContaining({ stage: 'ready_for_pickup' })]);
  });

  it("puts one day's steps in the order a parcel takes them, and leaves a day with a missed round as the page lists it", () => {
    const read = (status: string, rows: Array<[string, string]>) => parseColisPriveTrackingHtml(trackingPage({ status, rows }), PUBLIC_SYNTHETIC_CREDENTIAL);
    const agency = 'Votre colis est arrivé sur notre agence régionale de distribution.';
    const taken = 'Votre colis est pris en charge par Colis Privé. Il va être expédié vers notre agence régionale de distribution.';
    const result = read(agency, [['23/11/2026', taken], ['23/11/2026', agency], ['10/11/2026', "Votre colis est en cours de préparation par l'expéditeur. Il nous sera confié prochainement."]]);
    expect(result.events!.map((event) => [event.description, event.stage]).slice(0, 2)).toEqual([[agency, 'in_transit'], [taken, 'accepted']]);
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: agency });
    const missed = "Nous n'avons pas pu livrer votre colis, il sera présenté dans les meilleurs délais", round = 'Votre colis est en cours de distribution par le livreur';
    expect(read(missed, [['23/11/2026', missed], ['23/11/2026', round], ['23/11/2026', agency]]).events!.map((event) => event.description)).toEqual([missed, round, agency]);
  });

  it("stays at the agency when the parcel's intake is recorded after its arrival there", () => {
    const agency = 'Votre colis est arrivé sur notre agence régionale de distribution.';
    const taken = 'Votre colis est pris en charge par Colis Privé. Il va être expédié vers notre agence régionale de distribution.';
    const partner = "Votre colis est arrivé chez le partenaire d'expédition de Colis Privé";
    const read = (rows: Array<[string, string]>) => parseColisPriveTrackingHtml(trackingPage({ status: taken, rows }), PUBLIC_SYNTHETIC_CREDENTIAL);
    // The page lists the late intake first and its banner goes back to it, on the day of the arrival or dated the day before.
    for (const day of ['23/11/2026', '22/11/2026']) {
      expect(read([[day, taken], ['23/11/2026', agency], ['20/11/2026', partner]])).toMatchObject({
        status: 'in_transit', current_stage: 'in_transit', last_status_text: agency, last_update_local: '2026-11-23' });
    }
    // Without a later step the banner stands, and an intake after the parcel moved is a step on the way.
    expect(read([['23/11/2026', taken], ['20/11/2026', "Votre colis est en cours de préparation par l'expéditeur"]])).toMatchObject({
      current_stage: 'accepted', last_status_text: taken });
    expect(read([['24/11/2026', taken], ['23/11/2026', agency]])).toMatchObject({ current_stage: 'in_transit', last_status_text: taken });
  });

  it('gives way to the newest row when the banner repeats an older one', () => {
    const rows: Array<[string, string]> = [
      ['27/10/2026', 'Votre colis est en cours de distribution par le livreur'],
      ['27/10/2026', 'Votre colis est arrivé sur notre agence régionale de distribution'],
      ['26/10/2026', 'Votre colis va être pris en charge par Colis Privé'],
    ];
    const lagging = parseColisPriveTrackingHtml(trackingPage({ status: 'Votre colis va être pris en charge par Colis Privé', rows }),
      PUBLIC_SYNTHETIC_CREDENTIAL);
    expect(lagging).toMatchObject({ status: 'out_for_delivery', last_status_text: 'Votre colis est en cours de distribution par le livreur' });
    // A banner of its own, or one the newest row repeats, stands.
    for (const status of ['Votre colis est en cours de livraison', 'Votre colis est en cours de distribution par le livreur']) {
      expect(parseColisPriveTrackingHtml(trackingPage({ status, rows }), PUBLIC_SYNTHETIC_CREDENTIAL).last_status_text).toBe(status);
    }
    // So does the banner of a delivery recorded late, which the page lists first, above a failed attempt of a later day.
    const late = parseColisPriveTrackingHtml(trackingPage({ status: 'Votre colis a été livré en boîte aux lettres', rows: [
      ['21/11/2026', 'Votre colis a été livré en boîte aux lettres'],
      ['22/11/2026', "Nous n'avons pas pu livrer votre colis, il sera présenté dans les meilleurs délais"],
      ['21/11/2026', 'Votre colis est en cours de distribution par le livreur'],
    ] }), PUBLIC_SYNTHETIC_CREDENTIAL);
    expect(late).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Votre colis a été livré en boîte aux lettres',
      last_update_local: '2026-11-22' });
    expect(late.events!.map((event) => [event.local_time, event.stage])).toEqual([
      ['2026-11-22', 'failed_attempt'], ['2026-11-21', 'delivered'], ['2026-11-21', 'out_for_delivery']]);
  });

  it('rejects mismatched, incomplete, and malformed success pages', () => {
    expect(() => parseColisPriveTrackingHtml(
      trackingPage({ shipment: '123 456 789 012' }),
      PUBLIC_SYNTHETIC_CREDENTIAL,
    )).toThrow(SchemaError);
    expect(() => parseColisPriveTrackingHtml(
      trackingPage({ shipment: '123 456 789 012' }),
      PUBLIC_SYNTHETIC_CREDENTIAL,
    )).toThrow('different shipment');
    expect(() => parseColisPriveTrackingHtml(
      '<html><body>Generic home page</body></html>',
      PUBLIC_SYNTHETIC_CREDENTIAL,
    )).toThrow('did not return tracking details');
    expect(() => parseColisPriveTrackingHtml(
      trackingPage({ status: '' }),
      PUBLIC_SYNTHETIC_CREDENTIAL,
    )).toThrow('did not return a shipment status');
  });
});

describe('Colis Privé tracker', () => {
  it('uses a bounded no-redirect request and parses a matching page', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(trackingPage(), {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    }));

    await expect(new ColisPriveTracker({ timeoutMs: 1_000 }).fetch(PUBLIC_SYNTHETIC_CREDENTIAL))
      .resolves.toMatchObject({ status: 'exception', last_update_local: '2026-08-28' });

    const requested = new URL(String(fetcher.mock.calls[0]?.[0]));
    expect(requested.searchParams.get('numColis')).toBe(PUBLIC_SYNTHETIC_CREDENTIAL);
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ cache: 'no-store', redirect: 'manual' });
  });

  it('tracks with the postcode at the end of the number or given apart, and recognizes only the first', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(trackingPage(), {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    }));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    const requested = () => new URL(String(fetcher.mock.calls.at(-1)?.[0])).searchParams.get('numColis');

    await expect(instance.track({ number: '991122334455', postcode: '75012' })).resolves.toMatchObject({ status: 'exception' });
    expect(requested()).toBe(PUBLIC_SYNTHETIC_CREDENTIAL);
    await expect(instance.track({ number: '9911223344551000' })).resolves.toMatchObject({ status: 'exception' });
    expect(requested()).toBe('9911223344551000');
    await expect(instance.track({ number: '991122334455' })).rejects.toMatchObject({ kind: 'input_required' });

    fetcher.mockClear();
    await expect(instance.recognize!('991122334455')).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
    await expect(instance.recognize!(PUBLIC_SYNTHETIC_CREDENTIAL)).resolves.toMatchObject({ known: true });
    expect(requested()).toBe(PUBLIC_SYNTHETIC_CREDENTIAL);
  });

  it('surfaces provider redirects and 404 responses as privacy-safe not-found errors', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch');
    fetcher.mockResolvedValueOnce(new Response(null, {
      status: 302,
      headers: { Location: '/moncolis/Default.aspx' },
    }));
    await expect(new ColisPriveTracker().fetch(PUBLIC_SYNTHETIC_CREDENTIAL)).rejects.toMatchObject({
      name: 'ColisPriveTrackingError',
      message: 'Colis Privé could not locate the shipment',
      kind: 'not_found',
      status: 404,
    });
    expect(new ColisPriveTrackingError()).toBeInstanceOf(NotFoundError);
    expect(new ColisPriveTrackingError()).toMatchObject({ status: 404 });
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ redirect: 'manual' });

    fetcher.mockResolvedValueOnce(new Response('Not found', { status: 404 }));
    await expect(new ColisPriveTracker().fetch(PUBLIC_SYNTHETIC_CREDENTIAL))
      .rejects.toMatchObject({ status: 404 });
  });

  it('follows the site moving the same page to another of its hosts once, and still reads the bounce as not found', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const tracker = new ColisPriveTracker({ fetcher });
    const page = colisPriveTrackingUrl(PUBLIC_SYNTHETIC_CREDENTIAL);
    const elsewhere = page.replace('https://www.', 'https://');
    fetcher.mockResolvedValueOnce(new Response(null, { status: 308, headers: { Location: elsewhere } }))
      .mockResolvedValueOnce(new Response(trackingPage(), { headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
    await expect(tracker.fetch(PUBLIC_SYNTHETIC_CREDENTIAL)).resolves.toMatchObject({ status: 'exception' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([page, elsewhere]);

    // A move that lands on the search page, or a second move, is the not-found bounce.
    fetcher.mockReset();
    fetcher.mockResolvedValueOnce(new Response(null, { status: 308, headers: { Location: elsewhere } }))
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: '/moncolis/Default.aspx' } }));
    await expect(tracker.fetch(PUBLIC_SYNTHETIC_CREDENTIAL)).rejects.toMatchObject({ kind: 'not_found' });
    fetcher.mockReset();
    fetcher.mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: 'https://colisprive.fr/' } }));
    await expect(tracker.fetch(PUBLIC_SYNTHETIC_CREDENTIAL)).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
