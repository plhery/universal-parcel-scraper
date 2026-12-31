import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import vocabulary from '../../data/scan-templates.json' with { type: 'json' };
import { CARRIER_BOUND_WORDINGS, SCAN_TEMPLATE_KEYS, SHARED_SCAN_TEMPLATES, SITE_SCAN_TEMPLATES, STAGED_SCAN_TEMPLATES } from '../../generated/scanTemplates.js';
import { plainWords, scanWords } from '../result/plainWords.js';
import { normalizeStatusWording } from './statusMap.js';
import { scanTemplate, sharedWording } from './templates.js';

const root = path.resolve(import.meta.dirname, '../..');
const templates: Record<string, { stage: string | null; text: Record<string, string> }> = vocabulary.templates;

describe('scan templates', () => {
  it('gives every template its text in each language the app shows, and one template each text', () => {
    expect(vocabulary.languages).toEqual(['en', 'de', 'fr', 'it', 'es', 'pt', 'pt-br', 'pl', 'ru', 'zh', 'uk']);
    for (const language of vocabulary.languages) {
      const texts = Object.values(templates).map((template) => template.text[language]);
      expect(texts.every((text) => typeof text === 'string' && text.length > 0 && text === text.trim()), language).toBe(true);
      expect(new Set(texts).size, language).toBe(texts.length);
    }
  });

  it('keys wording in the form the app looks it up in', () => {
    for (const keys of Object.values(SCAN_TEMPLATE_KEYS)) {
      for (const wording of Object.keys(keys.wordings ?? {})) expect(normalizeStatusWording(wording)).toBe(wording);
    }
    for (const wording of [SHARED_SCAN_TEMPLATES, STAGED_SCAN_TEMPLATES].flatMap(Object.keys)) expect(sharedWording(wording)).toBe(wording);
  });

  it('names only templates the vocabulary holds', () => {
    const named = readdirSync(path.join(root, 'carriers')).flatMap((carrier) => {
      const file = path.join(root, 'carriers', carrier, 'statuses.json');
      if (!existsSync(file)) return [];
      const { entries } = JSON.parse(readFileSync(file, 'utf8')) as { entries: { template?: string }[] };
      return entries.flatMap((entry) => (entry.template ? [entry.template] : []));
    });
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((id) => !Object.hasOwn(templates, id))).toEqual([]);
  });

  it('reads a scan by its wording, apart from case and spacing', () => {
    expect(scanTemplate('js-express', { description: '  Item has been  COLLECTED ' }))
      .toEqual({ id: 'picked_up', language: 'en' });
    expect(scanTemplate('dhl', { description: 'Die Sendung wurde erfolgreich zugestellt.' }))
      .toEqual({ id: 'delivered', language: 'de' });
    expect(scanTemplate('zto-international', { providerCode: '16', description: 'Received on the recipient\'s behalf' }))
      .toEqual({ id: 'received_for_recipient', language: 'en' });
  });

  it('reads a wording as results show it, without its links, its brackets around names and its jargon', () => {
    const shown = (carrier: string, wording: string) => scanTemplate(carrier, { description: plainWords(wording) });
    expect(shown('dhl', 'The recipient was not present. Please find more information here.')).toEqual({ id: 'recipient_absent', language: 'en' });
    expect(shown('topyou', 'Delivery, Your order has arrived at 【Example Center】')).toEqual({ id: 'arrived_facility', language: 'en' });
    expect(scanTemplate('wochi-international', { description: scanWords('清关完成/Customs clearance completed', 'in_transit') }))
      .toEqual({ id: 'customs_cleared', language: 'en' });
    expect(scanTemplate('hywl', { description: scanWords('Arrival at Transit Hub [Example Town]', 'in_transit', 'Example Town') }))
      .toEqual({ id: 'arrived_facility', language: 'en' });
    for (const carrier of Object.keys(SCAN_TEMPLATE_KEYS)) {
      const file = path.join(root, 'carriers', carrier, 'statuses.json');
      const { entries } = JSON.parse(readFileSync(file, 'utf8')) as { entries: { code?: string; wording?: string; template?: string; stage?: string }[] };
      for (const { code, wording, template, stage } of entries) {
        if (!template || !wording || /[…{]/.test(wording)) continue;
        const scan = { ...(code === undefined ? {} : { providerCode: code }), description: wording };
        const place = /\[(<[^>]+>)\]$/.exec(wording)?.[1];
        expect(scanTemplate(carrier, { ...scan, description: scanWords(wording, stage, place) })?.id, `${carrier}: ${wording}`)
          .toBe(scanTemplate(carrier, scan)?.id);
      }
    }
  });

  it('reads the Hualei platform\'s own Chinese rows on a tenant that records them, and Chunghwa Post\'s padded posting', () => {
    expect(scanTemplate('dhlink', { description: '货物电子信息已经收到' })).toEqual({ id: 'shipment_info_received', language: 'zh' });
    expect(scanTemplate('mayiyinfu', { providerCode: 'ARRIVAL', description: '已入库,到达收货点' }))
      .toEqual({ id: 'received_by_carrier', language: 'zh' });
    expect(scanTemplate('ed-post', { providerCode: 'SHIPMENT', description: 'Departed the operations centre' }))
      .toEqual({ id: 'departed_facility', language: 'en' });
    expect(scanTemplate('chunghwa-post', { description: '　交寄郵件　' })).toEqual({ id: 'received_by_carrier', language: 'zh-Hant' });
  });

  it('reads the routine English, Spanish and Portuguese scans that readers of other languages see most', () => {
    expect(scanTemplate('xyl-ships', { description: 'Leaving transportation partner department, sent to the transit hub' }))
      .toEqual({ id: 'to_next_facility', language: 'en' });
    expect(scanTemplate('dpd-de', { description: 'Order information has been transmitted to DPD.' }))
      .toEqual({ id: 'shipment_info_received', language: 'en' });
    expect(scanTemplate('ctt-express', { providerCode: '1500', description: 'En reparto' })).toEqual({ id: 'out_for_delivery', language: 'es' });
    expect(scanTemplate('correios-br', { providerCode: 'RO/01', description: 'Objeto em transferência - por favor aguarde' }))
      .toEqual({ id: 'on_the_way', language: 'pt' });
  });

  it('reads the origin hubs\' receipts and departures and the Spanish and Romanian scans that follow them', () => {
    expect(scanTemplate('wanbexpress', { providerCode: 'OriginalWarehouseDeparture', description: 'Parcel departure in Shenzhen Sorting Centre.' }))
      .toEqual({ id: 'departed_sorting_center', language: 'en' });
    expect(scanTemplate('shouwu', { description: 'International flight has departed' })).toEqual({ id: 'flight_departed', language: 'en' });
    expect(scanTemplate('seur', {
      providerCode: 'SX001',
      description: 'EL ENVÍO HA SIDO RECEPCIONADO EN LAS INSTALACIONES DE ORIGEN DE SEUR. COMIENZA EL TRÁNSITO A DESTINO',
    })).toEqual({ id: 'received_by_carrier', language: 'es' });
    expect(scanTemplate('posta-romana', { description: 'In transport' })).toEqual({ id: 'on_the_way', language: 'ro' });
  });

  it('reads ORLEN Paczka\'s hand-over abroad, which only the Vinted app follows, apart from the pickup its code also says', () => {
    expect(scanTemplate('orlen-paczka', { providerCode: '690',
      description: 'Paczka przekazana do przewoźnika w innym kraju. Dalszą drogę możesz śledzić w aplikacji Vinted' }))
      .toEqual({ id: 'handed_over_vinted_app', language: 'pl' });
    expect(scanTemplate('orlen-paczka', { providerCode: '690', description: 'Twoja paczka czeka na odbiór w punkcie' })?.id)
      .not.toBe('handed_over_vinted_app');
  });

  it('reads the last scans of a parcel, which say how it was delivered or why it was not', () => {
    for (const [carrier, description, id, language] of [
      ['dhl', 'Die Sendung wurde in das Zustellfahrzeug geladen. Die Zustellung erfolgt voraussichtlich heute.', 'out_for_delivery_today', 'de'],
      ['dpd-fr', 'Votre colis est disponible en relais Pickup, nous en avons informé le destinataire par SMS/e-mail', 'ready_at_shop', 'fr'],
      // Mondial Relay's first scan at the point, not a reminder.
      ['mondial-relay', '5 jours restants pour retirer le colis en Point Relais', 'ready_at_shop', 'fr'],
      ['mondial-relay', '5 jours restants pour retirer le colis en Locker', 'ready_at_locker', 'fr'],
      ['dpd-fr', 'Le destinataire est relancé par SMS quant à la disponibilité de son colis dans le relais PIckup', 'pickup_reminder', 'fr'],
      ['js-express', '【Example Hub】Delivered', 'delivered', 'en'],
    ] as const) expect(scanTemplate(carrier, { description }), description).toEqual({ id, language });
  });

  it('tells a problem with the delivery from one on the way, unless the scan gives its reason', () => {
    const told = (carrier: string, description: string, providerCode?: string) => scanTemplate(carrier, { description, ...(providerCode ? { providerCode } : {}) })?.id;
    expect(told('ctt-express', 'Incidencia en el reparto', '1600')).toBe('delivery_problem');
    expect(told('js-express', 'Incidencia en el reparto', 'DDE')).toBe('delivery_problem');
    expect(told('evri', 'Delivery Exception')).toBe('delivery_problem');
    expect(told('ctt-express', 'Incidencia en el reparto: Dirección incorrecta', '1600')).toBe('address_incomplete');
    // China Post's web preview says so of a delivery that failed.
    expect(told('china-post', '派送异常')).toBe('delivery_failed');
  });

  it('reads a sentence that names its site in 【】 at any site and with any line that copies it, and says how it was received where it can', () => {
    for (const [carrier, description, id, language] of [
      ['four-px', '【Example Hub】Arrived.', 'arrived_facility', 'en'],
      ['whatsship', '【Example DS】 Dispatch task assigned to DA.', 'driver_assigned', 'en'],
      ['techlink', '【Example Hub】Parcel shipped to【Example DS】.', 'to_next_facility', 'en'],
      ['bestfulfill', '【Example City】【Example DS】Tu envío ha llegado a【Example Hub】', 'arrived_facility', 'es'],
      ['wanbexpress', '【Beispielstadt】Die Sendung ist bei【Example Hub】 angekommen.', 'arrived_facility', 'de'],
      ['techlink', '【Example DS】Delivered, Receiver Type:【Self or family】.', 'delivered', 'en'],
      ['js-express', '【Example DS】 Back To DS.', 'returned_to_depot', 'en'],
    ] as const) expect(scanTemplate(carrier, { description }), description).toEqual({ id, language });
    expect(scanTemplate('speedaf', { description: 'Issue Parcel Reason【No Answer】' })).toBeUndefined();
  });

  it('reads such a sentence the same once results show it without the 【】', () => {
    for (const [sentence, [id, language]] of Object.entries(SITE_SCAN_TEMPLATES)) {
      for (const site of ['Example Center', 'EXA-Example.DS', 'exa 01', 'iMile Köln DC Center']) {
        // SF Express writes its two halves without a space between.
        const given = sentence.replaceAll('…', `【${site}】`).replace(', has been sent', ',has been sent');
        expect(scanWords(given), given).toBe(sentence.replaceAll('…', site));
        for (const description of [given, scanWords(given), `${scanWords(given)}.`]) {
          expect(scanTemplate('not-a-carrier', { description }), description).toEqual({ id, language });
        }
      }
    }
    for (const description of [
      'The shipment has arrived at the example office at the destination and is being prepared for customer pickup',
      'The shipment has arrived at EX hub warehouse and is waiting to be transferred to the local warehouse',
      'The shipment has arrived at Example Center. It is on hold',
      'Your package has arrived at the pickup point', 'Your package has arrived at pick-up point 12', 'The shipment has arrived at customs',
      'Your package has arrived at our regional agency, it will be handed over to your driver',
    ]) expect(scanTemplate('not-a-carrier', { description }), description).toBeUndefined();
  });

  it("reads GOFO's German delivery with and without the 【】, ahead of its hotline", () => {
    for (const [way, id] of [['Haustür', 'delivered_door'], ['Briefkasten', 'delivered_mailbox'], ['persönliche Übergabe', 'delivered_to_recipient']]) {
      const given = `Ihr Paket wurde erfolgreich zugestellt. Die Zustellart ist 【${way}】 . Bei Problemen oder Beschwerden wenden Sie sich bitte an `
        + 'unsere Kundenservice-Hotline unter +49 30 0000000.';
      expect(scanWords(given)).toContain(`ist ${way}. Bei Problemen`);
      for (const description of [given, scanWords(given)]) expect(scanTemplate('js-express', { description })).toEqual({ id, language: 'de' });
    }
  });

  it('reads a notice to the recipient, which has no stage of its own', () => {
    expect(scanTemplate('dpd-fr', { description: "Le destinataire est informé par SMS de l'étape actuelle de sa livraison" }))
      .toEqual({ id: 'recipient_notified', language: 'fr' });
    expect(templates.recipient_notified!.stage).toBeNull();
  });

  it('gives a scan of any stage the notice its wording is, such as a delivery put off or a parcel kept at its depot', () => {
    expect(scanTemplate('japan-post', { description: 'Item held at delivery depot/delivery office' })).toEqual({ id: 'held_at_depot', language: 'en' });
    expect(templates.held_at_depot!.stage).toBeNull();
    // The day the recipient chose is no part of that text, so a sentence that promises it stays in the carrier's words.
    expect(scanTemplate('dhl', { description: 'Ihr Paket wird bei uns gelagert und am gewünschten Liefertag zugestellt.' })).toBeUndefined();
  });

  it('tells two scans of one wording apart by their codes', () => {
    // DPD Germany's sentence is the round's under one code and the trip's under the others.
    expect(scanTemplate('dpd-de', { providerCode: 'DLO', description: 'Ihr Paket ist unterwegs' })).toEqual({ id: 'out_for_delivery', language: 'de' });
    expect(scanTemplate('dpd-de', { providerCode: 'DLS', description: 'Ihr Paket ist unterwegs' })).toEqual({ id: 'on_the_way', language: 'de' });
    expect(scanTemplate('dpd-de', { description: 'Ihr Paket ist unterwegs' })).toBeUndefined();
  });

  it('names the side of customs only where the wording does', () => {
    // At BFE Express in Argentina and Ukrposhta the release can be the import's; for lines out of China it is the export's.
    expect(scanTemplate('bfe-express', { description: 'Customs declaration completed' })?.id).toBe('customs_cleared');
    expect(scanTemplate('ukrposhta', { description: 'Released from customs for further delivery' })?.id).toBe('customs_cleared');
    expect(scanTemplate('szst', { description: 'Customs declaration completed' })?.id).toBe('export_customs_cleared');
    expect(scanTemplate('dhl', { description: 'Customs declaration completed' })).toBeUndefined();
    // Speedaf writes it for the import alone; with a carrier of no record of its own the words name no side.
    expect(scanTemplate('speedaf', { providerCode: '370', description: 'Customs Clearance Completed' })?.id).toBe('import_customs_cleared');
    expect(scanTemplate('not-a-carrier', { description: 'Customs clearance completed' })?.id).toBe('customs_cleared');
    expect(scanTemplate('huaya-express', { description: '清关完成' })?.id).toBe('import_customs_cleared');
    expect(scanTemplate('not-a-carrier', { description: '清关完成' })).toEqual({ id: 'customs_cleared', language: 'zh' });
  });

  it('reads the steps a line writes ahead for the whole way, from its first hub to the destination', () => {
    for (const [carrier, steps] of Object.entries({
      yusuda: [['香港处理中心已收寄【Hong Kong】', 'received_by_carrier'], ['Arrive at the international airport', 'arrived_origin_airport'],
        ['Departing from the airport', 'flight_departed'], ['启运【Sample International Airport】', 'flight_departed'], ['Arriveat Airport', 'arrived_destination_airport'],
        ['The import customs keep it for inspection', 'customs_inspection'], ['Customs clearance completed', 'customs_cleared'],
        ['Leave the email processing center', 'departed_sorting_center'], ['Arrival sorting, distribution center', 'arrived_sorting_center']],
      mtscn: [['item inbound in sorting center', 'arrived_sorting_center'], ['Arriving at the terminal', 'arrived_origin_airport'],
        ['Leaving the terminal, the airline will take off', 'leaving_origin_country'], ['Customs clearance completed', 'customs_cleared'],
        ['Arriving at the mail processing center', 'arrived_sorting_center']],
      'huaya-express': [['已入库，到达收货点', 'received_by_carrier'], ['已出库，货物离开操作中心', 'departed_facility'], ['国内清关中', 'export_customs'],
        ['发往航站楼中 已排航班', 'to_airport'], ['已到达目的国 拆板中', 'arrived_destination_country'], ['拆板完成 清关中', 'import_customs_started']],
      jcex: [['Released by customs at origin', 'export_customs_cleared'], ['Started the customs clearance process at destination', 'import_customs_started'],
        ['Clearance processing completed at destination', 'import_customs_cleared'], ['In transit to local Post Office', 'to_delivery_company']],
      feima: [['Shipping by courier', 'handed_to_local_carrier'], ['Package Arrived at Transit Hub', 'arrived_facility'], ['1 Sample Street，Delivered', 'delivered']],
      pengyou: [['Parcel leaves processing center', 'departed_facility'], ['Airline received', 'handed_to_airline'], ['Departure', 'flight_departed'],
        ['Arrive at Airport', 'arrived_destination_airport']],
      gzyl: [['Arrive at the mail processing center', 'arrived_sorting_center'], ['Out for Delivery', 'out_for_delivery'], ['Departure', 'flight_departed']],
      'xyl-ships': [['Hand over to transportation company', 'handed_to_carrier'], ['Arriving at the local sorting warehouse', 'arrived_sorting_center']],
      mayiyinfu: [['已排航班', 'flight_booked']],
      'quick-fort': [['Sampletown,00000 Out for Delivery', 'out_for_delivery'], ['Out for delivery in Sampletown,00000,EX', 'out_for_delivery'],
        ['Sampletown,EX,00000,Delivered 1 SAMPLE ST', 'delivered']],
    })) for (const [description, id] of steps) expect(scanTemplate(carrier, { description: description! })?.id, `${carrier}: ${description}`).toBe(id);
    expect(scanTemplate('hywl', { providerCode: 'Out for Delivery', description: 'Dispatching' })?.id).toBe('out_for_delivery');
    expect(scanTemplate('hywl', { providerCode: 'Out for Delivery', description: 'Dispatching [Sampletown]' })?.id).toBe('out_for_delivery');
    // A terminal can be a parcel hub, and a courier the way an order is sent.
    expect(scanTemplate('not-a-carrier', { description: 'Arriving at the terminal' })).toBeUndefined();
    expect(scanTemplate('not-a-carrier', { description: 'Shipping by courier' })).toBeUndefined();
  });

  it('reads a scan by a code whose entry has no wording', () => {
    expect(scanTemplate('ups', { providerCode: 'AR', description: 'Arrived at Facility' }))
      .toEqual({ id: 'arrived_facility', language: 'en' });
  });

  it('reads a scan the adapter words in the reader\'s language by that language\'s wording', () => {
    expect(scanTemplate('vinted-go', { providerCode: 'delivery/created', description: "Bordereau d'envoi créé" }))
      .toEqual({ id: 'shipment_info_received', language: 'fr' });
    expect(scanTemplate('vinted-go', { providerCode: 'delivery/created', description: 'Shipment created' }))
      .toEqual({ id: 'shipment_info_received', language: 'en' });
    // Vinted Go words a sorting centre, a trip to a town and a trip to a point under one code.
    expect(scanTemplate('vinted-go', { providerCode: 'delivery/in_transit', description: 'Colis arrivé au centre de tri: Lille, FR' }))
      .toEqual({ id: 'at_sorting_center', language: 'fr' });
    expect(scanTemplate('vinted-go', { providerCode: 'delivery/in_transit', description: 'At sorting center in Lille, FR' }))
      .toEqual({ id: 'at_sorting_center', language: 'en' });
    expect(scanTemplate('vinted-go', { providerCode: 'delivery/in_transit', description: 'In transit to Lille, FR' }))
      .toEqual({ id: 'on_the_way', language: 'en' });
    expect(scanTemplate('vinted-go', { providerCode: 'delivery/in_transit', description: 'Le colis est en chemin vers le/la consigne' }))
      .toEqual({ id: 'to_pickup_point', language: 'fr' });
    expect(scanTemplate('vinted-go', { providerCode: 'delivery/in_transit', description: 'The parcel is on its way to the disposal (Example Point)' })).toBeUndefined();
  });

  it('reads a scan that names a place by the words around it', () => {
    expect(scanTemplate('mondial-relay', { description: 'Colis expédié depuis le site HUB EXEMPLE' }))
      .toEqual({ id: 'departed_facility', language: 'fr' });
    expect(scanTemplate('dhl-express', { providerCode: 'DF', description: 'Shipment has departed from a DHL facility LEIPZIG - GERMANY' }))
      .toEqual({ id: 'departed_facility', language: 'en' });
    expect(scanTemplate('j-and-t-br', { providerCode: '50', description: 'Saída da encomenda expressa [EXEMPLO-01] enviada para [EXEMPLO-02]' }))
      .toEqual({ id: 'departed_facility', language: 'pt' });
    // The pattern is the whole wording, not the start of a longer one.
    expect(scanTemplate('mondial-relay', { description: 'Votre colis: Colis expédié depuis le site HUB EXEMPLE' })).toBeUndefined();
  });

  it('reads a wording another carrier\'s entry templates, unless carriers mean different things by it', () => {
    expect(scanTemplate('la-poste', { description: 'Delivered.' })).toEqual({ id: 'delivered', language: 'en' });
    expect(scanTemplate('lex-th', { description: 'Out for delivery' })).toEqual({ id: 'out_for_delivery', language: 'en' });
    // Two carriers' "Departure" leaves a facility; another's could be a flight's.
    expect(scanTemplate('china-post', { description: 'Departure' })).toEqual({ id: 'departed_facility', language: 'en' });
    expect(scanTemplate('kuehne-nagel', { description: 'Departure' })).toEqual({ id: 'departed_facility', language: 'en' });
    expect(scanTemplate('japan-post', { description: 'Arrival', stage: 'in_transit' })?.id).toBe('arrived_facility');
    expect(scanTemplate('la-poste', { description: 'Departure' })).toBeUndefined();
    // Import charges at bpost; with another carrier it could be cash on delivery.
    expect(scanTemplate('bpost', { description: 'Payment required' })).toEqual({ id: 'duties_due', language: 'en' });
    expect(scanTemplate('la-poste', { description: 'Payment required' })).toBeUndefined();
    // The posting at MaltaPost; with another carrier it could be the label.
    expect(scanTemplate('maltapost', { providerCode: 'EMA', description: 'Item created' })).toEqual({ id: 'received_by_carrier', language: 'en' });
    expect(scanTemplate('la-poste', { description: 'Item created' })).toBeUndefined();
    // Words one carrier's codes give two meanings are the others' to settle.
    expect(scanTemplate('correos-spain', { description: 'In delivery', providerCode: 'H01C120V' })?.id).toBe('ready_for_pickup');
    expect(scanTemplate('correos-spain', { description: 'In delivery', providerCode: 'H020000V' })?.id).toBe('out_for_delivery');
    expect(scanTemplate('raben', { description: 'In delivery' })?.id).toBe('out_for_delivery');
    // And a meaning one carrier alone gives common words is its own, and leaves the others theirs: Stone3PL's ship leaves China.
    expect(scanTemplate('stone3pl', { description: 'Departed', stage: 'in_transit' })?.id).toBe('departed_origin_country');
    expect(scanTemplate('la-poste', { description: 'Departed', stage: 'in_transit' })?.id).toBe('departed_facility');
    expect(scanTemplate('poczta-polska', { description: 'In delivery', providerCode: 'P_ND', stage: 'failed_attempt' })?.id).toBe('delivery_failed');
    expect(scanTemplate('poczta-polska', { description: 'In delivery', providerCode: 'P_WD', stage: 'out_for_delivery' })?.id).toBe('out_for_delivery');
    // An airport is where a parcel leaves at one carrier and where it lands at another, so neither tells the rest.
    expect(scanTemplate('nova-poshta', { description: 'Arrived at the airport', providerCode: '81', stage: 'in_transit' })?.id).toBe('arrived_destination_airport');
    expect(scanTemplate('fsqh', { description: 'Arrived at the airport', stage: 'in_transit' })?.id).toBe('arrived_origin_airport');
    expect(scanTemplate('la-poste', { description: 'Arrived at the airport', stage: 'in_transit' })).toBeUndefined();
  });

  it("reads the entries of the folder whose adapter serves a carrier after the carrier's own", () => {
    expect(scanTemplate('gls-at', { description: 'Das Paket ist im GLS PaketShop eingetroffen.' })).toEqual({ id: 'at_parcel_shop', language: 'de' });
    expect(scanTemplate('gls-at', { description: 'Spedizione affidata a GLS' })).toEqual({ id: 'received_by_carrier', language: 'it' });
  });

  it('tells an entry apart from the code or the pattern of another entry that would take it', () => {
    // One FedEx code, three scans: the door, the shipper and the plain delivery.
    expect(scanTemplate('fedex', { providerCode: 'DL', description: 'Delivered — Left at front door. Signature Service not requested.' })?.id).toBe('delivered_door');
    expect(scanTemplate('fedex', { providerCode: 'DL', description: 'Delivered — Package returned to shipper' })).toBeUndefined();
    expect(scanTemplate('fedex', { providerCode: 'DL', description: 'Delivered' })?.id).toBe('delivered');
    // "The parcel has arrived at …" names a shop, unless the entry names the parcel box or the terminal.
    expect(scanTemplate('sxw-express', { description: 'The parcel has arrived at Example Shop.' })?.id).toBe('ready_at_shop');
    expect(scanTemplate('sxw-express', { description: 'The parcel has arrived at Pakkeboks Example.' })?.id).toBe('ready_at_locker');
    expect(scanTemplate('sxw-express', { description: 'The parcel has arrived at the terminal and is soon on its way to your mailbox. The next update will be when it is delivered.' }))
      .toBeUndefined();
  });

  it('reads China Post\'s scan at any office with a line that copies it', () => {
    for (const wording of ['邮件到达处理中心【示例】', '示例, 邮件到达处理中心【示例】', '邮件到达处理中心【示例市集散中心】。']) {
      expect(scanTemplate('not-a-carrier', { description: wording }), wording).toEqual({ id: 'arrived_sorting_center', language: 'zh' });
    }
    // Too little is left without the name, or the words are not the scan's.
    expect(scanTemplate('not-a-carrier', { description: '离开【示例】' })).toBeUndefined();
    expect(scanTemplate('not-a-carrier', { description: '邮件到达处理中心【示例】，物流问题请联系客服' })).toBeUndefined();
    // Three characters say enough of a step that is done, not of one that names no more than a move.
    expect(scanTemplate('china-post', { description: '已妥投【DE Example 00000 DELIVERED】' })).toEqual({ id: 'delivered', language: 'zh' });
    expect(scanTemplate('china-post', { description: '运输中【示例】' })).toBeUndefined();
  });

  it("reads China Post's shortest scans around the office's name in 【】, with the carriers that write them alone", () => {
    expect(scanTemplate('china-post', { description: '启运【示例】' })).toEqual({ id: 'departed_origin_country', language: 'zh' });
    expect(scanTemplate('china-post', { description: '抵达【EXP】' })).toEqual({ id: 'arrived_destination_country', language: 'zh' });
    for (const description of ['启运【示例】', '抵达【EXP】', '抵达', '启运']) expect(scanTemplate('not-a-carrier', { description }), description).toBeUndefined();
    // A name the feed cut off within its own 【】.
    expect(scanTemplate('china-post', { description: '已妥投【US EXAMPLE TOWN【DELIVERED】' })).toEqual({ id: 'delivered', language: 'zh' });
    expect(scanTemplate('china-post', { description: '出门投递【US EXAMPLE TOWN【OUT FOR】' })?.id).toBe('out_for_delivery');
  });

  it('reads who took the parcel in, a refusal, a notice left and what customs waits for as such', () => {
    for (const [carrier, description, id] of [
      ['topyou', '【Example】Delivered, Receiver Type:【neighbors】.', 'delivered_neighbor'],
      ['not-a-carrier', '【Example】Delivered, Receiver Type:【Reception】.', 'delivered_reception'],
      ['not-a-carrier', 'Refused by recipient', 'delivery_refused'],
      ['not-a-carrier', 'Notice left', 'notice_left'],
      ['not-a-carrier', 'Customs inspection', 'customs_inspection'],
      ['not-a-carrier', 'Item returned from export Customs/Security', 'back_from_customs'],
      ['not-a-carrier', 'Flight delayed.', 'flight_delayed'],
    ] as const) expect(scanTemplate(carrier, { description }), description).toEqual({ id, language: 'en' });
  });

  it('leaves a wording carriers mean different steps by to each of them', () => {
    // JD's line reaches the airport it flies from, Jetspeed's the one it lands at.
    expect(scanTemplate('jd-logistics', { description: 'Arrive at airport' })?.id).toBe('arrived_origin_airport');
    expect(scanTemplate('jetspeed', { description: 'Arrive at airport' })?.id).toBe('arrived_destination_airport');
    expect(scanTemplate('not-a-carrier', { description: 'Arrive at airport' })).toBeUndefined();
    // Collected from the sender, or waiting for the recipient to collect it.
    expect(scanTemplate('nz-couriers', { description: 'Pickup' })?.id).toBe('picked_up');
    expect(scanTemplate('xingyunyi', { description: 'Pickup' })?.id).toBe('ready_for_pickup');
    expect(scanTemplate('not-a-carrier', { description: 'Pickup' })).toBeUndefined();
    // Papers customs misses at one, a run that left the parcel at another.
    expect(scanTemplate('emirates-courier-express', { description: 'Incomplete documentation' })?.id).toBe('customs_documents_missing');
    expect(scanTemplate('tci-express', { description: 'Incomplete Documentation' })).toBeUndefined();
  });

  it('settles a wording by most of the carriers that name a text for it, and leaves each other one its own', () => {
    expect(scanTemplate('not-a-carrier', { description: 'Shipment information received' })?.id).toBe('shipment_info_received');
    expect(scanTemplate('shengao', { description: 'Shipment information received' })?.id).toBe('shipment_data_received');
    expect(scanTemplate('topyou', { providerCode: '20', description: 'Shipment is out for delivery', stage: 'in_transit' })?.id).toBe('handed_to_local_carrier');
    expect(scanTemplate('not-a-carrier', { description: 'Shipment is out for delivery', stage: 'out_for_delivery' })?.id).toBe('out_for_delivery');
  });

  it("takes the text carriers agree on at the scan's stage where a wording means another step at another", () => {
    const at = (stage: string | undefined, description: string, carrier: string | null = 'not-a-carrier') => scanTemplate(carrier, { description, stage })?.id;
    expect(at('accepted', 'Shipment arrived at facility')).toBe('received_by_carrier');
    expect(at('in_transit', 'Shipment arrived at facility.')).toBe('arrived_facility');
    expect(at('accepted', '到达收货点')).toBe('received_by_carrier');
    // Handed to the round, or collected from the sender: carriers in transit don't agree, nor does a stage none of them names.
    expect(at('accepted', 'Picked up')).toBe('picked_up');
    for (const stage of ['in_transit', 'ready_for_pickup', undefined]) expect(at(stage, 'Picked up'), stage).toBeUndefined();
    // A carrier's own entry goes first, and a parcel whose carrier nobody knows takes none.
    expect(at('in_transit', 'Picked up', 'emile')).toBe('handed_to_local_carrier');
    expect(at('accepted', 'Shipment arrived at facility', null)).toBeUndefined();
    // A destination can be the country or a depot.
    expect(at('in_transit', 'Arrived at destination')).toBeUndefined();
    for (const [wording, stages] of Object.entries(STAGED_SCAN_TEMPLATES)) {
      expect(Object.hasOwn(SHARED_SCAN_TEMPLATES, wording), wording).toBe(false);
      for (const [stage, [id, language]] of Object.entries(stages)) {
        // A delivery's words can say to whom.
        expect(scanTemplate('not-a-carrier', { description: wording, stage }), `${wording} at ${stage}`)
          .toEqual({ id: id === 'delivered' ? expect.stringMatching(/^delivered/) : id, language });
        expect([null, stage], `${wording} at ${stage}`).toContain(templates[id]!.stage);
      }
    }
  });

  it('keeps a shared text from a carrier that means another step by the wording', () => {
    // The South African Post Office's last notice to collect the parcel.
    expect(scanTemplate('south-african-post-office', { description: 'FINAL DELIVERY' })).toBeUndefined();
    // One word that names no side: the driver at the door, or a facility.
    expect(scanTemplate('high-energy-transport', { description: 'Arrived' })).toBeUndefined();
    // A sentence that says the same at a neighbouring step keeps its text.
    expect(scanTemplate('jthq', { description: 'Customs clearance in progress' })?.id).toBe('in_customs');
  });

  it("tells the Chinese lines' holiday notices: a slower way, or a round that found the address closed", () => {
    const closed = 'Attempted Delivery:Building Closed/Weekend/Holiday. The package is undeliverable and schedule to redelivery';
    for (const [carrier, providerCode, description, stage, id] of [
      ['sf-express', '77', 'Due to the public holidays, reference transit time of your parcel is expected to be increased. We will transit your parcel as soon as possible. Please wait patiently .Thank you for your understanding', 'in_transit', 'delivery_may_be_delayed'],
      ['sf-express', '70', 'Delivery failed (as the receiver was not available due to weekends or holidays), delivery to be rescheduled on weekdays', 'failed_attempt', 'delivery_failed_retry'],
      ['17feia', '因圣诞假期导致上网延迟', 'Scan delayed due to Christmas holiday; estimated scan on: 2026-03-14 16:30:00', 'in_transit', 'delivery_may_be_delayed'],
      ['jd-logistics', '200003', '收件人地址休假停止办公，预计下次派送时间：2026-04-07 17:00，快递员：示例', 'failed_attempt', 'delivery_failed_retry'],
      ['speedx', '57607', closed, 'failed_attempt', 'delivery_failed_retry'],
      ['js-express', 'DDF', closed, 'failed_attempt', 'delivery_failed_retry'],
      ['techlink', 'DlvFail_NoContact', closed, 'failed_attempt', 'delivery_failed_retry'],
      ['shouwu', null, closed, 'failed_attempt', 'delivery_failed_retry'],
    ] as const) expect(scanTemplate(carrier, { providerCode, description, stage })?.id, `${carrier} ${description}`).toBe(id);
    // JD's new round agreed with the recipient, under the same code, is no missed one.
    expect(scanTemplate('jd-logistics', { providerCode: '200003', description: '已与收件人约定新的派送时间（2026-04-02 18:00），待再次派送', stage: 'in_transit' })).toBeUndefined();
  });

  it('gives no other carrier a wording that does not say who took the parcel or what the place is for', () => {
    // By the recipient, by the courier for the round, or from the sender; a depot, the sender's own post office, a shop.
    for (const [carrier, description, id, providerCode] of [
      ['techlink', 'Your parcel has been collected', 'collected_by_recipient', 'Delivered_Other'],
      ['emirates-post', 'Shipment ready for collection', 'awaiting_carrier_pickup', 'CLC0'],
      ['tuomeida', 'Arrival at the collection center', 'received_by_carrier', 'ARRIVAL'],
    ] as const) {
      expect(scanTemplate(carrier, { description, providerCode })?.id, description).toBe(id);
      expect(scanTemplate('not-a-carrier', { description }), description).toBeUndefined();
    }
    for (const description of ['Arrived at the Post office', 'Arrived to the Branch', 'Transferred to pick-up location', 'Registered for collection']) {
      expect(scanTemplate('not-a-carrier', { description }), description).toBeUndefined();
    }
  });

  it('tells a carrier that writes one sentence at several steps by the code', () => {
    const told = (carrier: string, description: string, providerCode?: string) => scanTemplate(carrier, { description, ...(providerCode ? { providerCode } : {}) })?.id;
    expect(['50', '110', '172', '608', '210'].map((code) => told('j-and-t-br', 'Em transferencia', code)))
      .toEqual(['on_the_way', 'problem_on_the_way', 'returning_to_sender', 'customs_preparing', 'received_by_carrier']);
    expect(['EVDAC', 'EVJOE', 'EVIAV', undefined].map((code) => told('royal-mail', 'Item Received', code)))
      .toEqual(['arrived_facility', 'arrived_facility', 'arrived_sorting_center', 'received_by_carrier']);
    // UPS scans the parcel at the first center and at every later one under OR.
    expect(told('ups', 'Arrived at Facility', 'OR')).toBe('arrived_facility');
    // The empty truck at the shipper, before the cargo is loaded.
    expect(told('kuehne-nagel', 'Arrival', 'transit.vehicle-arrived.road')).toBe('arrived_facility');
    expect(told('kuehne-nagel', 'Arrival', 'pickup.vehicle-arrived.default')).toBeUndefined();
  });

  it('reads the same sentence as the first scan of its own carrier and as the hand-over of the line haul', () => {
    const taken = 'Votre colis est pris en charge par Colis Privé. Il va être expédié vers notre agence régionale de distribution.';
    expect(scanTemplate('colis-prive', { description: taken })?.id).toBe('received_by_carrier');
    expect(scanTemplate('yanwen', { description: taken })?.id).toBe('handed_to_local_carrier');
    expect(scanTemplate('yanwen', { description: taken.slice(0, -1) })?.id).toBe('handed_to_local_carrier');
  });

  it('tells no entry that names no template an end of the way its stage is not, nor another step in one word', () => {
    const wrong = Object.keys(SCAN_TEMPLATE_KEYS).flatMap((carrier) => {
      const file = path.join(root, 'carriers', carrier, 'statuses.json');
      const { entries } = JSON.parse(readFileSync(file, 'utf8')) as { entries: { code?: string; wording?: string; template?: string; stage?: string }[] };
      return entries.flatMap(({ code, wording, template, stage }) => {
        if (template || !wording || !stage || /[<…【]/u.test(wording)) return [];
        const found = scanTemplate(carrier, { description: wording, ...(code ? { providerCode: code } : {}) });
        const said = found && templates[found.id]!.stage;
        const telling = said && (['delivered', 'ready_for_pickup', 'returned'].includes(said) || /^[\p{Script=Latin}\p{Script=Cyrillic}]+$/u.test(wording));
        return !telling || said === stage || (stage === 'exception' && ['returned', 'failed_attempt'].includes(said)) ? [] : [`${carrier} ${code ?? ''} ${wording}: ${stage}, told ${found.id}`];
      });
    });
    expect(wrong).toEqual([]);
  });

  it("reads GLS's departure from a parcel center alike in every country, and where another service relays it", () => {
    // The progress step's text, a parcel's only row before its first scan.
    for (const carrier of ['gls-de', 'gls-at', 'gls-hu']) {
      expect(scanTemplate(carrier, { description: 'The parcel is on its way to the final parcel center.' }), carrier).toEqual({ id: 'to_next_facility', language: 'en' });
    }
    for (const carrier of ['gls-de', 'gls-ch', 'gls-nl', 'gls-it', 'epost-global', 'globalpost']) {
      expect(scanTemplate(carrier, { description: 'The parcel has left the parcel center.' }), carrier).toEqual({ id: 'departed_sorting_center', language: 'en' });
    }
  });

  it('says no more than the carrier: which airport, a delivery day, charges paid or billed, a center', () => {
    for (const [carrier, description, id] of [
      ['shouwu', 'Arrived at Guangzhou Airport', 'arrived_origin_airport'], ['shouwu', 'Arrived at destination airport', 'arrived_destination_airport'],
      ['shouwu', 'Arrived at transit airport', 'arrived_transit_airport'], ['shouwu', 'Arrived at Los Angeles Airport', undefined],
      ['amazon-order', 'Arriving today', 'expected_today'], ['amazon-order', 'Wordt vandaag bezorgd', 'expected_today'],
      ['sunyou', 'Arrived At GMTC', 'arrived_facility'],
    ] as const) expect(scanTemplate(carrier, { description })?.id, description).toBe(id);
    expect(scanTemplate('ups', { providerCode: '1D', description: 'Import C.O.D. (ICOD) charges have been paid or billed.' })?.id).toBe('duties_paid_or_billed');
    expect(scanTemplate('suhu', { providerCode: '1009', description: 'Arrival transit center' })?.id).toBe('arrived_facility');
  });

  describe('at the stage of the scan', () => {
    const at = (carrier: string, description: string, stage?: string | null, providerCode?: string) =>
      scanTemplate(carrier, { description, ...(stage === undefined ? {} : { stage }), ...(providerCode ? { providerCode } : {}) })?.id;

    it('tells the words alone without one, and the same at the stage they say', () => {
      for (const carrier of ['usps', 'dhl', 'yto', 'imile', 'shouwu']) {
        for (const [wording, key] of Object.entries(SCAN_TEMPLATE_KEYS[carrier]!.wordings ?? {})) {
          if (!key) continue;
          for (const stage of [undefined, null, '', 'pending', templates[key[0]]!.stage]) expect(at(carrier, wording, stage), `${carrier} ${wording} ${stage}`).toBe(key[0]);
        }
      }
    });

    it('never has a parcel that is only announced received, on the way or arrived', () => {
      expect(at('usps', 'Arrived Shipping Partner Facility', 'in_transit')).toBe('arrived_facility');
      for (const [carrier, wording] of [['usps', 'Arrived Shipping Partner Facility'], ['sxw-express', 'Picked up by Shipping Partner'], ['nacex', 'Aceptada'],
        ['bpost', 'Arrival at international depot'], ['spring-gds', 'The item is ready for shipment']] as const) {
        expect(at(carrier, wording), wording).toBeDefined();
        expect(at(carrier, wording, 'registered'), wording).toBeUndefined();
      }
      for (const id of Object.values(SHARED_SCAN_TEMPLATES).map(([template]) => template)) {
        const wording = Object.keys(SHARED_SCAN_TEMPLATES).find((words) => SHARED_SCAN_TEMPLATES[words]![0] === id)!;
        const told = at('not-a-carrier', wording, 'registered');
        if (told) expect([null, 'registered'], `${wording}: ${told}`).toContain(templates[told]!.stage);
      }
      expect(at('gls-de', 'The parcel data was entered into the GLS IT system; the parcel was not yet handed over to GLS.', 'registered')).toBe('awaiting_delivery_company');
    });

    it('has a round, a wait and a delivery on the way back be for the sender', () => {
      for (const stage of ['exception', 'returned']) {
        expect(at('usps', 'Out for Delivery', stage)).toBe('out_for_delivery_to_sender');
        expect(at('gls-de', 'The parcel is expected to be delivered during the day.', stage)).toBe('out_for_delivery_to_sender');
        expect(at('yto', '派件扫描', stage, '710')).toBe('out_for_delivery_to_sender');
        expect(at('dhl', 'Die Sendung wird für die Verladung ins Zustellfahrzeug vorbereitet.', stage)).toBe('returning_to_sender');
        expect(at('dhl', 'Sendung liegt in der Filiale zur Abholung bereit', stage)).toBe('pickup_on_way_back');
        // The sender's country is no destination of the parcel's.
        expect(at('poczta-polska', 'Przyjęta w Polsce', stage, 'P_WEPL')).toBe('returning_to_sender');
        // A movement that names no one it goes to is as true on the way back.
        expect(at('usps', 'Arrived at USPS Facility', stage)).toBe('arrived_facility');
      }
      expect(at('poste-italiane', 'la spedizione è stata consegnata', 'returned')).toBe('returned_to_sender');
      // The words that start the way back at one carrier end it at another: the sender has the parcel once it is returned.
      for (const [carrier, words, code] of [['usps', 'Returned to Sender'], ['brt', 'RETURNED TO SENDER'], ['russian-post', 'Returned to the sender', '3.1']] as const) {
        expect(at(carrier, words, 'exception', code), carrier).toBe('returning_to_sender');
        expect(at(carrier, words, 'returned', code), carrier).toBe('returned_to_sender');
      }
      expect(at('poste-italiane', 'la spedizione è stata consegnata', 'exception')).toBeUndefined();
      expect(at('poste-italiane', 'la spedizione è stata consegnata', 'delivered')).toBe('delivered');
    });

    it('reads the words an adapter gives a scan on the way back without its stage too', () => {
      for (const [carrier, providerCode, description, id] of [
        ['yto', '710', 'Out for delivery back to the sender (Sample Courier, 000)', 'out_for_delivery_to_sender'], ['yto', '710', 'Out for delivery back to the sender', 'out_for_delivery_to_sender'],
        ['yto', '745', 'Returned to the sender', 'returned_to_sender'], ['yto', '751', 'In a parcel locker or station on its way back', 'pickup_on_way_back'],
        ['yto', '710', 'Out for delivery (Sample Courier, 000)', 'out_for_delivery'], ['yunda', '派送中', 'Out for delivery back to the sender', 'out_for_delivery_to_sender'],
        ['yunda', '待取件', 'Ready for pickup on its way back', 'pickup_on_way_back'], ['yunda', '已签收', 'Returned to the sender', 'returned_to_sender'],
        ['js-express', 'DRS', '【SAMPLE 1】Parcel shipped to【Return Center】.', 'returning_to_sender'],
      ] as const) expect(scanTemplate(carrier, { providerCode, description }), description).toEqual({ id, language: 'en' });
    });

    it("tells iMile's first receipt as the acceptance, and Shouwu's order data as a receipt once the parcel is with it", () => {
      for (const wording of ['Your order has been received.', 'Your order has been received at Sample Center.', 'Su paquete ha sido recibido en Sample Center.',
        'Il tuo ordine è stato ricevuto presso Sample center.']) {
        expect(at('imile', wording, undefined, '2004'), wording).toBe('arrived_facility');
        expect(at('imile', wording, 'in_transit', '2004'), wording).toBe('arrived_facility');
        expect(at('imile', wording, 'accepted', '2004'), wording).toBe('received_by_carrier');
      }
      expect(['registered', 'accepted', 'in_transit'].map((stage) => at('shouwu', 'Carrier received the shipment', stage)))
        .toEqual(['shipment_data_received', 'received_by_carrier', 'handed_to_carrier']);
    });
  });

  it('reads the common scans of a parcel on its way, a day, a town or a number in the wording aside', () => {
    const id = (carrier: string, description: string, stage = 'in_transit') => scanTemplate(carrier, { description, stage })?.id;
    expect(id('starintlship', 'Shipment accepted by carrier', 'accepted')).toBe('received_by_carrier');
    expect(id('starintlship', 'Departure from Hong Kong international airport')).toBe('flight_departed');
    expect(id('juxi-express', 'Estimated flight departure: 12th.')).toBe('flight_booked');
    expect(id('juxi-express', 'Delay at transit airport, estimated departure on 14 Jan.')).toBe('flight_delayed');
    expect(id('jrt', 'The flight has departed and is expected to land on 1.14')).toBe('flight_departed');
    expect(id('jrt', 'At the Latvian border, queuing to enter the European Union, number 7 in the queue')).toBe('arrived_border');
    expect(id('fsqh', 'Flight departed, expected to land on 1.14')).toBe('flight_departed');
    expect(id('mrw', 'Concertada próxima entrega')).toBe('delivery_scheduled');
    expect(id('j-and-t-mx', 'Tu envío ha salido de Ejemplo.SC con destino a EXE-Ejemplo.pdv')).toBe('departed_facility');
    expect(id('17feia', 'Arrived at EU border, queuing for entry; estimated entry on: 2026-01-14 09:30:00')).toBe('arrived_border');
    expect(id('j-and-t-br', 'Sua remessa foi enviada para YoYi! DF EXEMPLO 001, operador A****Z.', 'accepted')).toBe('dropped_off_shop');
    expect(id('j-and-t-br', 'Sua remessa foi enviada para【YoYi! DF EXEMPLO 001】, operador 【A****Z】.', 'accepted')).toBe('dropped_off_shop');
    expect(id('imile', 'Seu pedido foi recebido em Drop EXE 01.', 'accepted')).toBe('received_by_carrier');
    expect(id('spx-br', 'Seu pedido está em processamento logístico')).toBe('processing_at_facility');
    expect(id('wanbexpress', 'Parcel shipped to【EXE 01】.')).toBe('to_next_facility');
    expect(id('jetspeed', 'Parcel arrived at the local delivery station, serving Example Town,00000,EX.')).toBe('arrived_delivery_depot');
    expect(id('deppon', '你的订单在示例转运场准备发往示例区分部')).toBe('ready_for_transport');
    expect(id('dyj-express', 'On the Way, Departed USPS Facility -> Your item departed our USPS facility in EXAMPLE, EX on January 14, 2026 at 9:30 am.')).toBe('departed_facility');
    expect(id('mailamericas', 'Buyer info: CUIL validado OK', 'registered')).toBe('tax_id_received');
    expect(id('jrt', 'Booked on a flight')).toBe('flight_booked');
    // A parcel only announced isn't on a flight yet.
    expect(id('jrt', 'Booked on a flight', 'registered')).toBeUndefined();
    // As results show the letters the service writes as symbols.
    expect(id('posta-north-macedonia', plainWords('Pratkata e stavena vo vre}a (Izlez)'))).toBe('packed_for_transport');
    // The carrier, not the recipient, collects this one.
    expect(id('melhor-envio', 'Pacote aguardando retirada pela transportadora')).toBeUndefined();
  });

  it('gives every shared wording to a carrier with no record of its own', () => {
    for (const [wording, [id, language]] of Object.entries(SHARED_SCAN_TEMPLATES)) {
      expect(scanTemplate('not-a-carrier', { description: wording }), wording).toEqual({ id, language });
    }
  });

  it('gives a scan whose carrier nobody knows the shared wordings no carrier means another step by', () => {
    for (const [wording, [id, language]] of Object.entries(SHARED_SCAN_TEMPLATES)) {
      expect(scanTemplate(null, { description: wording }), wording).toEqual(CARRIER_BOUND_WORDINGS.has(wording) ? undefined : { id, language });
    }
    // LEX also writes "Out for Delivery" of a parcel bound for a collection point, and obibox "On the way" of the round.
    for (const wording of ['Out for delivery', 'On the way', 'Arrived at warehouse', 'Processed']) {
      expect(scanTemplate('la-poste', { description: wording }), wording).toBeDefined();
      expect(scanTemplate(null, { description: wording }), wording).toBeUndefined();
    }
    // The same at the office or the site a wording names. A code says nothing without its carrier.
    expect(scanTemplate(null, { description: '邮件到达处理中心【义乌】' })?.id).toBe('arrived_sorting_center');
    expect(scanTemplate(null, { description: 'Your package has arrived at Example Hub.' })?.id).toBe('arrived_facility');
    expect(scanTemplate(null, { providerCode: 'DL', description: 'Something no carrier says' })).toBeUndefined();
    expect(scanTemplate(null, { description: '' })).toBeUndefined();
  });

  it('names no template for a scan no entry templates', () => {
    // GlobalPost's own word for a scan it hides, which says nothing to a reader.
    expect(scanTemplate('globalpost', { description: 'Suppress' })).toBeUndefined();
    expect(scanTemplate('la-poste', { description: '' })).toBeUndefined();
  });
});
