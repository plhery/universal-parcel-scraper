import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CARRIER_DEFINITIONS } from '../../core/catalog/definitions.js';
import { parseTrackingInput } from '../../core/detection/index.js';
import { NotFoundError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/index.js';
import {
  adapter,
  MondialRelayTracker,
  mondialRelayTrackingUrl,
  normalizeMondialRelayCredential,
  parseMondialRelayTrackingResponse,
} from './adapter.js';
import { normalizeStatusWording, statusGapNote } from '../../core/status/statusMap.js';
import { TRAWL_RELEASES, trawlReply } from '../../testing/trawlReply.js';
import { classifyStatus, statusMap } from './status.js';

// Public fixture provenance:
// - 17185966 is the shipment in Mondial Relay's official Permalinks v2.1 PDF:
//   https://www.mondialrelay.fr/media/123677/permalinks-v211.pdf
// - 76434219 / 59650 are the example values rendered by the official tracking page:
//   https://www.mondialrelay.fr/suivi-de-colis/
// - 887368516605 is the 12-digit ID in an official Belgian tracking permalink:
//   https://www.mondialrelay.be/fr-be/suivi-de-colis?numeroExpedition=88.73685.166.05
// Mondial Relay's official CONNECT guide documents the 8/10/12 digit formats:
//   https://www.mondialrelay.fr/media/124728/fr-documentation-utilisateur-connect-v-12.pdf
// The two France fixtures now return the official no-result response, so the
// successful response body in fixtures/ is an explicitly synthetic schema
// fixture. No mailbox or recipient-derived identifier is retained in this file.
const OFFICIAL_PDF_SHIPMENT = '17185966';
const OFFICIAL_PAGE_SHIPMENT = '76434219';
const OFFICIAL_PAGE_POSTCODE = '59650';
const OFFICIAL_TWELVE_DIGIT_SHIPMENT = '887368516605';
const SYNTHETIC_TEN_DIGIT_BOUNDARY = '1000000000';
const PUBLIC_CREDENTIAL = `${OFFICIAL_PDF_SHIPMENT}${OFFICIAL_PAGE_POSTCODE}`;
const TRACKING_PAGE = 'https://www.mondialrelay.fr/suivi-de-colis/';
const TEST_TOKEN = 'PUBLIC_TEST_TOKEN_1234567890';
// What the browser hands back once the Vue app has replaced the server-rendered
// root: the token only survives in the captured response body.
const VUE_PAGE = '<html><body>Vue replaced the tracking root</body></html>';

const SUCCESS_FIXTURE = JSON.parse(
  readFileSync(new URL('./fixtures/available-at-relay.json', import.meta.url), 'utf8'),
) as { Expedition: Record<string, unknown> };
const CAPABILITIES = (JSON.parse(
  readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'),
) as { capabilities: string[] }).capabilities;

function apiUrl(shipment = OFFICIAL_PDF_SHIPMENT, postcode = OFFICIAL_PAGE_POSTCODE): string {
  const url = new URL('https://www.mondialrelay.fr/api/tracking');
  url.searchParams.set('shipment', shipment);
  url.searchParams.set('postcode', postcode);
  url.searchParams.set('brand', '');
  url.searchParams.set('codePays', 'fr');
  return url.toString();
}

function tokenPage(): string {
  return `<!doctype html><html><body>
    <div id="tracking" token="${TEST_TOKEN}" minLengthNumExpe="4"
      maxLengthNumExpe="16"></div>
  </body></html>`;
}

function syntheticSuccessFixture(shipment = OFFICIAL_PDF_SHIPMENT): Record<string, unknown> {
  const fixture = structuredClone(SUCCESS_FIXTURE);
  fixture.Expedition.Numero = shipment;
  return fixture;
}

function numericByteObject(value: string): Record<string, number> {
  return Object.fromEntries(
    [...new TextEncoder().encode(value)].map((byte, index) => [String(index), byte]),
  );
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

afterEach(() => vi.restoreAllMocks());

describe('Mondial Relay tracking input', () => {
  it('accepts documented separate and combined formats and builds a postcode-free permalink', () => {
    expect(normalizeMondialRelayCredential(PUBLIC_CREDENTIAL)).toEqual({
      shipment: OFFICIAL_PDF_SHIPMENT,
      postcode: OFFICIAL_PAGE_POSTCODE,
    });
    expect(normalizeMondialRelayCredential(
      OFFICIAL_PAGE_SHIPMENT,
      OFFICIAL_PAGE_POSTCODE,
    )).toEqual({
      shipment: OFFICIAL_PAGE_SHIPMENT,
      postcode: OFFICIAL_PAGE_POSTCODE,
    });
    // The brand forms are found without a postcode, so an appended one is not sent.
    expect(normalizeMondialRelayCredential(
      `${SYNTHETIC_TEN_DIGIT_BOUNDARY}${OFFICIAL_PAGE_POSTCODE}`,
    )).toEqual({
      shipment: SYNTHETIC_TEN_DIGIT_BOUNDARY,
      postcode: '',
      canonicalShipment: '00000000',
    });
    expect(normalizeMondialRelayCredential(
      `${OFFICIAL_TWELVE_DIGIT_SHIPMENT}${OFFICIAL_PAGE_POSTCODE}`,
    )).toEqual({
      shipment: OFFICIAL_TWELVE_DIGIT_SHIPMENT,
      postcode: '',
      canonicalShipment: '73685166',
    });
    // The label barcode's head: the 12-digit form, then the parcel count.
    expect(normalizeMondialRelayCredential('12000000010102', OFFICIAL_PAGE_POSTCODE)).toEqual({
      shipment: '120000000101',
      postcode: '',
      canonicalShipment: '00000001',
    });
    expect(mondialRelayTrackingUrl(PUBLIC_CREDENTIAL)).toBe(
      `${TRACKING_PAGE}?numeroExpedition=${OFFICIAL_PDF_SHIPMENT}`,
    );
    const publicUrl = new URL(mondialRelayTrackingUrl(PUBLIC_CREDENTIAL));
    expect(publicUrl.searchParams.has('codePostal')).toBe(false);
    expect(publicUrl.searchParams.has('postcode')).toBe(false);
  });

  it.each([['1000', '1000'], [' 1012 ab ', '1012 AB'], ['1000-001', '1000-001'], ['L-1234', 'L-1234'], ['28001', '28001']])(
    'takes the recipient postcode of any country for an 8-digit shipment: %s',
    (typed, sent) => {
      expect(normalizeMondialRelayCredential(OFFICIAL_PDF_SHIPMENT, typed)).toEqual({ shipment: OFFICIAL_PDF_SHIPMENT, postcode: sent });
    },
  );

  // Synthetic postcodes in Portugal's shape (four digits, then three), which Mondial Relay holds hyphenated.
  it.each([
    ['1000-001', '', '1000-001'],
    ['1000001', '', '1000-001'],
    ['1000 001', 'PT', '1000-001'],
    ['1000001', ' pt ', '1000-001'],
    ['1000001', 'IL', '1000001'],
    ['1000', 'BE', '1000'],
    ['75001', 'PT', '75001'],
  ])('sends a Portuguese postcode as Mondial Relay holds it: %s from %j', (typed, country, sent) => {
    expect(normalizeMondialRelayCredential(OFFICIAL_PDF_SHIPMENT, typed, country)).toEqual({ shipment: OFFICIAL_PDF_SHIPMENT, postcode: sent });
  });

  it('asks again for a Portuguese postcode given by its first four digits, before any request', async () => {
    expect(() => normalizeMondialRelayCredential(OFFICIAL_PDF_SHIPMENT, '1000', 'PT'))
      .toThrow(expect.objectContaining({ kind: 'input_required', reason: 'postcode_incomplete' }));
    // The brand forms are found without a postcode, so theirs is not checked.
    expect(normalizeMondialRelayCredential(SYNTHETIC_TEN_DIGIT_BOUNDARY, '1000', 'PT')).toMatchObject({ postcode: '' });
    const fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not fetch'));
    const tracker = adapter({ trawl: new TrawlClient('http://trawl.internal:8191'), browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(tracker.track({ number: OFFICIAL_PDF_SHIPMENT, postcode: '1000', postcodeCountry: 'PT' }, {}))
      .rejects.toMatchObject({ kind: 'input_required', reason: 'postcode_incomplete' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('asks the 10- and 12-digit forms without a postcode, even one typed for them', () => {
    for (const postcode of ['', OFFICIAL_PAGE_POSTCODE]) {
      expect(normalizeMondialRelayCredential(SYNTHETIC_TEN_DIGIT_BOUNDARY, postcode))
        .toEqual({ shipment: SYNTHETIC_TEN_DIGIT_BOUNDARY, postcode: '', canonicalShipment: '00000000' });
      expect(normalizeMondialRelayCredential(OFFICIAL_TWELVE_DIGIT_SHIPMENT, postcode))
        .toEqual({ shipment: OFFICIAL_TWELVE_DIGIT_SHIPMENT, postcode: '', canonicalShipment: '73685166' });
    }
  });

  it('rejects incomplete credentials, invalid postcodes, and parameter injection', () => {
    // An 8-digit shipment lacks only its postcode; any other number is one Mondial Relay does not issue.
    for (const [shipment, postcode, kind] of [
      [OFFICIAL_PDF_SHIPMENT, '', 'input_required'],
      ['1718596', OFFICIAL_PAGE_POSTCODE, 'invalid_input'],
      ['17185966000', OFFICIAL_PAGE_POSTCODE, 'invalid_input'],
      // A head whose sequence is past the count, or zero.
      ['12000000010302', '', 'invalid_input'],
      ['12000000010002', '', 'invalid_input'],
      [OFFICIAL_PDF_SHIPMENT, '12', 'input_required'],
      [OFFICIAL_PDF_SHIPMENT, 'ABCDE', 'input_required'],
      [OFFICIAL_PDF_SHIPMENT, '75001/2', 'input_required'],
      [OFFICIAL_PDF_SHIPMENT, '1'.repeat(13), 'input_required'],
      // Only a French postcode is read off the end of a number.
      [`${OFFICIAL_PDF_SHIPMENT}96000`, '', 'invalid_input'],
      [`${PUBLIC_CREDENTIAL}&admin=true`, '', 'invalid_input'],
      ['1718596É', OFFICIAL_PAGE_POSTCODE, 'invalid_input'],
    ] as const) {
      expect(() => normalizeMondialRelayCredential(shipment, postcode))
        .toThrow('10- or 12-digit shipment number');
      expect(() => normalizeMondialRelayCredential(shipment, postcode))
        .toThrow(expect.objectContaining({ kind }));
    }
  });

  it('reads pasted links from the French, Belgian, Dutch and international trackers, and serves the Netherlands', () => {
    for (const link of [
      `${TRACKING_PAGE}?numeroExpedition=${OFFICIAL_PDF_SHIPMENT}`,
      `https://www.mondialrelay.be/fr-be/suivi-de-colis/?numeroExpedition=${OFFICIAL_PDF_SHIPMENT}`,
      `https://www.mondialrelay.be/nl-be/mijn-mondial-relay-pakje-opvolgen/?numeroExpedition=${OFFICIAL_PDF_SHIPMENT}`,
      `https://www.mondialrelay.nl/mijn-mondial-relay-pakket-volgen/?numeroExpedition=${OFFICIAL_PDF_SHIPMENT}`,
      `https://www.mondialrelay.com/en-gb/parcel-tracking/?exp=${OFFICIAL_PDF_SHIPMENT}&ens=EXAMPLE1&country=NL`,
    ]) {
      expect(parseTrackingInput(link), link)
        .toMatchObject({ trackingNumber: OFFICIAL_PDF_SHIPMENT, carrier: 'mondial-relay', source: 'link' });
    }
    expect(parseTrackingInput('https://widget.mondialrelay.com/parcelshop-picker/version').source).toBe('none');
    expect(CARRIER_DEFINITIONS['mondial-relay'].countries).toEqual(expect.arrayContaining(['FR', 'BE', 'LU', 'NL']));
  });

  it('rejects a number Mondial Relay does not issue before any request', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not fetch'));
    await expect(new MondialRelayTracker({ trawl: new TrawlClient('http://trawl.internal:8191') }).fetch('1718596', OFFICIAL_PAGE_POSTCODE))
      .rejects.toMatchObject({ kind: 'invalid_input' });
    // Before the lookup waits for its turn, so an ended signal does not hide it.
    await expect(new MondialRelayTracker({ trawl: new TrawlClient('http://trawl.internal:8191') })
      .fetch('1718596', OFFICIAL_PAGE_POSTCODE, { signal: AbortSignal.abort() })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('Mondial Relay response normalization', () => {
  it('verifies identity, maps history, and projects the relay but no contact or recipient data', () => {
    const result = parseMondialRelayTrackingResponse(
      syntheticSuccessFixture(),
      PUBLIC_CREDENTIAL,
    );

    expect(result).toMatchObject({
      status: 'out_for_delivery',
      current_stage: 'ready_for_pickup',
      last_status_text: 'Votre colis est disponible dans votre Point Relais®',
      last_update: '2026-08-30T10:30:00+02:00',
      expected_delivery: null,
      pickup_point: 'EXAMPLE RELAY\n1 EXAMPLE STREET\n00000 EXAMPLE CITY',
      receiver_name: 'EXAMPLE RECIPIENT',
      receiver_address: '00001',
      timezone: 'Europe/Paris',
      source: 'mondial_relay_public_web',
    });
    expect(result.events).toEqual([
      {
        time: '2026-08-30T10:30:00+02:00',
        location: '',
        description: 'Votre colis est disponible dans votre Point Relais®',
        stage: 'ready_for_pickup',
      },
      {
        time: '2026-08-29T14:00:00+02:00',
        location: '',
        description: "Votre colis est en cours d'acheminement",
        stage: 'in_transit',
      },
    ]);

    const serialized = JSON.stringify(result);
    for (const privateValue of [
      'PRIVATE SERVICE',
      'PRIVATE PHONE',
      'private@example.test',
      'PRIVATE LATITUDE',
      'PRIVATE LONGITUDE',
      'PRIVATE INFO',
      'PRIVATE DEPOT ADDRESS',
      'PRIVATE REPLACEMENT ADDRESS',
      'private-replacement@example.test',
    ]) {
      expect(serialized).not.toContain(privateValue);
    }
  });

  it('keeps terminal statuses distinct and clears estimates for them', () => {
    const delivered = syntheticSuccessFixture();
    const deliveredExpedition = delivered.Expedition as Record<string, unknown>;
    deliveredExpedition.SuiviContextuel = 'Votre colis a été remis au destinataire';
    deliveredExpedition.Evenements = [{
      Date: '2026-08-30T12:00:00',
      Libelle: 'Votre colis a été remis au destinataire',
    }];
    expect(parseMondialRelayTrackingResponse(delivered, PUBLIC_CREDENTIAL)).toMatchObject({
      status: 'delivered',
      expected_delivery: null,
      events: [{ stage: 'delivered' }],
    });

    const returned = syntheticSuccessFixture();
    const returnedExpedition = returned.Expedition as Record<string, unknown>;
    returnedExpedition.SuiviContextuel = "Votre colis est retourné à l'expéditeur";
    returnedExpedition.Evenements = [{
      Date: '2026-08-30T12:00:00',
      Libelle: "Votre colis est retourné à l'expéditeur",
    }];
    expect(parseMondialRelayTrackingResponse(returned, PUBLIC_CREDENTIAL)).toMatchObject({
      status: 'exception',
      expected_delivery: null,
      events: [{ stage: 'exception', return_state: 'under_way' }],
    });
  });

  it('strictly accepts and verifies the official public 12-digit form', () => {
    expect(parseMondialRelayTrackingResponse(
      syntheticSuccessFixture(OFFICIAL_TWELVE_DIGIT_SHIPMENT),
      OFFICIAL_TWELVE_DIGIT_SHIPMENT,
      OFFICIAL_PAGE_POSTCODE,
    )).toMatchObject({ status: 'out_for_delivery' });
  });

  it('accepts the 8-digit shipment the API echoes for the longer forms', () => {
    // The reply names the shipment without its 2-digit brand prefix (and,
    // for the 12-digit form, without the parcel sequence).
    const branded = `12${OFFICIAL_PDF_SHIPMENT}`;
    expect(parseMondialRelayTrackingResponse(
      syntheticSuccessFixture(OFFICIAL_PDF_SHIPMENT),
      branded,
      OFFICIAL_PAGE_POSTCODE,
    )).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup' });
    expect(parseMondialRelayTrackingResponse(
      syntheticSuccessFixture('73685166'),
      OFFICIAL_TWELVE_DIGIT_SHIPMENT,
      OFFICIAL_PAGE_POSTCODE,
    )).toMatchObject({ status: 'out_for_delivery' });
    for (const [returned, requested] of [
      ['17185967', branded],
      [OFFICIAL_PDF_SHIPMENT, `${OFFICIAL_PDF_SHIPMENT}12`],
      ['12171859', branded],
      ['73685167', OFFICIAL_TWELVE_DIGIT_SHIPMENT],
    ] as const) {
      expect(() => parseMondialRelayTrackingResponse(
        syntheticSuccessFixture(returned),
        requested,
        OFFICIAL_PAGE_POSTCODE,
      )).toThrow('different shipment');
    }
  });

  it('declares a locker pickup instead of leaving the sync to read it as out for delivery', () => {
    const fixture = syntheticSuccessFixture();
    const expedition = fixture.Expedition as Record<string, unknown>;
    expedition.SuiviContextuel = 'Colis disponible au Locker';
    expect(parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL)).toMatchObject({
      status: 'out_for_delivery',
      current_stage: 'ready_for_pickup',
      last_status_text: 'Colis disponible au Locker',
    });

    expedition.SuiviContextuel = 'Mise à jour de votre suivi';
    expedition.Evenements = [{ Date: '2026-08-30T12:00:00', Libelle: 'Colis pris en charge en Locker' }];
    expect(parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL))
      .toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
  });

  it('keeps the newest scan\'s stage, the drop-off\'s or the label\'s, while the headline names the leg to the agency before any scan of it', () => {
    const fixture = syntheticSuccessFixture();
    const expedition = fixture.Expedition as Record<string, unknown>;
    expedition.SuiviContextuel = 'En transit vers notre agence';
    expedition.Evenements = [{ Date: '2026-08-30T12:00:00', Libelle: 'Colis pris en charge en Point Relais' }];
    expect(parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL))
      .toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_status_text: 'En transit vers notre agence' });
    // The headline can come before the drop-off's scan is listed: the label's stage stays until it is.
    expedition.Evenements = [{ Date: '2026-08-29T20:00:00', Libelle: "Colis en préparation chez l'expéditeur" }];
    expect(parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL))
      .toMatchObject({ current_stage: 'registered', last_status_text: 'En transit vers notre agence' });
    expedition.Evenements = [
      { Date: '2026-08-31T08:00:00', Libelle: 'Colis expédié depuis le site logistique' },
      { Date: '2026-08-30T12:00:00', Libelle: 'Colis pris en charge en Point Relais' },
    ];
    expect(parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL)).toMatchObject({ current_stage: 'in_transit' });
  });

  it("lets a hub's scan lead over a website headline that still reads the parcel taken in", () => {
    const fixture = syntheticSuccessFixture();
    const expedition = fixture.Expedition as Record<string, unknown>;
    expedition.SuiviContextuel = 'Colis pris en charge par Mondial Relay';
    expedition.Evenements = [
      { Date: '2026-08-31T19:44:00', Libelle: 'Prise en charge de votre colis sur notre site logistique de HUB EXEMPLE.' },
      { Date: '2026-08-31T15:41:00', Libelle: 'Colis en cours de traitement sur le site HUB EXEMPLE' },
      { Date: '2026-08-31T12:48:00', Libelle: "Colis en préparation chez l'expéditeur" },
    ];
    expect(parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL)).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Colis pris en charge par Mondial Relay',
    });
    // Over the label alone, the headline's hand-in stands.
    expedition.Evenements = [{ Date: '2026-08-31T12:48:00', Libelle: "Colis en préparation chez l'expéditeur" }];
    expect(parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL)).toMatchObject({ current_stage: 'accepted' });
  });

  it('reads the receipt of a request about the parcel as moving nothing', () => {
    const fixture = syntheticSuccessFixture();
    const expedition = fixture.Expedition as Record<string, unknown>;
    expedition.SuiviContextuel = 'En transit vers notre agence';
    const receipt = { Date: '2026-09-02T15:18:17', Libelle: 'Nous avons bien pris en charge de votre demande, une réponse vous sera apportée prochainement sur votre suivi/ici.' };
    expedition.Evenements = [receipt, { Date: '2026-08-31T08:00:00', Libelle: 'Colis expédié depuis le site HUB EXEMPLE' }];
    const result = parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(result.events![0]).not.toHaveProperty('stage');
    // Before any scan of the leg to the agency, the drop-off's stage still stays.
    expedition.Evenements = [receipt, { Date: '2026-08-30T12:00:00', Libelle: 'Colis pris en charge en Point Relais' }];
    expect(parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL)).toMatchObject({ current_stage: 'accepted' });
    expect(statusMap.stage(null, normalizeStatusWording(receipt.Libelle))).toBeUndefined();
    expect(statusGapNote(statusMap, null, normalizeStatusWording(receipt.Libelle))).toMatch(/request/);
    const closed = { Date: '2026-09-02T15:18:17', Libelle: "Suite à analyse de votre dossier, nous avons le regret de vous informer que votre demande a été clôturée et n'a pas pu être acceptée." };
    expedition.Evenements = [closed, { Date: '2026-08-30T12:00:00', Libelle: 'Colis pris en charge en Point Relais' }];
    const answered = parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL);
    expect(answered).toMatchObject({ current_stage: 'accepted' });
    expect(answered.events![0]).not.toHaveProperty('stage');
    expect(statusGapNote(statusMap, null, normalizeStatusWording(closed.Libelle))).toMatch(/request/);
  });

  it('reads the labels of its published event list, a delivery only where the recipient or a neighbour has the parcel', () => {
    const stages = (labels: string[]) => labels.map((label) => statusMap.stage(null, normalizeStatusWording(label)));
    for (const [stage, labels] of Object.entries({
      delivered: ['Livraison au Destinataire', 'Livraison au destinataire sans code PIN', 'Livraison à un Tiers (Voisin, Gardien, ....)', 'Colis Livré'],
      // A partner's driver has it, a depot sent it the wrong way, or it waits for the day agreed.
      in_transit: ['Remis au chauffeur partenaire', 'Colis en route vers le point de retrait', 'Colis routé vers la mauvaise agence',
        'Mise en instance / Rdv pris', 'Colis pris en charge sur le site'],
      ready_for_pickup: ['Colis disponible pour le consommateur dans un relais', 'SMS / Colis disponible au relais',
        'Email / Colis disponible au relais de substitution'],
      failed_attempt: ['Mise en instance / Client absent à la livraison', 'Présentation client absent'],
      exception: ['Mise en instance / Adresse non exploitable', 'Mise en Instance / Replace Relais', 'Colis placé en Avarie', 'Vol', 'Egaré Mondial Relay',
        'Refus du colis par le client final lors de la présentation', 'Colis hors norme nécessitant une replace',
        "Annulation du colis à la demande de l'expéditeur", "Annulation d'une demande de prise en charge", "Avarie d'une expédition non Prise en Charge",
        "Inventaire / Colis déclaré absent par le relais lors d'un inventaire, à confirmer"],
      returned: ["Colis repris par l'expéditeur", "Colis rendu à l'exp/prestation annulée"],
      registered: ['Demande de prise en charge', 'Départ entrepôt du client'],
    })) expect(stages(labels), stage).toEqual(labels.map(() => stage));
  });

  it('gives no stage to a message, an inventory or a delivery still to be confirmed', () => {
    for (const label of ['Déclaré livré par le Point relais, à confirmer', 'Déclaré livré (sans signature), à confirmer', 'Echec de Notification SMS',
      'Suspiçion de fraude: colis à ne pas rembourser avant réception', "Inventaire / Colis lu lors de l'inventaire", 'Réponse SAV']) {
      const fixture = syntheticSuccessFixture();
      const expedition = fixture.Expedition as Record<string, unknown>;
      expedition.SuiviContextuel = '';
      expedition.Evenements = [
        { Date: '2026-09-02T15:18:17', Libelle: label },
        { Date: '2026-09-01T09:00:00', Libelle: '5 jours restants pour retirer le colis en Point Relais' },
      ];
      const result = parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL);
      expect(result, label).toMatchObject({ current_stage: 'ready_for_pickup' });
      expect(result.events![0], label).not.toHaveProperty('stage');
      expect(statusGapNote(statusMap, null, normalizeStatusWording(label)), label).toMatch(/keeps the stage of the scan before it/);
    }
  });

  it('starts the way back where the relay or the sender ends the wait', () => {
    const fixture = syntheticSuccessFixture();
    const expedition = fixture.Expedition as Record<string, unknown>;
    expedition.SuiviContextuel = '';
    expedition.Evenements = [
      { Date: '2026-09-12T09:00:00', Libelle: 'Colis en cours de traitement sur le site EXAMPLE TOWN' },
      { Date: '2026-09-11T09:00:00', Libelle: "Mise en retour du colis (fin de garde ou à un rappel de l'expéditeur)" },
      { Date: '2026-09-01T09:00:00', Libelle: '5 jours restants pour retirer le colis en Point Relais' },
    ];
    const result = parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(result.events!.map((event) => [event.stage, event.return_state])).toEqual([
      ['exception', 'under_way'], ['exception', 'under_way'], ['ready_for_pickup', undefined]]);
  });

  it("reads a delivery the minute the parcel leaves its hub as the hand-over to the network that delivers it", () => {
    const fixture = syntheticSuccessFixture();
    const expedition = fixture.Expedition as Record<string, unknown>;
    const site = { Date: '2026-09-02T10:11:00', Libelle: 'Prise en charge de votre colis sur notre site logistique de HUB EXEMPLE.' };
    const leaves = { Date: '2026-09-02T10:38:00', Libelle: 'Colis en route vers le point de livraison' };
    const handed = { Date: '2026-09-02T10:39:00', Libelle: 'Colis livré au destinataire' };
    const abroad = { Date: '2026-09-02T11:39:00', Libelle: 'Prise en charge de votre colis sur notre site logistique de Villa Ejemplo.' };
    const delivered = { Date: '2026-09-05T18:19:00', Libelle: 'Colis livré au destinataire' };
    expedition.SuiviContextuel = 'Livré';
    expedition.Evenements = [handed, leaves, site];
    const left = parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL);
    expect(left).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: leaves.Libelle });
    expect(left).not.toHaveProperty('delivered_at');
    expedition.Evenements = [abroad, handed, leaves, site];
    expect(parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL)).toMatchObject({ current_stage: 'in_transit', last_status_text: abroad.Libelle });
    expedition.Evenements = [delivered, { ...leaves, Date: '2026-09-05T06:54:00' }, abroad, handed, leaves, site];
    const result = parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-09-05T18:19:00+02:00', last_status_text: 'Livré' });
    expect(result.events!.map((event) => event.stage)).toEqual(['delivered', 'in_transit', 'in_transit', 'in_transit', 'in_transit', 'in_transit']);
    // It keeps the stage of the scan before it: the map reads these words as the delivery.
    expect(result.events!.map((event) => event.stage_source === 'none')).toEqual([false, false, false, true, false, false]);
    // A second one, right after a departure too, is that network's delivery.
    expedition.Evenements = [delivered, { ...leaves, Date: '2026-09-05T18:18:00' }, { ...abroad, Date: '2026-09-05T17:50:00' }, handed, leaves, site];
    expect(parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL)).toMatchObject({ current_stage: 'delivered', delivered_at: '2026-09-05T18:19:00+02:00' });
    // A headline that says the recipient has the parcel repeats no hand-over.
    expedition.SuiviContextuel = 'Votre colis a été retiré par le destinataire';
    expedition.Evenements = [handed, leaves, site];
    expect(parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL)).toMatchObject({ current_stage: 'delivered' });
    expedition.SuiviContextuel = 'Livré';
    // Hours after the departure, or with no site in the hour before it, the delivery is one.
    expedition.Evenements = [{ ...handed, Date: '2026-09-02T14:39:00' }, leaves, site];
    expect(parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL)).toMatchObject({ current_stage: 'delivered' });
    expedition.Evenements = [handed, leaves, { ...site, Date: '2026-09-01T22:11:00' }];
    expect(parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL)).toMatchObject({ current_stage: 'delivered' });
  });

  it('uses reached official milestones only when contextual history is inconclusive', () => {
    const fixture = syntheticSuccessFixture();
    const expedition = fixture.Expedition as Record<string, unknown>;
    expedition.SuiviContextuel = 'Mise à jour de votre suivi';
    expedition.Evenements = [];

    expect(parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL)).toMatchObject({
      status: 'out_for_delivery',
      last_update: null,
      events: [],
    });
  });

  it('fails closed on no-result, incomplete, and mismatched responses', () => {
    expect(() => parseMondialRelayTrackingResponse({
      status: [{
        state: 'warn',
        message: 'Il n’existe pas de colis pour ces critères de recherche',
      }],
    }, PUBLIC_CREDENTIAL)).toThrow(NotFoundError);

    expect(() => parseMondialRelayTrackingResponse({ status: [] }, PUBLIC_CREDENTIAL))
      .toThrow('incomplete tracking details');
    // The website's error for a number it does not issue refuses the number; any other error stays a changed reply.
    expect(() => parseMondialRelayTrackingResponse({ status: [{ state: 'error', message: 'Le numéro d\'expédition est invalide' }] }, PUBLIC_CREDENTIAL))
      .toThrow(expect.objectContaining({ kind: 'invalid_input', reason: 'wrong_number' }));
    for (const status of [[{ state: 'error', message: 'Une erreur est survenue' }], [{ state: 'info', message: 'Le numéro d\'expédition est invalide' }]]) {
      expect(() => parseMondialRelayTrackingResponse({ status }, PUBLIC_CREDENTIAL)).toThrow('incomplete tracking details');
    }
    expect(() => parseMondialRelayTrackingResponse(
      syntheticSuccessFixture('17185967'),
      PUBLIC_CREDENTIAL,
    )).toThrow('different shipment');

    try {
      parseMondialRelayTrackingResponse({
        status: [{ state: 'warn', message: 'PRIVATE PROVIDER QUERY ECHO' }],
      }, PUBLIC_CREDENTIAL);
      throw new Error('Expected no-result error');
    } catch (error) {
      expect(error).toMatchObject({
        name: 'NotFoundError',
        status: 404,
        message: 'Mondial Relay could not locate the shipment',
      });
      expect(String(error)).not.toContain('PRIVATE PROVIDER QUERY ECHO');
    }
  });

  it('names the network that has the parcel, and its number there, from the link on the newest scan', () => {
    const parse = (country: string, ...scans: Array<[date: string, wording: string, link?: string]>) => {
      const fixture = syntheticSuccessFixture();
      Object.assign(fixture.Expedition as Record<string, unknown>, { SuiviContextuel: scans[0]![1], DeliveryCountryParcel: country,
        Evenements: scans.map(([Date, Libelle, link]) => ({ Date, Libelle,
          InformationsPartenaire: link ? { CodePartenaire: '1234', UrlSuiviColisPartenaire: link } : null })) });
      return parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL);
    };
    const paack = `https://mydeliveries.paack.app/tracking?tracking_number=MR${OFFICIAL_PDF_SHIPMENT}&postal_code=${OFFICIAL_PAGE_POSTCODE}`;
    const hub: [string, string] = ['2026-08-28T05:21:00', 'Colis expédié depuis le site EXAMPLE TOWN'];
    const home = parse('FR', ['2026-08-28T12:41:00', 'Colis en route vers le point de livraison', paack], hub);
    expect(home).toMatchObject({ destination_country: 'FR', delivery_carrier: 'paack', delivery_tracking_number: `MR${OFFICIAL_PDF_SHIPMENT}` });
    // The link's postcode stays in the link.
    expect(JSON.stringify(home)).not.toContain(OFFICIAL_PAGE_POSTCODE);
    const hermes: [string, string, string] = ['2026-08-28T12:08:00', 'Colis en cours de traitement sur le site HERMES DE',
      'https://tracking.hermesworld.com/?TrackID=H1000000000000000000'];
    expect(parse('DE', hermes, hub)).toMatchObject({ delivery_carrier: 'hermes-de', delivery_tracking_number: 'H1000000000000000000' });
    // Hermes collected this one in Germany, and Mondial Relay delivers it.
    for (const collected of [parse('FR', hermes), parse('DE', ['2026-08-30T07:08:00', hub[1]], hermes)]) {
      expect(collected).not.toHaveProperty('delivery_carrier');
      expect(collected).not.toHaveProperty('delivery_tracking_number');
    }
    for (const link of ['https://partner.example/?tracking_number=MR10000000', 'MR10000000', 'https://mydeliveries.paack.app/tracking?tracking_number=']) {
      expect(parse('FR', [hub[0], hub[1], link])).not.toHaveProperty('delivery_carrier');
    }
  });

  it('produces every capability carrier.json declares', () => {
    const fixture = syntheticSuccessFixture();
    ((fixture.Expedition as Record<string, unknown>).Evenements as unknown[])
      .push({ Date: '2026-08-29T09:00:00', Libelle: 'Colis expédié depuis le site EXAMPLE TOWN' });
    const partnered = structuredClone(fixture);
    ((partnered.Expedition as Record<string, unknown>).Evenements as Record<string, unknown>[])[0]!.InformationsPartenaire = {
      UrlSuiviColisPartenaire: `https://mydeliveries.paack.app/tracking?tracking_number=MR${OFFICIAL_PDF_SHIPMENT}` };
    const result = parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL);
    expect(CAPABILITIES).toEqual(['history', 'location', 'eta', 'pickup_point', 'pickup_deadline', 'delivered_at', 'delivery_tracking_number', 'delivery_partner']);
    expect(parseMondialRelayTrackingResponse(partnered, PUBLIC_CREDENTIAL)).toMatchObject({ delivery_tracking_number: `MR${OFFICIAL_PDF_SHIPMENT}`, delivery_carrier: 'paack' });
    expect(result.pickup_point).toBeTruthy();
    expect(result.events?.length).toBeGreaterThan(0);
    expect(result.events?.at(-1)?.location).toBe('EXAMPLE TOWN');
    // Told until the parcel reaches its relay, where the reply can keep the day.
    expect(result.expected_delivery).toBeNull();
    const moving = structuredClone(fixture);
    Object.assign(moving.Expedition as Record<string, unknown>, { SuiviContextuel: 'En transit vers notre agence',
      Evenements: [{ Date: '2026-08-29T09:00:00', Libelle: 'Colis expédié depuis le site EXAMPLE TOWN' }] });
    expect(parseMondialRelayTrackingResponse(moving, PUBLIC_CREDENTIAL)).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-08-31' });
  });

  it('names the relay holding the parcel only while it waits there', () => {
    const relay = (Libelle: string, AdresseLigne1 = '', Ville = '') => ({ Numero: 1,
      Adresse: { Libelle, LibelleComplement: '', AdresseLigne1, AdresseLigne2: '', CodePostal: '00000', Ville, CodePays: 'FR' } });
    const parse = (headline: string, ...Evenements: unknown[]) => {
      const fixture = syntheticSuccessFixture();
      Object.assign(fixture.Expedition as Record<string, unknown>, { SuiviContextuel: headline, Evenements });
      return parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL);
    };
    const droppedOff = { Date: '2026-08-27T18:00:00', Libelle: 'Colis pris en charge en Locker',
      DetailPointRelais: relay('EXAMPLE DROP-OFF LOCKER', '2 EXAMPLE ROAD', 'EXAMPLE TOWN') };
    const countdown = { Date: '2026-08-30T08:00:00', Libelle: '5 jours restants pour retirer le colis en Locker' };
    const waiting = (detail: unknown) => parse('Colis disponible au Locker', { ...countdown, DetailPointRelais: detail }, droppedOff);
    expect(waiting(relay('EXAMPLE LOCKER', '1 EXAMPLE STREET', 'EXAMPLE CITY')).pickup_point)
      .toBe('EXAMPLE LOCKER\n1 EXAMPLE STREET\n00000 EXAMPLE CITY');
    // Without its street or town the relay keeps its name; without a name it is none.
    expect(waiting(relay('EXAMPLE LOCKER', '1 EXAMPLE STREET')).pickup_point).toBe('EXAMPLE LOCKER');
    expect(waiting(relay('', '1 EXAMPLE STREET', 'EXAMPLE CITY')).pickup_point).toBeUndefined();
    // The sender's drop-off relay, named before the parcel reached its pickup point, is not where it waits.
    expect(parse('Colis disponible au Locker', countdown, droppedOff).pickup_point).toBeUndefined();
    // The relay named on the arrival still counts once the countdown follows it.
    const arrived = { Date: '2026-08-29T10:00:00', Libelle: 'Colis disponible au Locker',
      DetailPointRelais: relay('EXAMPLE LOCKER', '1 EXAMPLE STREET', 'EXAMPLE CITY') };
    expect(parse('Colis disponible au Locker', countdown, arrived, droppedOff).pickup_point)
      .toBe('EXAMPLE LOCKER\n1 EXAMPLE STREET\n00000 EXAMPLE CITY');
    const collected = { Date: '2026-08-31T12:00:00', Libelle: 'Colis livré au destinataire',
      DetailPointRelais: relay('EXAMPLE LOCKER', '1 EXAMPLE STREET', 'EXAMPLE CITY') };
    expect(parse('Colis livré au destinataire', collected, countdown, droppedOff)).toMatchObject({ current_stage: 'delivered' });
    expect(parse('Colis livré au destinataire', collected, countdown, droppedOff).pickup_point).toBeUndefined();
  });

  it("reads the week of the relay holding the parcel, on the clock of its place", () => {
    const day = [['08:30', '12:30'], ['14:00', '19:00']];
    const parse = (change: (relay: Record<string, unknown>) => void = () => undefined) => {
      const fixture = syntheticSuccessFixture();
      const [event] = (fixture.Expedition as { Evenements: { DetailPointRelais: Record<string, unknown> }[] }).Evenements;
      change(event!.DetailPointRelais);
      return parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL);
    };
    expect(parse().pickup_hours).toEqual({ time_zone: 'Europe/Paris', read_at: expect.any(String) as string, week: [day, day, day, day, day, [['09:00', '18:00']], []] });
    const canary = parse((relay) => Object.assign(relay.Adresse as object, { CodePays: 'ES', CodePostal: '35001' }));
    expect(canary.pickup_hours).toMatchObject({ time_zone: 'Atlantic/Canary' });
    // A locker's day, from a minute past midnight to a minute before it; a day listed twice or not at all is unknown.
    const locker = parse((relay) => { relay.Horaires = [1, 2, 2].map((JourSemaine) => ({ HeureOuvertureAM: '00:01:00', HeureFermetureAM: '23:59:00', JourSemaine })); });
    expect(locker.pickup_hours?.week).toEqual([[['00:00', '24:00']], null, null, null, null, null, null]);
    for (const Horaires of [undefined, [], 'daily', [1, 2, 3, 4, 5, 6, 0].map((JourSemaine) => ({ JourSemaine }))]) {
      const result = parse((relay) => { relay.Horaires = Horaires; });
      expect(result.pickup_point, JSON.stringify(Horaires)).toContain('EXAMPLE RELAY');
      expect(result, JSON.stringify(Horaires)).not.toHaveProperty('pickup_hours');
    }
  });

  it('counts the last day to collect from the day its newest countdown was written', () => {
    const parse = (headline: string, ...scans: Array<[string, string]>) => {
      const fixture = syntheticSuccessFixture();
      Object.assign(fixture.Expedition as Record<string, unknown>, { SuiviContextuel: headline,
        Evenements: scans.map(([Date, Libelle]) => ({ Date, Libelle })) });
      return parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL).pickup_deadline;
    };
    const locker = (time: string, days: string): [string, string] => [time, `${days} pour retirer le colis en Locker`];
    // Two countdowns of one evening: the later one stands.
    expect(parse('Colis disponible au Locker', locker('2026-08-29T20:15:00', '5 jours restants'), locker('2026-08-29T20:00:00', '4 jours restants')))
      .toBe('2026-09-03');
    expect(parse('Colis disponible au Locker', locker('2026-08-29T20:15:00', '1 jour restant'))).toBe('2026-08-30');
    // A parcel sent on leaves its first countdown behind, and a collected one has none.
    expect(parse('Colis disponible au Locker', ['2026-08-31T09:00:00', 'Colis disponible au Locker'],
      ['2026-08-30T09:00:00', 'Colis en cours de livraison'], locker('2026-08-27T20:15:00', '5 jours restants'))).toBeUndefined();
    expect(parse('Colis livré au destinataire', ['2026-08-31T12:00:00', 'Colis livré au destinataire'], locker('2026-08-29T20:15:00', '5 jours restants')))
      .toBeUndefined();
  });

  it('places a scan at the logistics site its wording names, and nowhere else', () => {
    const located = (Libelle: string) => {
      const fixture = syntheticSuccessFixture();
      (fixture.Expedition as Record<string, unknown>).Evenements = [{ Date: '2026-08-29T09:00:00', Libelle }];
      return parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL).events?.[0];
    };
    expect(located('Prise en charge de votre colis sur notre site logistique de EXAMPLE TOWN.'))
      .toEqual({ time: '2026-08-29T09:00:00+02:00', location: 'EXAMPLE TOWN',
        description: 'Prise en charge de votre colis sur notre site logistique de EXAMPLE TOWN.', stage: 'in_transit' });
    expect(located('Colis en cours de traitement sur le site HUB de Example-Ville')?.location).toBe('HUB de Example-Ville');
    expect(located('Colis expédié depuis le site EXAMPLE TOWN')?.location).toBe('EXAMPLE TOWN');
    // A site the parcel heads for, the generic site, codes and other wording name no place.
    for (const wording of ['Colis expédié depuis le site logistique', 'Colis en cours de traitement sur le site logistique',
      'Colis expédié vers le site EXAMPLE TOWN', 'Colis en cours de traitement sur le site TEST_DEPOT',
      'Prise en charge de votre colis sur notre site logistique EXAMPLE TOWN',
      'Colis en route vers le point de livraison', 'Colis pris en charge en Locker']) {
      expect(located(wording)?.location).toBe('');
    }
    // Without a site name the carrier leaves "de ." behind, which is dropped.
    expect(located('Prise en charge de votre colis sur notre site logistique de .')).toMatchObject({
      location: '', description: 'Prise en charge de votre colis sur notre site logistique.', stage: 'in_transit' });
  });

  it('maps the wording it claims and leaves everything else to the sync', () => {
    for (const wording of ["Votre colis est retourné à l'expéditeur", "Colis en cours de retour vers l'expéditeur"]) {
      expect(classifyStatus(wording)).toEqual({ status: 'exception', stage: 'exception' });
    }
    expect(classifyStatus('Colis pris en charge en Point Relais'))
      .toEqual({ status: 'in_transit', stage: 'accepted' });
    expect(classifyStatus('Prise en charge de votre colis sur notre site logistique'))
      .toEqual({ status: 'in_transit', stage: 'in_transit' });
    expect(classifyStatus('Mise à jour de votre suivi'))
      .toEqual({ status: 'unknown', stage: 'in_transit' });
  });

  it('reads a returned merchant delivery as delivered and a replacement relay as movement', () => {
    expect(classifyStatus("Votre colis a été livré à l'enseigne."))
      .toEqual({ status: 'delivered', stage: 'delivered' });
    // A return's own number is addressed to the merchant: its receipt there is the delivery.
    const fixture = syntheticSuccessFixture();
    const expedition = fixture.Expedition as Record<string, unknown>;
    expedition.SuiviContextuel = "Votre colis a été livré à l'enseigne.";
    expedition.SuiviParEtapes = {};
    expedition.Evenements = [
      { Date: '2026-08-20T09:00:00', Libelle: 'Colis pris en charge en Point Relais' },
      { Date: '2026-08-21T09:00:00', Libelle: 'Colis expédié depuis le site EXAMPLE TOWN' },
    ];
    expect(parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    // On a parcel whose own history started a return, it is the parcel back with its sender.
    (expedition.Evenements as Record<string, string>[]).push({ Date: '2026-08-30T09:00:00', Libelle: "Colis en retour à l'expéditeur" });
    const back = parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'returned', expected_delivery: null });
    expect(back.delivered_at).toBeUndefined();
    // Until then the sites it passes are the way back, whatever movement the headline names.
    expedition.SuiviContextuel = 'En transit vers notre agence';
    (expedition.Evenements as Record<string, string>[]).push({ Date: '2026-08-31T09:00:00', Libelle: 'Colis expédié depuis le site EXAMPLE TOWN' });
    const going = parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL);
    expect(going).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(going.events!.map((event) => [event.stage, event.return_state])).toEqual([
      ['exception', 'under_way'], ['exception', 'under_way'], ['in_transit', undefined], ['accepted', undefined]]);
    // A delivery to the recipient ends the return.
    (expedition.Evenements as Record<string, string>[]).push({ Date: '2026-09-02T09:00:00', Libelle: 'Colis livré au destinataire' });
    expedition.SuiviContextuel = 'Colis livré au destinataire';
    expect(parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    // The parcel waits for the customer to choose another relay, then goes on to it. A search for the parcel is a problem too.
    for (const wording of ['Relais de substitution choisi', 'Redirection vers relais de substitution']) {
      expect(classifyStatus(wording)).toEqual({ status: 'in_transit', stage: 'in_transit' });
    }
    for (const wording of ['Sollicitation Client pour replace colis',
      'Une recherche est en cours concernant votre colis, nous reviendrons vers vous dès que possible avec des informations complémentaires.',
      'Une enquête est actuellement en cours.', 'Des investigations complémentaires sont en cours. Une réponse définitive vous sera apportée sous 20 jours.']) {
      expect(classifyStatus(wording), wording).toEqual({ status: 'exception', stage: 'exception' });
    }
  });

  it('reads the last leg of a home delivery as out for delivery where its milestone is dated', () => {
    const fixture = syntheticSuccessFixture();
    const expedition = fixture.Expedition as Record<string, unknown>;
    expedition.SuiviContextuel = 'Colis livré au destinataire';
    expedition.DeliveryCountryParcel = 'FR';
    expedition.Evenements = [
      { Date: '2026-08-28T09:00:00.5', Libelle: 'Colis expédié depuis le site EXAMPLE TOWN' },
      { Date: '2026-08-29T08:10:11.25', Libelle: 'Colis en route vers le point de livraison' },
      { Date: '2026-08-29T11:42:00', Libelle: 'Colis livré au destinataire' },
    ];
    expedition.SuiviParEtapes = {
      3: { Numero: 3, Libelle: "Colis sur l'agence de livraison", Evenement: { Date: '2026-08-28T09:00:00.5' } },
      4: { Numero: 4, Libelle: 'Colis en cours de livraison', Evenement: { Date: '2026-08-29T08:10:11.250' } },
      5: { Numero: 5, Libelle: 'Colis livré au destinataire', Evenement: { Date: '2026-08-29T11:42:00' } },
    };
    const result = parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL);
    expect(result.events?.map((event) => event.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit']);
    expect(result).toMatchObject({
      status: 'delivered', delivered_at: '2026-08-29T11:42:00+02:00', destination_country: 'FR', expected_delivery: null,
    });

    // A relay delivery dates its fourth milestone at the parcel's arrival there.
    (expedition.SuiviParEtapes as Record<string, Record<string, unknown>>)[4]!.Libelle = 'Colis disponible au point de retrait';
    expedition.SuiviContextuel = 'Colis en route vers le point de livraison';
    expedition.DeliveryCountryParcel = 'Belgique';
    expedition.Evenements = (expedition.Evenements as unknown[]).slice(0, 2);
    const relay = parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL);
    expect(relay.events?.map((event) => event.stage)).toEqual(['in_transit', 'in_transit']);
    expect(relay).toMatchObject({ status: 'in_transit' });
    expect(relay).not.toHaveProperty('delivered_at');
    expect(relay).not.toHaveProperty('destination_country');
  });

  it('restages only the last-leg scan its out-for-delivery milestone is dated at', () => {
    const fixture = syntheticSuccessFixture();
    const expedition = fixture.Expedition as Record<string, unknown>;
    expedition.SuiviContextuel = 'Colis livré au destinataire';
    const stages = (events: Array<{ Date: string; Libelle: string }>, milestone: string) => {
      expedition.Evenements = events;
      expedition.SuiviParEtapes = {
        4: { Numero: 4, Libelle: 'Colis en cours de livraison', Evenement: { Date: milestone } },
        5: { Numero: 5, Libelle: 'Colis livré au destinataire', Evenement: { Date: '2026-08-29T11:42:00' } },
      };
      return parseMondialRelayTrackingResponse(fixture, PUBLIC_CREDENTIAL).events
        ?.map((event) => [event.description, event.stage]);
    };

    // Another scan in the same second stays movement.
    expect(stages([
      { Date: '2026-08-29T08:10:11', Libelle: 'Colis expédié depuis le site EXAMPLE TOWN' },
      { Date: '2026-08-29T08:10:11', Libelle: 'Colis en route vers le point de livraison' },
      { Date: '2026-08-29T11:42:00', Libelle: 'Colis livré au destinataire' },
    ], '2026-08-29T08:10:11')).toEqual([
      ['Colis livré au destinataire', 'delivered'],
      ['Colis en route vers le point de livraison', 'out_for_delivery'],
      ['Colis expédié depuis le site EXAMPLE TOWN', 'in_transit'],
    ]);
    expect(stages([
      { Date: '2026-08-29T08:10:11', Libelle: 'Colis expédié depuis le site EXAMPLE TOWN' },
    ], '2026-08-29T08:10:11')).toEqual([['Colis expédié depuis le site EXAMPLE TOWN', 'in_transit']]);

    // After a failed attempt, only the leg the milestone is dated at reads out for delivery.
    expect(stages([
      { Date: '2026-08-28T08:00:00', Libelle: 'Colis en route vers le point de livraison' },
      { Date: '2026-08-28T15:00:00', Libelle: 'Échec de livraison' },
      { Date: '2026-08-29T08:10:11', Libelle: 'Colis en route vers le point de livraison' },
      { Date: '2026-08-29T11:42:00', Libelle: 'Colis livré au destinataire' },
    ], '2026-08-29T08:10:11')?.map(([, stage]) => stage)).toEqual(['delivered', 'out_for_delivery', 'failed_attempt', 'in_transit']);
  });

  it('restores the leading zeroes of a shipment echoed as a JSON number', () => {
    const fixture = syntheticSuccessFixture();
    (fixture.Expedition as Record<string, unknown>).Numero = 1234567;
    expect(parseMondialRelayTrackingResponse(fixture, '01234567', OFFICIAL_PAGE_POSTCODE))
      .toMatchObject({ status: 'out_for_delivery' });
    (fixture.Expedition as Record<string, unknown>).Numero = '1234567';
    expect(() => parseMondialRelayTrackingResponse(fixture, '01234567', OFFICIAL_PAGE_POSTCODE))
      .toThrow('invalid shipment number');
    (fixture.Expedition as Record<string, unknown>).Numero = 1234568;
    expect(() => parseMondialRelayTrackingResponse(fixture, '01234567', OFFICIAL_PAGE_POSTCODE))
      .toThrow('different shipment');
  });

  it('reads the locker countdown as ready for pickup and the site scans as movement', () => {
    expect(classifyStatus('5 jours restants pour retirer le colis en Locker'))
      .toEqual({ status: 'out_for_delivery', stage: 'ready_for_pickup' });
    expect(classifyStatus('1 jour restant pour retirer le colis en Locker'))
      .toEqual({ status: 'out_for_delivery', stage: 'ready_for_pickup' });
    for (const wording of ['Colis disponible au Locker', 'Colis disponible au point de retrait']) {
      expect(classifyStatus(wording)).toEqual({ status: 'out_for_delivery', stage: 'ready_for_pickup' });
    }
    for (const wording of [
      'Colis expédié depuis le site logistique', 'Colis en cours de traitement sur le site logistique',
      'Colis en route vers le point de livraison',
    ]) expect(classifyStatus(wording)).toEqual({ status: 'in_transit', stage: 'in_transit' });
    expect(classifyStatus("Colis en préparation chez l'expéditeur"))
      .toEqual({ status: 'pending', stage: 'registered' });
  });
});

describe('Mondial Relay web session', () => {
  it('goes straight to TRAWL without a direct attempt', async () => {
    const bootstrap = {
      tier: 3,
      statusCode: 200,
      url: TRACKING_PAGE,
      html: VUE_PAGE,
      body: numericByteObject(tokenPage()),
    };
    const tracked = {
      tier: 2,
      statusCode: 200,
      url: apiUrl(),
      html: `<html><body><pre>${escapeHtml(
        JSON.stringify(syntheticSuccessFixture()),
      )}</pre></body></html>`,
    };
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify(bootstrap), {
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify(tracked), {
        headers: { 'Content-Type': 'application/json' },
      }));

    await expect(new MondialRelayTracker({
      timeoutMs: 2_000,
      directTimeoutMs: 1_000,
      trawl: new TrawlClient('http://trawl.internal:8191/v1'),
    }).fetch(PUBLIC_CREDENTIAL)).resolves.toMatchObject({
      status: 'out_for_delivery',
      tracking_url: mondialRelayTrackingUrl(PUBLIC_CREDENTIAL),
      tracking_source: 'browser-session-response',
    });

    // Both requests go to TRAWL; nothing hits Mondial Relay directly.
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const call of fetcher.mock.calls) {
      expect(String(call[0])).toBe('http://trawl.internal:8191/scrape');
    }
    const bootstrapRequest = JSON.parse(String(fetcher.mock.calls[0]![1]?.body));
    expect(bootstrapRequest).toEqual({
      url: TRACKING_PAGE,
      skipHttp: true,
      maxTier: 3,
      maxTimeout: expect.any(Number),
      responseBody: 'raw',
    });
    const trackingRequest = JSON.parse(String(fetcher.mock.calls[1]![1]?.body));
    expect(trackingRequest).toMatchObject({
      url: apiUrl(),
      skipHttp: true,
      maxTier: 3,
      headers: {
        Accept: 'application/json, text/plain, */*',
        Referer: TRACKING_PAGE,
        RequestVerificationToken: TEST_TOKEN,
      },
    });
    // Both requests share the 2 s lookup budget: each is given what is left of it.
    expect(bootstrapRequest.maxTimeout).toBeLessThanOrEqual(2_000);
    expect(trackingRequest.maxTimeout).toBeGreaterThan(0);
    expect(trackingRequest.maxTimeout).toBeLessThanOrEqual(bootstrapRequest.maxTimeout);
  });

  it('asks the website with a Portuguese postcode in the form it holds, 1234-567', async () => {
    const reply = (payload: unknown) => new Response(JSON.stringify(payload), { headers: { 'Content-Type': 'application/json' } });
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply({ tier: 3, statusCode: 200, url: TRACKING_PAGE, html: VUE_PAGE, body: numericByteObject(tokenPage()) }))
      .mockResolvedValueOnce(reply({
        tier: 3, statusCode: 200, url: apiUrl(OFFICIAL_PDF_SHIPMENT, '1000-001'), html: VUE_PAGE,
        body: numericByteObject(JSON.stringify(syntheticSuccessFixture())),
      }));
    const tracker = adapter({ trawl: new TrawlClient('http://trawl.internal:8191'), browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(tracker.track({ number: OFFICIAL_PDF_SHIPMENT, postcode: '1000 001', postcodeCountry: 'PT' }, { budgetMs: 2_000 }))
      .resolves.toMatchObject({ tracking_source: 'browser-session-response' });
    expect(JSON.parse(String(fetcher.mock.calls[1]![1]?.body)).url).toBe(apiUrl(OFFICIAL_PDF_SHIPMENT, '1000-001'));
  });

  it("asks the website with the shop's brand from the parcel's link in place of a postcode, and never the app", async () => {
    const reply = (payload: unknown) => new Response(JSON.stringify(payload), { headers: { 'Content-Type': 'application/json' } });
    const page = () => reply({ tier: 2, statusCode: 200, url: TRACKING_PAGE, html: VUE_PAGE, body: numericByteObject(tokenPage()) });
    const branded = (brand: string) => apiUrl(OFFICIAL_PDF_SHIPMENT, '').replace('brand=', `brand=${brand}`);
    const found = (url: string) => reply({ tier: 2, statusCode: 200, url, html: VUE_PAGE, body: numericByteObject(JSON.stringify(syntheticSuccessFixture())) });
    const link = `https://www.mondialrelay.com/en-gb/parcel-tracking/?country=FR&ens=ZZEXAMPL&exp=${OFFICIAL_PDF_SHIPMENT}&language=EN`;
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page()).mockResolvedValueOnce(found(branded('ZZ')));
    const environment = { trawl: new TrawlClient('http://trawl.internal:8191'), browserExecutablePath: null, env: { MONDIAL_RELAY_REFRESH_TOKEN: 'test' }, recorder: NOOP_RECORDER };
    const result = await adapter(environment).track({ number: OFFICIAL_PDF_SHIPMENT, trackingUrl: link }, { budgetMs: 2_000 });
    expect(result).toMatchObject({ tracking_source: 'browser-session-response', tracking_url: mondialRelayTrackingUrl(OFFICIAL_PDF_SHIPMENT, OFFICIAL_PAGE_POSTCODE) });
    expect(JSON.stringify(result)).not.toContain('ZZ');
    expect(fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).url)).toEqual([TRACKING_PAGE, branded('ZZ')]);

    // An answer about another shop's shipment is not the parcel's.
    fetcher.mockReset().mockResolvedValueOnce(page()).mockResolvedValueOnce(found(branded('YY')));
    await expect(adapter(environment).track({ number: OFFICIAL_PDF_SHIPMENT, trackingUrl: link }, { budgetMs: 2_000 }))
      .rejects.toMatchObject({ kind: 'schema' });

    // A link that names no brand, or another shipment, leaves the postcode to ask for; so does the app without a browser.
    fetcher.mockReset().mockRejectedValue(new Error('must not fetch'));
    for (const trackingUrl of [link.replace('ens=ZZEXAMPL', 'ens='), link.replace(OFFICIAL_PDF_SHIPMENT, '00000000'), `https://example.invalid/?exp=${OFFICIAL_PDF_SHIPMENT}&ens=ZZEXAMPL`]) {
      await expect(adapter(environment).track({ number: OFFICIAL_PDF_SHIPMENT, trackingUrl }, { budgetMs: 2_000 })).rejects.toMatchObject({ kind: 'input_required' });
    }
    await expect(adapter({ ...environment, trawl: null }).track({ number: OFFICIAL_PDF_SHIPMENT, trackingUrl: link }, { budgetMs: 2_000 }))
      .rejects.toMatchObject({ kind: 'input_required' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('keeps a postcode given beside the brand for the app, and one it cannot use for nothing', () => {
    expect(normalizeMondialRelayCredential('12345678', '75001', '', 'ZZ')).toEqual({ shipment: '12345678', postcode: '75001', brand: 'ZZ' });
    expect(normalizeMondialRelayCredential('12345678', '1000001', '', 'ZZ')).toEqual({ shipment: '12345678', postcode: '1000-001', brand: 'ZZ' });
    for (const [postcode, country] of [['', ''], ['1000', 'PT'], ['?', '']] as const) {
      expect(normalizeMondialRelayCredential('12345678', postcode, country, 'ZZ')).toEqual({ shipment: '12345678', postcode: '', brand: 'ZZ' });
    }
    // The longer forms carry the brand themselves.
    expect(normalizeMondialRelayCredential('1212345678', '', '', 'ZZ')).toEqual({ shipment: '1212345678', postcode: '', canonicalShipment: '12345678' });
  });

  it.each(TRAWL_RELEASES)('reads the request token and the reply from the bytes TRAWL %s received, not the drawn page', async release => {
    const fetcher = vi.fn<typeof fetch>()
      .mockImplementationOnce(async (_url, init) => trawlReply(release, init, { url: TRACKING_PAGE, html: VUE_PAGE, body: tokenPage() }))
      .mockImplementationOnce(async (_url, init) => trawlReply(release, init, { url: apiUrl(), html: '<html><body>Drawn page</body></html>',
        body: JSON.stringify(syntheticSuccessFixture()) }));
    await expect(new MondialRelayTracker({ fetcher, trawl: new TrawlClient('http://trawl.internal:8191') }).fetch(PUBLIC_CREDENTIAL))
      .resolves.toMatchObject({ status: 'out_for_delivery', tracking_source: 'browser-session-response' });
    const tracked = JSON.parse(String(fetcher.mock.calls[1]![1]!.body)) as { headers: Record<string, string> };
    expect(tracked.headers.RequestVerificationToken).toBe(TEST_TOKEN);
  });

  it.each(['numeric-object', 'buffer'] as const)('uses TRAWL %s bodies for the token/API sequence', async (format) => {
    const bootstrap = {
      tier: 3,
      statusCode: 200,
      url: TRACKING_PAGE,
      html: VUE_PAGE,
      body: format === 'buffer' ? Buffer.from(tokenPage()).toJSON() : numericByteObject(tokenPage()),
    };
    const tracked = {
      tier: 2,
      statusCode: 200,
      url: apiUrl(),
      ...(format === 'buffer' ? { body: Buffer.from(JSON.stringify(syntheticSuccessFixture())).toJSON() } : {}),
      html: `<html><body><pre>${escapeHtml(
        JSON.stringify(syntheticSuccessFixture()),
      )}</pre></body></html>`,
    };
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify(bootstrap), {
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify(tracked), {
        headers: { 'Content-Type': 'application/json' },
      }));

    await expect(new MondialRelayTracker({
      timeoutMs: 2_000,
      directTimeoutMs: 1_000,
      trawl: new TrawlClient('http://trawl.internal:8191/v1'),
    }).fetch(PUBLIC_CREDENTIAL)).resolves.toMatchObject({
      status: 'out_for_delivery',
      tracking_source: 'browser-session-response',
    });

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(String(fetcher.mock.calls[0]![0])).toBe('http://trawl.internal:8191/scrape');
    expect(String(fetcher.mock.calls[1]![0])).toBe('http://trawl.internal:8191/scrape');
    const bootstrapRequest = JSON.parse(String(fetcher.mock.calls[0]![1]?.body));
    expect(bootstrapRequest).toEqual({
      url: TRACKING_PAGE,
      skipHttp: true,
      maxTier: 3,
      maxTimeout: expect.any(Number),
      responseBody: 'raw',
    });
    const trackingRequest = JSON.parse(String(fetcher.mock.calls[1]![1]?.body));
    expect(trackingRequest).toMatchObject({
      url: apiUrl(),
      skipHttp: true,
      maxTier: 3,
      headers: {
        Accept: 'application/json, text/plain, */*',
        Referer: TRACKING_PAGE,
        RequestVerificationToken: TEST_TOKEN,
      },
    });
    // Both requests share the 2 s lookup budget: each is given what is left of it.
    expect(bootstrapRequest.maxTimeout).toBeLessThanOrEqual(2_000);
    expect(trackingRequest.maxTimeout).toBeGreaterThan(0);
    expect(trackingRequest.maxTimeout).toBeLessThanOrEqual(bootstrapRequest.maxTimeout);
  });

  it('fails closed when no browser session exists or TRAWL changes shipment', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('must not fetch directly'));
    await expect(new MondialRelayTracker({
      timeoutMs: 2_000,
      directTimeoutMs: 1_000,
      trawl: null,
    }).fetch(PUBLIC_CREDENTIAL)).rejects.toThrow('configure FLARESOLVERR_URL');
    expect(fetcher).not.toHaveBeenCalled();

    fetcher
      .mockResolvedValueOnce(new Response(JSON.stringify({
        tier: 3,
        statusCode: 200,
        url: TRACKING_PAGE,
        html: VUE_PAGE,
        body: numericByteObject(tokenPage()),
      })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        tier: 3,
        statusCode: 200,
        url: apiUrl('17185967'),
        html: VUE_PAGE,
        body: numericByteObject(JSON.stringify(syntheticSuccessFixture('17185967'))),
      })));
    await expect(new MondialRelayTracker({
      timeoutMs: 2_000,
      directTimeoutMs: 1_000,
      trawl: new TrawlClient('http://trawl.internal:8191/scrape'),
    }).fetch(PUBLIC_CREDENTIAL)).rejects.toThrow('different shipment');
  });

  it('answers a cancelled lookup at once, queued or in flight, and leaves the next one alone', async () => {
    const reply = (payload: unknown) => new Response(JSON.stringify(payload), {
      headers: { 'Content-Type': 'application/json' },
    });
    const bootstrap = () => reply({
      tier: 3, statusCode: 200, url: TRACKING_PAGE, html: VUE_PAGE, body: numericByteObject(tokenPage()),
    });
    let reached!: () => void;
    const apiRequest = new Promise<void>((resolve) => { reached = resolve; });
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(bootstrap())
      .mockImplementationOnce((_url, init) => new Promise<Response>((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
        reached();
      }))
      .mockResolvedValueOnce(reply({
        tier: 3, statusCode: 200, url: apiUrl(), html: VUE_PAGE,
        body: numericByteObject(JSON.stringify(syntheticSuccessFixture())),
      }));
    const tracker = new MondialRelayTracker({ trawl: new TrawlClient('http://trawl.internal:8191/scrape') });
    const inFlight = new AbortController();
    const queued = new AbortController();
    const stopped = new Error('caller stopped');
    const cancelled = new Error('caller cancelled');

    const first = tracker.fetch(PUBLIC_CREDENTIAL, '', { signal: inFlight.signal });
    const second = tracker.fetch(PUBLIC_CREDENTIAL, '', { signal: queued.signal });
    const third = tracker.fetch(PUBLIC_CREDENTIAL);
    await apiRequest;

    queued.abort(cancelled);
    await expect(second).rejects.toBe(cancelled);
    expect(fetcher).toHaveBeenCalledTimes(2);

    inFlight.abort(stopped);
    await expect(first).rejects.toBe(stopped);
    expect(fetcher.mock.calls[1]![1]?.signal?.aborted).toBe(true);

    // The cancelled turn passes without a request; the next lookup is served on the page's token.
    await expect(third).resolves.toMatchObject({ status: 'out_for_delivery' });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('keeps the page\'s token for the next lookups, and loads the page again once the website refuses it or it is old', async () => {
    const reply = (payload: unknown) => new Response(JSON.stringify(payload), { headers: { 'Content-Type': 'application/json' } });
    const page = () => reply({ tier: 2, statusCode: 200, url: TRACKING_PAGE, html: VUE_PAGE, body: numericByteObject(tokenPage()) });
    const found = () => reply({ tier: 2, statusCode: 200, url: apiUrl(), html: VUE_PAGE, body: numericByteObject(JSON.stringify(syntheticSuccessFixture())) });
    const refused = () => reply({ tier: 2, statusCode: 400, url: apiUrl(), html: '' });
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(page()).mockResolvedValueOnce(found())
      .mockResolvedValueOnce(found())
      .mockResolvedValueOnce(refused()).mockResolvedValueOnce(page()).mockResolvedValueOnce(found())
      .mockResolvedValueOnce(page()).mockResolvedValueOnce(found());
    let now = Date.UTC(2026, 10, 24, 12);
    const tracker = new MondialRelayTracker({ trawl: new TrawlClient('http://trawl.internal:8191/scrape'), now: () => now });
    const urls = () => fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).url as string);

    await expect(tracker.fetch(PUBLIC_CREDENTIAL)).resolves.toMatchObject({ status: 'out_for_delivery' });
    now += 60_000;
    await expect(tracker.fetch(PUBLIC_CREDENTIAL)).resolves.toMatchObject({ status: 'out_for_delivery' });
    expect(urls()).toEqual([TRACKING_PAGE, apiUrl(), apiUrl()]);
    expect(JSON.parse(String(fetcher.mock.calls[2]![1]?.body)).headers.RequestVerificationToken).toBe(TEST_TOKEN);

    // The website refuses the kept token: the page is loaded again within the same lookup.
    await expect(tracker.fetch(PUBLIC_CREDENTIAL)).resolves.toMatchObject({ status: 'out_for_delivery' });
    expect(urls().slice(3)).toEqual([apiUrl(), TRACKING_PAGE, apiUrl()]);

    // Half an hour on, the page is loaded first.
    now += 30 * 60_000;
    await expect(tracker.fetch(PUBLIC_CREDENTIAL)).resolves.toMatchObject({ status: 'out_for_delivery' });
    expect(urls().slice(6)).toEqual([TRACKING_PAGE, apiUrl()]);
  });
});


describe('documented Mondial Relay 26-digit label barcode', () => {
  const barcode = '12123999999999999999999987';
  it('keeps carrier acceptance distinct from electronic registration and hub scans', () => {
    const result = parseMondialRelayTrackingResponse({ Expedition: {
      Numero: '12399999',
      SuiviContextuel: 'Prise en charge de votre colis sur notre site logistique TEST_DEPOT',
      Evenements: [
        { Date: '2026-01-03T10:00:00', Libelle: 'Prise en charge de votre colis sur notre site logistique TEST_DEPOT' },
        { Date: '2026-01-02T10:00:00', Libelle: 'Colis pris en charge en Locker' },
        { Date: '2026-01-01T10:00:00', Libelle: "Colis en cours de préparation par l'expéditeur" },
      ],
    } }, barcode);
    expect(result.status).toBe('in_transit');
    expect(result.events?.map((event) => event.stage)).toEqual(['in_transit', 'accepted', 'registered']);
  });
  it('uses the public alias without deriving a postcode from routing digits', () => {
    expect(normalizeMondialRelayCredential(barcode)).toEqual({ shipment: '121239999999', postcode: '', canonicalShipment: '12399999', barcode: true });
    expect(mondialRelayTrackingUrl(barcode)).toBe(`${TRACKING_PAGE}?numeroExpedition=121239999999`);
    expect(() => normalizeMondialRelayCredential(barcode.slice(0, -1) + '5')).toThrow('Invalid Mondial Relay barcode');
    expect(() => normalizeMondialRelayCredential(barcode.slice(0, 14) + '1' + barcode.slice(15))).toThrow('Invalid Mondial Relay barcode');
    expect(() => normalizeMondialRelayCredential(barcode.slice(0, -1) + '5')).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });
  it('requires returned shipment identity to match the documented embedded number', () => {
    expect(parseMondialRelayTrackingResponse(syntheticSuccessFixture('12399999'), barcode)).toMatchObject({ status: 'out_for_delivery' });
    expect(() => parseMondialRelayTrackingResponse(syntheticSuccessFixture('99999980'), barcode)).toThrow('different shipment');
  });
  it('fetches the public alias and accepts only its canonical shipment', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({
        tier: 3,
        statusCode: 200,
        url: TRACKING_PAGE,
        html: VUE_PAGE,
        body: numericByteObject(tokenPage()),
      }), { headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        tier: 3,
        statusCode: 200,
        url: apiUrl('121239999999', ''),
        html: VUE_PAGE,
        body: numericByteObject(JSON.stringify(syntheticSuccessFixture('12399999'))),
      }), { headers: { 'Content-Type': 'application/json' } }))
      // InPost's hub, asked for a parcel waiting at its relay: its failure leaves the website's answer.
      .mockRejectedValueOnce(new Error('offline'));
    const result = await new MondialRelayTracker({
      trawl: new TrawlClient('http://trawl.internal:8191/scrape'),
    }).fetch(barcode);
    expect(String(fetcher.mock.calls[1]![0])).toBe('http://trawl.internal:8191/scrape');
    expect(String(fetcher.mock.calls[2]![0])).toBe(`https://inposteasy.com/api/tracking/${barcode.slice(0, 12)}?language=en`);
    expect(JSON.parse(String(fetcher.mock.calls[1]![1]?.body))).toMatchObject({
      url: apiUrl('121239999999', ''),
    });
    expect(result.tracking_url).toBe(`${TRACKING_PAGE}?numeroExpedition=121239999999`);
  });
});
