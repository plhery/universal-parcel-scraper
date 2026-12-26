import { describe, expect, it } from 'vitest';
import { normalizeCarrierResult } from './index.js';
import { resolveResult, resultStage } from './resolve.js';

// Synthetic identifiers; the PIC check digits are calculated independently.
const PIC = '9210090000000012345679';
const PIC26 = '92000000000123456789012344';
const NUMBER_FIELDS = ['delivery_tracking_number', 'canonical_tracking_number', 'international_tracking_number'] as const;

describe('reported tracking numbers', () => {
  it('keep only the package identifier of a USPS routing barcode', () => {
    expect(normalizeCarrierResult({
      delivery_carrier: 'usps',
      delivery_tracking_number: `42000000${PIC}`,
      canonical_tracking_number: `420 00000 0000 ${PIC}`,
      international_tracking_number: `42000000${PIC26}`,
    })).toMatchObject({ delivery_carrier: 'usps', delivery_tracking_number: PIC, canonical_tracking_number: PIC,
      international_tracking_number: PIC26 });
    // A ZIP+4 before a 26-digit PIC, and a split whose other reading lacks the Mailer ID its channel needs.
    expect(normalizeCarrierResult({ delivery_tracking_number: `420000000000${PIC26}`, canonical_tracking_number: `420000009201${PIC}` }))
      .toMatchObject({ delivery_tracking_number: PIC26, canonical_tracking_number: PIC });
  });

  it('drop a routing barcode whose package identifier cannot be split off cleanly', () => {
    // Two readings with conforming Mailer IDs and passing check digits, then a wrong check digit.
    for (const number of [`420000009300${PIC}`, `42000000${PIC.slice(0, -1)}0`, `420000000000${PIC26.slice(0, -1)}5`]) {
      const result = normalizeCarrierResult(Object.fromEntries([['delivery_carrier', 'usps'], ...NUMBER_FIELDS.map((field) => [field, number])]));
      expect(result.delivery_carrier, number).toBe('usps');
      for (const field of NUMBER_FIELDS) expect(result[field], `${field} ${number}`).toBeUndefined();
    }
  });

  it('leave every other number as reported', () => {
    for (const number of [PIC, PIC26, 'ZZ000000005GB', '420000000000000001']) {
      const result = normalizeCarrierResult(Object.fromEntries(NUMBER_FIELDS.map((field) => [field, number])));
      for (const field of NUMBER_FIELDS) expect(result[field]).toBe(number);
    }
  });
});

describe("a shipment's numbers", () => {
  it('keep the shipment number and each of its parcel numbers once', () => {
    expect(normalizeCarrierResult({ status: 'in_transit', shipment_number: '12345678', piece_numbers: ['00000000000000000017', '00000000000000000024', '00000000000000000017'] }))
      .toMatchObject({ shipment_number: '12345678', piece_numbers: ['00000000000000000017', '00000000000000000024'] });
  });

  it('drop parcel numbers beside no shipment number, and any list with a number that is none', () => {
    const kept = (result: object) => {
      const normalized = normalizeCarrierResult({ status: 'in_transit', ...result });
      return [normalized.shipment_number, normalized.piece_numbers];
    };
    expect(kept({ piece_numbers: ['00000000000000000017'] })).toEqual([undefined, undefined]);
    expect(kept({ shipment_number: '12 34', piece_numbers: ['00000000000000000017'] })).toEqual([undefined, undefined]);
    expect(kept({ shipment_number: '12345678', piece_numbers: ['00000000000000000017', 'box 2'] })).toEqual(['12345678', undefined]);
    expect(kept({ shipment_number: '12345678', piece_numbers: [] })).toEqual(['12345678', undefined]);
  });
});

describe('where a delivery partner is named', () => {
  it('is kept beside the partner the scans name, and nowhere else', () => {
    const source = (result: object) => normalizeCarrierResult({ status: 'in_transit', ...result }).delivery_carrier_source;
    expect(source({ delivery_carrier: 'usps', delivery_carrier_source: 'scans' })).toBe('scans');
    expect(source({ delivery_carrier_source: 'scans' })).toBeUndefined();
    expect(source({ delivery_carrier: 'usps', delivery_carrier_source: 'guess' })).toBeUndefined();
  });
});

describe('the shipping service', () => {
  it('keeps the name a carrier gives its service', () => {
    expect(normalizeCarrierResult({ service_name: 'Example Express Saver' }).service_name).toBe('Example Express Saver');
  });

  it('drops a service name that is empty, too long or not text', () => {
    for (const service_name of ['', '   ', 'e', 'x'.repeat(81), 7, null, { name: 'Example Ground' }]) {
      expect(normalizeCarrierResult({ service_name })).not.toHaveProperty('service_name');
    }
  });

  it('keeps no weight or size nobody measured: a gram, or one unit a side', () => {
    expect(normalizeCarrierResult({ weight_kg: 0.001, dimensions_text: '1 × 1 × 1 cm' })).toMatchObject({ weight_kg: null, dimensions_text: null });
    expect(normalizeCarrierResult({ weight_kg: 0.002, dimensions_text: '1 × 1 × 10 cm' })).toMatchObject({ weight_kg: 0.002, dimensions_text: '1 × 1 × 10 cm' });
  });
});

describe('names and addresses', () => {
  it('drops one without a letter or a digit, masked whole or filled in with signs, and keeps a masked one that shows some', () => {
    const fields = ['sender_name', 'receiver_name', 'receiver_address', 'signed_by', 'pickup_point'];
    for (const blank of ['*********', '???', '.']) {
      const result = normalizeCarrierResult(Object.fromEntries(fields.map((field) => [field, blank])));
      for (const field of fields) expect(result, `${field} ${blank}`).not.toHaveProperty(field);
    }
    expect(normalizeCarrierResult({ sender_name: null, receiver_name: 'J*** D**', receiver_address: '10117', signed_by: '本人' }))
      .toMatchObject({ sender_name: null, receiver_name: 'J*** D**', receiver_address: '10117', signed_by: '本人' });
  });
});

describe('why a parcel waits, who signs and who brings it to the carrier', () => {
  const waiting_reason = 'The address is incomplete. We will try to find it.';
  it('keeps the reason only on a problem, at customs or after a missed delivery', () => {
    for (const current_stage of ['exception', 'customs', 'failed_attempt']) {
      expect(normalizeCarrierResult({ status: 'exception', current_stage, waiting_reason }).waiting_reason).toBe(waiting_reason);
    }
    for (const current_stage of ['in_transit', 'out_for_delivery', 'ready_for_pickup', 'delivered', 'returned', undefined]) {
      expect(normalizeCarrierResult({ status: 'in_transit', ...(current_stage ? { current_stage } : {}), waiting_reason })).not.toHaveProperty('waiting_reason');
    }
    expect(normalizeCarrierResult({ status: 'exception', current_stage: 'exception', waiting_reason: ' ' })).not.toHaveProperty('waiting_reason');
    expect(() => normalizeCarrierResult({ status: 'exception', current_stage: 'exception', waiting_reason: 7 })).toThrow('waiting reason');
  });

  it('keeps a signature only as true and a partner only as a name', () => {
    expect(normalizeCarrierResult({ signature_required: true, shipping_partner: 'EXAMPLE LOGISTICS' }))
      .toMatchObject({ signature_required: true, shipping_partner: 'EXAMPLE LOGISTICS' });
    for (const value of [false, 'yes', 1, null]) expect(normalizeCarrierResult({ signature_required: value })).not.toHaveProperty('signature_required');
    for (const value of ['', 'e', 7, 'x'.repeat(81)]) expect(normalizeCarrierResult({ shipping_partner: value })).not.toHaveProperty('shipping_partner');
  });
});

describe('the import charges', () => {
  it('keeps the charges a carrier lists, without the members that are not valid', () => {
    const import_charges = { currency: 'EUR', customs: 12.34, carrier_fee: 21, carrier_fee_online: 18, paid: true, status_code: 'PAID' };
    expect(normalizeCarrierResult({ import_charges }).import_charges).toEqual(import_charges);
    const owed = { currency: 'EUR', customs: 12.34, paid: false, payment_url: 'https://www.example.com/pay?code=TEST' };
    expect(normalizeCarrierResult({ import_charges: owed }).import_charges).toEqual(owed);
    // Nothing is left to pay, and no page but the web's.
    expect(normalizeCarrierResult({ import_charges: { ...owed, paid: true } }).import_charges).not.toHaveProperty('payment_url');
    for (const payment_url of ['http://www.example.com/pay', 'https://user:key@www.example.com/pay', 'javascript:alert(1)', 'pay', 12]) {
      expect(normalizeCarrierResult({ import_charges: { ...owed, payment_url } }).import_charges).not.toHaveProperty('payment_url');
    }
    expect(normalizeCarrierResult({ import_charges: { currency: 'EUR', customs: -1, carrier_fee: '21', paid: 'yes', status_code: '', carrier_fee_online: 18 } })
      .import_charges).toEqual({ currency: 'EUR', carrier_fee_online: 18 });
  });

  it('drops charges without a currency or anything they say', () => {
    for (const import_charges of [null, 'EUR 12.34', { customs: 12.34 }, { currency: 'euro', customs: 12.34 }, { currency: 'EUR' },
      { currency: 'EUR', customs: Number.NaN }]) {
      expect(normalizeCarrierResult({ import_charges })).not.toHaveProperty('import_charges');
    }
  });
});

describe('result completeness flags', () => {
  it('keeps a boolean flag through normalization and resolution', () => {
    const scans = [{ time: '2026-01-02T12:00:00Z', description: 'In transit', stage: 'in_transit' }];
    expect(normalizeCarrierResult({ history_truncated: true, summary_only: false, events: scans }))
      .toMatchObject({ history_truncated: true, summary_only: false });
    expect(resolveResult({ status: 'in_transit', history_truncated: true, events: scans })).toMatchObject({ history_truncated: true });
  });

  it('drops a flag that is not a boolean and keeps the history', () => {
    for (const value of ['true', 1, null, {}]) {
      const result = normalizeCarrierResult({ history_truncated: value, summary_only: value, events: [{ description: 'In transit' }] });
      expect(result).not.toHaveProperty('history_truncated');
      expect(result).not.toHaveProperty('summary_only');
      expect(result.events).toEqual([{ description: 'In transit' }]);
    }
  });
});

describe('an estimate', () => {
  const estimate = { expected_delivery: '2026-01-08', expected_delivery_from: '2026-01-05' };
  it('ends with the delivery or the return, stated or read from the wording', () => {
    const ended = (result: object) => {
      expect(result).toMatchObject({ expected_delivery: null });
      expect(result).not.toHaveProperty('expected_delivery_from');
    };
    for (const stage of ['delivered', 'returned']) ended(normalizeCarrierResult({ current_stage: stage, ...estimate, events: [] }));
    for (const text of ['Delivered', 'Returned to sender']) ended(resolveResult({ status: 'in_transit', last_status_text: text, ...estimate, events: [] }));
    expect(normalizeCarrierResult({ current_stage: 'ready_for_pickup', ...estimate, events: [] })).toMatchObject(estimate);
  });
});

describe('a withdrawn estimate', () => {
  it('stands only as true beside no estimate', () => {
    expect(normalizeCarrierResult({ expected_delivery: null, expected_delivery_withdrawn: true, events: [] }))
      .toMatchObject({ expected_delivery_withdrawn: true });
    for (const result of [{ expected_delivery: '2026-01-05', expected_delivery_withdrawn: true }, { expected_delivery_withdrawn: 'true' }]) {
      expect(normalizeCarrierResult({ ...result, events: [] })).not.toHaveProperty('expected_delivery_withdrawn');
    }
  });
});

describe('rows written ahead', () => {
  it('keeps the clocks of the rows a carrier holds back, and drops anything else', () => {
    const written_ahead = ['2026-01-03T09:00:17+08:00', '2026-01-04T10:06:28', '2026-01-05T11:00:00.000Z', '2026-01-06T12:30'];
    expect(normalizeCarrierResult({ written_ahead, events: [] })).toMatchObject({ written_ahead });
    for (const value of [[], ['soon'], ['2026-01-03'], [7], '2026-01-03T09:00:17Z', {}, null]) {
      expect(normalizeCarrierResult({ written_ahead: value, events: [] })).not.toHaveProperty('written_ahead');
    }
  });

  it('keeps the steps a carrier wrote before they happen, each once and the earliest first, and drops anything else', () => {
    const planned_events = [
      { time: '2026-01-05T11:00:00+08:00', description: 'Delivered', location: 'Sample Town', stage: 'delivered' },
      { local_time: '2026-01-04T10:06:28', description: 'Departed from facility', stage: 'not a stage' },
      { time: '2026-01-05T11:00:00+08:00', description: 'Delivered', location: 'Sample Town', stage: 'delivered' },
      { local_time: '2026-01-03', description: 'Arrived', extra: 'dropped' },
      { time: '2026-01-06T12:30:00', description: 'No offset' },
      { local_time: '2026-01-06T12:30:00Z', description: 'Offset as a wall clock' },
      { time: '2026-01-07T09:00:00Z', description: '  ' },
      'soon', null,
    ];
    expect(normalizeCarrierResult({ planned_events, events: [] }).planned_events).toEqual([
      { local_time: '2026-01-03', description: 'Arrived' },
      { local_time: '2026-01-04T10:06:28', description: 'Departed from facility' },
      { time: '2026-01-05T11:00:00+08:00', description: 'Delivered', location: 'Sample Town', stage: 'delivered' },
    ]);
    for (const value of [[], ['soon'], [{ description: 'No clock' }], {}, null]) {
      expect(normalizeCarrierResult({ planned_events: value, events: [] })).not.toHaveProperty('planned_events');
    }
  });
});

describe('event places', () => {
  it('drop a blank place and keep a named one', () => {
    const events = normalizeCarrierResult({ status: 'in_transit', events: [
      { time: '2026-01-02T10:00:00Z', description: 'In transport', location: ' ' },
      { time: '2026-01-02T09:00:00Z', description: 'In transport', location: '' },
      { time: '2026-01-02T08:00:00Z', description: 'Posting', location: 'Sampletown' },
    ] }).events!;
    expect(events.map((event) => event.location ?? null)).toEqual([null, null, 'Sampletown']);
    expect(events[0]).not.toHaveProperty('location');
  });

  it('drop the empty parts of a place joined from parts, and a place that has none', () => {
    const places = [',,,', ' , ', 'Sampletown,,,', ',,,CA', ',Sampletown', 'SAMPLE HUB,', 'Sampletown, , Region', 'Sampletown, Region', 'Sample,Town'];
    const events = normalizeCarrierResult({ status: 'in_transit', events: places.map((location) => ({ time: '2026-01-02T10:00:00Z', description: 'In transport', location })) }).events!;
    expect(events.map((event) => event.location ?? null)).toEqual([null, null, 'Sampletown', 'CA', 'Sampletown', 'SAMPLE HUB', 'Sampletown, Region', 'Sampletown, Region', 'Sample,Town']);
  });
});

describe('places', () => {
  it('drop what a carrier writes where a scan has none', () => {
    const places = ['null', 'UNDEFINED', 'Unknown', 'N/A', '待补充', '-', '---', '.', '200', 'SYSTEM', 'UNI DATA CENTER ', 'NB DATA CENTER',
      'Null Town', '4', 'B-1', 'System Street'];
    const events = normalizeCarrierResult({ status: 'in_transit', events: places.map((location) => ({ time: '2026-01-02T10:00:00Z', description: 'In transport', location })) }).events!;
    expect(events.map((event) => event.location ?? null)).toEqual([...Array<null>(12).fill(null), 'Null Town', '4', 'B-1', 'System Street']);
  });

  it("give a step told in a place's stead no place but the country it names", () => {
    const places = ['customs', 'Shipment Received in Depot', 'The shipment has been processed in the parcel center of or', 'Arrived 澳大利亚 Import declaration in progress',
      '澳大利亚 Customs Clearance Completed', 'Example Customs', '澳大利亚 悉尼'];
    const events = normalizeCarrierResult({ status: 'in_transit', events: places.map((location) => ({ time: '2026-01-02T10:00:00Z', description: 'In transport', location })) }).events!;
    expect(events.map((event) => event.location ?? null)).toEqual([null, null, null, 'Australia', 'Australia', 'Example Customs', '澳大利亚 悉尼']);
  });

  it("drop a line's own code for its warehouse, where it takes a parcel in, and keep the country and the towns", () => {
    const shown = (location: string, description: string, original_description?: string) => normalizeCarrierResult({ status: 'in_transit',
      events: [{ time: '2026-01-02T10:00:00Z', description, original_description, location }] }).events![0]!.location ?? null;
    for (const [location, description, place] of [
      ['BT', 'Arrive at the receiving point', null], ['BT', '到达收货点(包裹已入库)', null], ['BT', 'Flight arrival', 'BT'],
      ['CN', 'Arrived at the receiving point', 'CN'], ['HK', 'Arrived at the receiving point', 'HK'], ['SZ', 'Arrived at the receiving point', 'SZ'],
      ['GZ', 'Arrived at the receiving point', 'GZ'], ['Example Town', 'Arrived at the receiving point', 'Example Town'], ['Example Town, BT', 'Arrived at the receiving point', 'Example Town, BT'],
    ] as const) expect(shown(location, description), `${location} ${description}`).toBe(place);
    expect(shown('BT', 'Accepted', '到达收货点')).toBeNull();
  });

  it('drop the labels a line writes for a place, alone or beside a town or a country', () => {
    const shown = (location: string) => normalizeCarrierResult({ status: 'in_transit', events: [{ time: '2026-01-02T10:00:00Z', description: 'In transport', location }] }).events![0]!.location ?? null;
    for (const [location, place] of [
      ['Delivery Location', null], ['Linehaul Agent', null], ['InPost', null], ['Available after logging in', null], ['PostNord', null], ['Relais Pickup', null], ['Air carrier', null], ['www.chronopost.fr small', null], ['null, unknown', null],
      ['C.BAY001', null], ['MU DE GUO QING GUAN WAN CHENG', null], ['Bay Example', 'Bay Example'],
      // What stands between two names of a sentence is no place; a town closed by such a bracket is.
      ['】. Please collect your parcel promptly at 【', null], ['【Example Town】', '【Example Town】'],
      ['US, Example Town, Delivery Location', 'US, Example Town'], ['Delivery Location Example Town', 'Example Town'], ['IT, Linehaul Agent', 'IT'],
      ['US, SYSTEM', 'US'], ['Example Town, N/A, ES', 'Example Town, ES'], ['Example Airport -', 'Example Airport'], ['EXAMPLE TOWN()', 'EXAMPLE TOWN'],
      ['Example Town, NJ 00000 NJ 00000', 'Example Town, NJ 00000'],
      // A place that only holds one of those words stays whole.
      ['Example Town InPost', 'Example Town InPost'], ['PostNord Example Town', 'PostNord Example Town'], ['Relais Pickup Example', 'Relais Pickup Example'], ['Example Town - North', 'Example Town - North'], ['Delivery Locations Ltd', 'Delivery Locations Ltd'],
    ] as const) expect(shown(location), location).toBe(place);
  });

  it('name J&T Express Germany\'s sites by the town its rows give beside the code, and give an unnamed site no place', () => {
    const shown = (rows: readonly (readonly [string, string])[]) => normalizeCarrierResult({ status: 'in_transit', events: rows.map(([description, location]) =>
      ({ time: '2026-01-02T10:00:00Z', description, location })) }).events!.map((event) => event.location ?? null);
    expect(shown([
      ['Ihr Paket wurde erfolgreich zugestellt.', 'C.BAW000'],
      ['Ihre Sendung ist zu [C.BAW000] zurückgekehrt.', 'C.BAW000'],
      ['【Sampletown, Stadtkreis】[C.BAW000] [Recipient not found]', 'C.BAW000'],
      ['Die Sendung von 【C.HES000】 in 【Region Exampletown】 ist unterwegs zur Zustellung.', 'C.HES000'],
      ['【Exampletown】Die Sendung hat【C.HES000】verlassen. Weiterversand nach【Sample HUB】.', 'C.HES000'],
      ['Die Rücksendung wurde bei 【Exampletown】【BAY000】 erfasst.', 'BAY000'],
      // J&T UK's rows, in English, name no German site.
      ['【Exampletown】Parcel arrived at【C.LON000】.', 'C.LON000'],
      ['【Exampletown】Die Sendung ist bei【Sample HUB】 angekommen.', 'Sample HUB'],
      ['Out for delivery', 'C.NRW000'], ['Out for delivery', 'ABC000'],
    ])).toEqual(['Sampletown, DE', 'Sampletown, DE', 'Sampletown, DE', 'Exampletown, DE', 'Exampletown, DE', 'Exampletown, DE', null, 'Sample HUB', null, 'ABC000']);
  });

  it.each([
    // A depot's code says no town; a large shipper's site is in the city its code names, as the hub is.
    ['D.MEL000', null], ['D.BNE000', null], ['BNE.VIP', 'Brisbane, AU'], ['MEL.VIP', 'Melbourne, AU'], ['BRISBANE-HUB', 'BRISBANE-HUB'], ['ABC.VIP', 'ABC.VIP'],
  ] as const)('read J&T Express Australia\'s site code %s as %s', (location, place) => {
    expect(normalizeCarrierResult({ status: 'in_transit', events: [{ time: '2026-01-02T10:00:00Z', description: 'Your parcel is out for delivery.', location }] })
      .events![0]!.location ?? null).toBe(place);
  });

  it.each([
    // SwiftX's site codes, without or with the town they stand in, and the country Ship24 brackets.
    ['LA_IRV Warehouse', null], ['EWR_CT_Warehouse', null], ['ORDC Warehouse', null], ['LA_POT Warehouse 00000', null], ['LA_COI Warehouse, US', 'US'],
    ['EWR_BK Warehouse, EXAMPLE TOWN, NY, 00000, [US]', 'EXAMPLE TOWN, NY, 00000'], ['US, EXAMPLE TOWN, LA_LAS Warehouse', 'US, EXAMPLE TOWN'],
    ['EWR_BOS Warehouse EXAMPLE TOWN 00000', 'EXAMPLE TOWN 00000'], ['LAX HUB, EXAMPLE TOWN, CA, 00000, [US]', 'LAX HUB, EXAMPLE TOWN, CA, 00000'],
    // Lists, countries and prefixes a line writes ahead of the place.
    ['1) Example Center', 'Example Center'], ['CN.CNE Example Sort Facility', 'CNE Example Sort Facility'], ['CN.Example Airport - China', 'Example Airport - China'],
    ['dalla sede operativa di EXAMPLE (MI),IT', 'EXAMPLE (MI), IT'], ['dalla sede operativa di EXAMPLE (MI)', 'EXAMPLE (MI)'],
    ['dalla sede operativa di Centro Operativo Postale', null], ['Centro Operativo Postale,IT', 'IT'], ['Destination Country', null], ['YTO GLOBAL', null], ['DHL Parcel Service', null],
    ['，China', 'China'], ['Canada/ON/Example Town', 'Example Town, ON'], ['lle-de-France, France', 'Île-de-France, France'],
    // One country named twice.
    ['Germany,DEU', 'Germany'], ['Czech republic,CZE', 'Czech republic'], ['CN,China', 'China'], ['BELGIUM, BE', 'BELGIUM'], ['US, US', 'US'],
    ['EXAMPLE TOWN 0 SE', 'EXAMPLE TOWN SE'], ['Example Town USA US', 'Example Town, US'], ['Example Town IL USA US', 'Example Town, IL, US'],
  ])('reads %s as %s', (location, place) => {
    const shown = (text: string) => normalizeCarrierResult({ status: 'in_transit', events: [{ time: '2026-01-02T10:00:00Z', description: 'In transport', location: text }] }).events![0]!.location ?? null;
    expect(shown(location)).toBe(place);
    if (place) expect(shown(place)).toBe(place);
  });

  it.each([
    // China Post's offices of exchange, by their city; one no city is known for has no place.
    ['GZSGJHHJ', 'Guangzhou'], ['AS-CDSGJHHJ', 'Chengdu'], ['Office - NBSGJHHJ', 'Ningbo'], ['China HZSGJHHJ (HZSGJHHJ)', 'Hangzhou'],
    ['China, Hzsgjhhj', 'Hangzhou'], ['Китай GDSSZSGJHHJ (GDSSZSGJHHJ)', 'Shenzhen'], ['AS-SDSYTSGJHHJ', 'Yantai'], ['ZSSGJHHJ', 'Changsha'], ['XXSGJHHJ', null],
    // A Brazilian post office's code and China Post's handling site.
    ['BRSC000', 'Brazil'], ['DFHW', null],
    // A partner's facility, a processing centre and names a column cuts give their town.
    ['JERSEY POST LIMITED FACILITY, JERSEY F', 'JERSEY'], ['CANADA POST CORPORATION FACILITY, TORONTO-A', 'TORONTO'], ['CANADA POST CORPORATION FACILITY, MONTREAL', 'MONTREAL'],
    ['GUANGZHOU EM', 'GUANGZHOU'], ['GUANGZHOU EMS', 'GUANGZHOU EMS'], ['gb,psc example town', 'Example Town, GB'],
    ['The carrier, United States', 'United States'], ['0', null], ['00', null], ['0 Example Street', '0 Example Street'],
    // The remainder of a country's name.
    ['Netherlands (Kingdom of the)', 'Netherlands'], ['Netherlands (Kingdom of the) Example Town', 'Netherlands Example Town'],
    ['United States of America (the), EXAMPLE TOWN', 'EXAMPLE TOWN, United States of America'], ['Russian Federation (the) - EXAMPLE PCI', 'Russian Federation - EXAMPLE PCI'],
    ['Moldova (the Republic of) - EXAMPLE PEA', 'Moldova (the Republic of) - EXAMPLE PEA'],
    // One place twice, and China in full.
    ['HONG KONG - HONG KONG', 'HONG KONG'], ['Buenos Aires, Buenos Aires', 'Buenos Aires'], ['SHIZUOKA, SHIZUOKA', 'SHIZUOKA'], ['SZX SZX', 'SZX'],
    ['EXAMPLE HUB PPDC EXAMPLE HUB PPDC', 'EXAMPLE HUB PPDC'], ['Pago Pago', 'Pago Pago'], ['Baden-Baden', 'Baden-Baden'], ['JAKARTA, DKI JAKARTA', 'JAKARTA, DKI JAKARTA'],
    ["Mainland China, People's Republic of China", 'China'], ["ZHEJIANG PROVINCE - THE PEOPLE'S REPUBLIC OF CHINA", 'ZHEJIANG PROVINCE - CHINA'], ['China VR', 'China'],
  ])('reads the post\'s code or country %s as %s', (location, place) => {
    const shown = (text: string) => normalizeCarrierResult({ status: 'in_transit', events: [{ time: '2026-01-02T10:00:00Z', description: 'In transport', location: text }] }).events![0]!.location ?? null;
    expect(shown(location)).toBe(place);
    if (place) expect(shown(place)).toBe(place);
  });

  it.each(['CVG Warehouse', 'CMH Warehouse, EXAMPLE TOWN, OH', 'Example Warehouse', 'LAX HUB', 'IC.EXAMPLEDONG', 'PT.EXAMPLE', 'Singapore, SG', 'Hong Kong, HK',
    'Luxembourg, LU', 'China, TX', 'CA, US', 'Example Town USA', 'Example Town, US', 'Canada', 'Example(N0.6) Distribution Center', 'Example Town，IN，00000'])(
    'keeps %s as it is', (location) => {
      expect(normalizeCarrierResult({ status: 'in_transit', events: [{ time: '2026-01-02T10:00:00Z', description: 'In transport', location }] }).events![0]!.location).toBe(location);
    });
});

describe('recipient actions', () => {
  it('flags a scan whose customs wording asks the recipient to act, and keeps a carrier\'s own flag', () => {
    const events = normalizeCarrierResult({ status: 'in_transit', events: [
      { time: '2026-01-03T10:00:00Z', description: 'Necessidade de informar CPF/CNPJ do destinatário' },
      { time: '2026-01-03T09:00:00Z', description: 'Duties or taxes are due — pay online', recipient_action: 'duties' },
      { time: '2026-01-03T08:00:00Z', description: 'Customs clearance', recipient_action: 'sign' },
      { time: '2026-01-03T07:00:00Z', description: 'Awaiting payment' },
    ] }).events!;
    expect(events.map((event) => event.recipient_action ?? null)).toEqual(['tax_id', 'duties', null, null]);
    expect(events[2]).not.toHaveProperty('recipient_action');
  });
});

describe('wrong addresses', () => {
  it('flags a scan that says the address is wrong, or an adapter that knows, unless the parcel is on its way back', () => {
    const events = normalizeCarrierResult({ status: 'in_transit', events: [
      { time: '2026-01-03T10:00:00Z', description: 'Wrong address' },
      { time: '2026-01-03T09:00:00Z', description: 'Not delivered, code 12', address_problem: true },
      { time: '2026-01-03T08:00:00Z', description: 'Wrong address', return_state: 'under_way' },
      { time: '2026-01-03T07:00:00Z', description: 'Sorted', address_problem: 'no' as unknown as true },
    ] }).events!;
    expect(events.map((event) => event.address_problem ?? null)).toEqual([true, true, null, null]);
    expect(events[0]).not.toHaveProperty('recipient_action');
    expect(events[3]).not.toHaveProperty('address_problem');
  });
});

describe('a delivery day to book', () => {
  it('flags a scan after which the parcel waits for its recipient to book a day, or an adapter that knows, unless it is on its way back', () => {
    const events = normalizeCarrierResult({ status: 'in_transit', events: [
      { time: '2026-01-03T10:00:00Z', description: 'Livraison reportée, prise de rendez-vous nécessaire' },
      { time: '2026-01-03T09:00:00Z', description: 'Not delivered, code 14', appointment_needed: true },
      { time: '2026-01-03T08:00:00Z', description: 'Livraison reportée, prise de rendez-vous nécessaire', return_state: 'under_way' },
      { time: '2026-01-03T07:00:00Z', description: 'Sorted', appointment_needed: 'no' as unknown as true },
    ] }).events!;
    expect(events.map((event) => event.appointment_needed ?? null)).toEqual([true, true, null, null]);
    expect(events[0]).not.toHaveProperty('recipient_action');
    expect(events[3]).not.toHaveProperty('appointment_needed');
  });
});

describe('a summary without a stage', () => {
  const scans = [
    { time: '2026-01-05T10:00:00+01:00', description: 'Synthetic customs step the carrier left unstaged' },
    { time: '2026-01-03T09:00:00+01:00', description: 'Held at customs', stage: 'customs', stage_source: 'carrier_map' },
    { time: '2026-01-02T08:00:00+01:00', description: 'Arrived at the office of exchange', stage: 'in_transit' },
  ];

  it('takes the newest scan that has a stage, whichever way the carrier lists them', () => {
    for (const events of [scans, [...scans].reverse()]) {
      const result = { status: 'unknown', last_status_text: scans[0]!.description, events } as const;
      expect(resultStage(result)).toBe('customs');
      expect(resolveResult(result)).toMatchObject({ status: 'unknown', current_stage: 'customs' });
    }
  });

  it('orders an instant and a wall clock without a zone the same whatever the host\'s zone', () => {
    const zone = process.env.TZ;
    const accepted = { time: '2026-01-02T08:00:00Z', description: 'Accepted', stage: 'accepted' };
    const out = { local_time: '2026-01-02T08:00:00', description: 'Out for delivery', stage: 'out_for_delivery' };
    const older = { local_time: '2026-01-01T09:00:00', description: 'Arrived', stage: 'in_transit' };
    // Written with a space, an hour before `out`: read in New York's zone it would come after it.
    const spaced = { local_time: '2026-01-02 07:00', description: 'Sorted', stage: 'in_transit' };
    const seen: unknown[][] = [];
    const parsed = new Set<number>();
    try {
      for (const host of ['UTC', 'Europe/Zurich', 'America/New_York']) {
        process.env.TZ = host;
        // The host reads an offset-free clock in its own zone.
        parsed.add(Date.parse(out.local_time));
        seen.push([[out, accepted], [accepted, out], [out, older, accepted], [accepted, older, out], [out, spaced, accepted],
          [accepted, spaced, out]].map((events) => resultStage({ status: 'unknown', events })));
      }
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
    expect(parsed.size).toBe(3);
    // Newest first, unless the wall clocks show the answer lists its scans oldest first.
    for (const stages of seen) {
      expect(stages).toEqual(['out_for_delivery', 'accepted', 'out_for_delivery', 'out_for_delivery', 'out_for_delivery', 'out_for_delivery']);
    }
  });

  it('keeps a stage the carrier gave, and borrows no delivery or return the newer scans may have undone', () => {
    expect(resultStage({ status: 'unknown', current_stage: 'in_transit', events: scans })).toBe('in_transit');
    expect(resultStage({ status: 'unknown', events: [scans[0]!] })).toBeNull();
    const delivered = { ...scans[1]!, description: 'Delivered', stage: 'delivered' };
    expect(resultStage({ status: 'unknown', events: [scans[0]!, delivered] })).toBeNull();
  });
});

describe('the courier of a parcel that has left them', () => {
  const COURIER = { courier_name: 'Example Courier', courier_phone: '+31 6 00000000' };
  const scan = (stage: string | undefined, time: string, more: { return_state?: string; location?: string } = {}) => ({ time, description: `Synthetic ${stage ?? 'scan'}`, ...(stage ? { stage } : {}), ...more });
  const named = (stage: string, ...events: ReturnType<typeof scan>[]) => {
    const { courier_name, courier_phone } = normalizeCarrierResult({ status: 'unknown', current_stage: stage, ...COURIER, events });
    return { courier_name, courier_phone };
  };
  const round = scan('out_for_delivery', '2026-03-02T08:00:00+01:00');
  const GONE = { courier_name: undefined, courier_phone: undefined };

  it('is no longer told once the parcel goes back, or has moved on since the round', () => {
    expect(named('returned', scan('returned', '2026-03-05T10:00:00+01:00'), round)).toEqual(GONE);
    expect(named('exception', scan('exception', '2026-03-03T10:00:00+01:00', { return_state: 'under_way' }), round)).toEqual(GONE);
    expect(named('in_transit', scan('in_transit', '2026-03-02T19:00:00+01:00'), scan('failed_attempt', '2026-03-02T15:00:00+01:00'), round)).toEqual(GONE);
    // Scans oldest first, by their instants.
    expect(named('in_transit', round, scan('in_transit', '2026-03-02T19:00:00+01:00'))).toEqual(GONE);
    expect(normalizeCarrierResult({ status: 'in_transit', current_stage: 'returned', courier_phone: '+31 6 00000000' })).not.toHaveProperty('courier_phone');
  });

  it('stays through the round, a missed attempt, a new round and the delivery', () => {
    expect(named('out_for_delivery', round)).toEqual(COURIER);
    expect(named('failed_attempt', scan('failed_attempt', '2026-03-02T15:00:00+01:00'), round)).toEqual(COURIER);
    const again = [scan('out_for_delivery', '2026-03-03T08:00:00+01:00'), scan('in_transit', '2026-03-02T19:00:00+01:00'), round];
    expect(named('out_for_delivery', ...again)).toEqual(COURIER);
    expect(named('delivered', scan('delivered', '2026-03-03T12:00:00+01:00'), ...again)).toEqual(COURIER);
    // A history that scans on after the delivery, as a proof uploaded at the depot.
    expect(named('delivered', scan('in_transit', '2026-03-03T19:00:00+01:00'), scan('delivered', '2026-03-03T12:00:00+01:00'), round)).toEqual(COURIER);
  });

  it('is no longer told by a summary without scans that the carrier takes back', () => {
    const summary = (more = {}) => normalizeCarrierResult({ status: 'exception', current_stage: 'exception', ...COURIER, ...more });
    expect(summary({ return_state: 'under_way' })).not.toHaveProperty('courier_name');
    expect(summary({ return_state: 'under_way' })).not.toHaveProperty('courier_phone');
    expect(summary()).toMatchObject(COURIER);
    // The scans without a state of their own leave it to the carrier's; one that calls the return off ends it.
    expect(normalizeCarrierResult({ status: 'exception', current_stage: 'exception', return_state: 'under_way', ...COURIER, events: [scan('exception', '2026-03-03T10:00:00+01:00'), round] }))
      .not.toHaveProperty('courier_name');
    expect(normalizeCarrierResult({ status: 'exception', current_stage: 'exception', return_state: 'under_way', ...COURIER, events: [scan('exception', '2026-03-03T10:00:00+01:00', { return_state: 'called_off' }), round] }))
      .toMatchObject(COURIER);
  });

  it('stays while the answer names them in words that don’t tell it is the courier, which a host hides by this field', () => {
    const back = scan('in_transit', '2026-03-02T19:00:00+01:00');
    const [name, phone] = [{ ...GONE, courier_name: 'Example Courier' }, { ...GONE, courier_phone: '500 000 000' }];
    const spoken = (description: string, courier = COURIER.courier_name) => {
      const answer = normalizeCarrierResult({ status: 'unknown', current_stage: 'in_transit', ...COURIER, courier_name: courier, events: [back, { ...round, description }] });
      return { courier_name: answer.courier_name, courier_phone: answer.courier_phone };
    };
    expect(spoken('Example Courier took it along')).toEqual(name);
    expect(spoken('EXAMPLE COURIER took it along')).toEqual(name);
    expect(spoken('示例某今天带走了', '示例某')).toEqual({ ...GONE, courier_name: '示例某' });
    // Words the shared check finds, and a name that is only part of another word.
    expect(spoken('Courier: Example Courier')).toEqual(GONE);
    expect(spoken('Out for Delivery', 'Li')).toEqual(GONE);
    // A delivery's words, which a host replaces for everybody but the owner.
    expect(named('returned', scan('returned', '2026-03-05T10:00:00+01:00'), { ...scan('delivered', '2026-03-02T12:00:00+01:00'), description: 'Example Courier left it' }, round)).toEqual(GONE);
    // The place of a scan, and the status line.
    expect(named('in_transit', back, scan('out_for_delivery', '2026-03-02T08:00:00+01:00', { location: 'Example Courier' }))).toEqual(name);
    expect(normalizeCarrierResult({ status: 'unknown', current_stage: 'in_transit', last_status_text: 'With Example Courier', ...COURIER, events: [back, round] }).courier_name).toBe('Example Courier');

    // Their telephone, unless its own shape tells a host that it is one.
    const called = (description: string, courier_phone: string) => {
      const answer = normalizeCarrierResult({ status: 'unknown', current_stage: 'in_transit', courier_phone, events: [back, { ...round, description }] });
      return { courier_name: answer.courier_name, courier_phone: answer.courier_phone };
    };
    expect(called('Rider 500 000 000', '500 000 000')).toEqual(phone);
    expect(called('Call 0500 000 000', '0500 000 000')).toEqual(GONE);
    expect(called('Call +31 6 00000000', '+31 6 00000000')).toEqual(GONE);
    expect(called('请致电13000000000', '13000000000')).toEqual({ ...GONE, courier_phone: '13000000000' });
  });

  it('stays when no scan shows a round, as a driver named ahead of it', () => {
    expect(named('in_transit', scan('in_transit', '2026-03-02T06:00:00+01:00'), scan('accepted', '2026-03-01T10:00:00+01:00'))).toEqual(COURIER);
    expect(named('in_transit')).toEqual(COURIER);
  });
});

describe('the pickup point of a delivered parcel', () => {
  const POINT = 'Example Parcel Shop\nExample Street 1\n1000 Example Town';
  const scan = (stage: string | undefined, time: string) => ({ time, description: `Synthetic ${stage ?? 'scan'}`, ...(stage ? { stage } : {}) });
  const delivered = (...events: ReturnType<typeof scan>[]) => normalizeCarrierResult({
    status: 'delivered', current_stage: 'delivered', pickup_point: POINT, events });

  it('is dropped after a door delivery the parcel went out for after waiting there', () => {
    const result = delivered(scan('delivered', '2026-03-04T15:00:00+01:00'), scan('out_for_delivery', '2026-03-04T08:00:00+01:00'),
      scan('ready_for_pickup', '2026-03-02T10:00:00+01:00'), scan('in_transit', '2026-03-01T10:00:00+01:00'));
    expect(result).not.toHaveProperty('pickup_point');
    // A notice or a problem report between moves nothing; neither does a second delivery scan.
    expect(delivered(scan('delivered', '2026-03-04T15:05:00+01:00'), scan('delivered', '2026-03-04T15:00:00+01:00'),
      scan('pending', '2026-03-04T12:00:00+01:00'), scan('exception', '2026-03-04T11:00:00+01:00'),
      scan('out_for_delivery', '2026-03-04T08:00:00+01:00'), scan('ready_for_pickup', '2026-03-02T10:00:00+01:00')))
      .not.toHaveProperty('pickup_point');
    // A status alone, without a current stage, still says delivered.
    expect(normalizeCarrierResult({ status: 'delivered', pickup_point: POINT,
      events: [scan('delivered', '2026-03-04T15:00:00+01:00'), scan('out_for_delivery', '2026-03-04T08:00:00+01:00')] }))
      .not.toHaveProperty('pickup_point');
  });

  it('reads scans oldest first by their instants', () => {
    expect(delivered(scan('ready_for_pickup', '2026-03-02T10:00:00+01:00'), scan('out_for_delivery', '2026-03-04T08:00:00+01:00'),
      scan('delivered', '2026-03-04T15:00:00+01:00'))).not.toHaveProperty('pickup_point');
    expect(delivered(scan('out_for_delivery', '2026-03-02T08:00:00+01:00'), scan('ready_for_pickup', '2026-03-02T10:00:00+01:00'),
      scan('delivered', '2026-03-04T15:00:00+01:00')).pickup_point).toBe(POINT);
  });

  it('stays where the parcel was collected', () => {
    expect(delivered(scan('delivered', '2026-03-04T15:00:00+01:00'), scan('pending', '2026-03-03T09:00:00+01:00'),
      scan('ready_for_pickup', '2026-03-02T10:00:00+01:00'), scan('out_for_delivery', '2026-03-02T08:00:00+01:00')).pickup_point).toBe(POINT);
    // A point-delivery service whose collection follows a transit scan.
    expect(delivered(scan('delivered', '2026-03-04T15:00:00+01:00'), scan('in_transit', '2026-03-02T10:00:00+01:00')).pickup_point).toBe(POINT);
  });

  it('stays as the carrier gave it when the scans prove no door delivery', () => {
    // Nothing moved, or no scan is known.
    expect(delivered(scan('delivered', '2026-03-04T15:00:00+01:00'), scan('registered', '2026-03-01T10:00:00+01:00')).pickup_point).toBe(POINT);
    expect(delivered().pickup_point).toBe(POINT);
    // A scan without a stage may have been the arrival at the point.
    expect(delivered(scan('delivered', '2026-03-04T15:00:00+01:00'), scan(undefined, '2026-03-04T12:00:00+01:00'),
      scan('out_for_delivery', '2026-03-04T08:00:00+01:00')).pickup_point).toBe(POINT);
    // Local clocks keep the order given; a movement listed before the delivery leaves it in doubt.
    expect(delivered(scan('out_for_delivery', '2026-03-04T08:00:00'), scan('delivered', '2026-03-04T15:00:00')).pickup_point).toBe(POINT);
    expect(delivered(scan('delivered', '2026-03-04T15:00:00'), scan('out_for_delivery', '2026-03-04T08:00:00'))).not.toHaveProperty('pickup_point');
    // A parcel not yet delivered keeps it.
    expect(normalizeCarrierResult({ status: 'out_for_delivery', current_stage: 'out_for_delivery', pickup_point: POINT,
      events: [scan('out_for_delivery', '2026-03-04T08:00:00+01:00'), scan('ready_for_pickup', '2026-03-02T10:00:00+01:00')] }).pickup_point).toBe(POINT);
  });
});

describe('scans dated alike', () => {
  const at = (time: string, description: string) => ({ time, description });
  const orders = (...events: Array<{ time: string; description: string }>) =>
    normalizeCarrierResult({ events }).events!.map((event) => [event.description, event.tie_order ?? null]);

  it('are numbered from the oldest in the order the answer lists them, newest first or last', () => {
    expect(orders(at('2026-03-04T10:00:00Z', 'Out'), at('2026-03-03T17:52:00Z', 'Departed'), at('2026-03-03T17:52:00.000Z', 'Arrived'),
      at('2026-03-02T08:00:00Z', 'Posted'))).toEqual([['Out', null], ['Departed', 1], ['Arrived', 0], ['Posted', null]]);
    expect(orders(at('2026-03-02T08:00:00Z', 'Posted'), at('2026-03-03T17:52:00Z', 'Arrived'), at('2026-03-03T17:52:00Z', 'Departed'),
      at('2026-03-04T10:00:00Z', 'Out'))).toEqual([['Posted', null], ['Arrived', 0], ['Departed', 1], ['Out', null]]);
    // A wall clock without a zone compares with the answer's other wall clocks.
    expect(orders(at('2026-03-04T10:00:00', 'Out'), at('2026-03-03T17:52:00', 'Departed'), at('2026-03-03T17:52:00', 'Arrived')))
      .toEqual([['Out', null], ['Departed', 1], ['Arrived', 0]]);
    // It never ties with an instant, whatever the host's zone.
    expect(orders(at('2026-03-04T10:00:00Z', 'Out'), at('2026-03-03T17:52:00', 'Departed'), at('2026-03-03T17:52:00Z', 'Arrived')))
      .toEqual([['Out', null], ['Departed', null], ['Arrived', null]]);
  });

  it('are not numbered when the answer does not say which way it lists its scans', () => {
    expect(orders(at('2026-03-03T17:52:00Z', 'Departed'), at('2026-03-03T17:52:00Z', 'Arrived'))).toEqual([['Departed', null], ['Arrived', null]]);
    expect(orders(at('2026-03-02T08:00:00Z', 'A'), at('2026-03-03T17:52:00Z', 'B'), at('2026-03-03T17:52:00Z', 'C'), at('2026-03-01T08:00:00Z', 'D')))
      .toEqual([['A', null], ['B', null], ['C', null], ['D', null]]);
  });

  it('take no number an adapter gave', () => {
    const events = normalizeCarrierResult({ events: [{ time: '2026-03-04T10:00:00Z', tie_order: 3 }, { time: '2026-03-03T10:00:00Z' }] }).events!;
    expect(events.map((event) => event.tie_order ?? null)).toEqual([null, null]);
  });
});

describe('timed positions', () => {
  it('keep a mark set to true and drop any other value', () => {
    const events = normalizeCarrierResult({ events: [
      { time: '2026-03-04T10:00:00Z', description: 'Near a city', timed_position: true },
      { time: '2026-03-04T06:00:00Z', description: 'Near a city', timed_position: 'yes' },
      { time: '2026-03-04T02:00:00Z', description: 'Near a city', timed_position: false },
      { time: '2026-03-03T22:00:00Z', description: 'Loaded' },
    ] }).events!;
    expect(events.map((event) => event.timed_position ?? null)).toEqual([true, null, null, null]);
    expect(events.slice(1).some((event) => 'timed_position' in event)).toBe(false);
  });
});

describe('scans the scraper staged', () => {
  it('marks a scan the adapter left without a stage, and only that one, across a second resolution', () => {
    const resolved = resolveResult({ status: 'in_transit', events: [
      { time: '2026-11-03T10:00:00Z', description: 'Delivery was not possible' },
      { time: '2026-11-02T10:00:00Z', description: 'Zzz qqq' },
      { time: '2026-11-01T10:00:00Z', description: 'Delivery was not possible', stage: 'failed_attempt', stage_source: 'wording:en' },
      { time: '2026-10-31T10:00:00Z', description: 'Parcel registered', stage: 'registered', stage_source: 'carrier_map', stage_inferred: true },
    ] });
    expect(resolved.events.map((event) => [event.stage, event.stage_source, event.stage_inferred])).toEqual([
      ['failed_attempt', resolved.events[0]!.stage_source, true],
      ['in_transit', 'none', true],
      ['failed_attempt', 'wording:en', undefined],
      ['registered', 'carrier_map', undefined],
    ]);
    expect(resolved.events[0]!.stage_source).toMatch(/^wording:/);
    expect(resolved.events[2]).not.toHaveProperty('stage_inferred');
    // A lookup resolves a merged answer again: the scraper's guess stays marked, a stage set since does not.
    const again = resolveResult({ ...resolved, events: [...resolved.events, { ...resolved.events[1]!, stage: 'delivered' }] });
    expect(again.events.map((event) => event.stage_inferred)).toEqual([true, true, undefined, undefined, undefined]);
  });
});

describe('the last day to collect a waiting parcel', () => {
  const waiting = { status: 'in_transit', current_stage: 'ready_for_pickup', events: [] };

  it('is a calendar day or a moment with its offset', () => {
    for (const pickup_deadline of ['2026-03-09', '2026-03-09T18:00:00+01:00', '2026-03-09T17:00:00Z']) {
      expect(normalizeCarrierResult({ ...waiting, pickup_deadline }).pickup_deadline).toBe(pickup_deadline);
    }
    for (const pickup_deadline of ['', '2026-02-30', '09.03.2026', '2026-03-09T18:00:00', '7 days', 7, null]) {
      expect(normalizeCarrierResult({ ...waiting, pickup_deadline })).not.toHaveProperty('pickup_deadline');
    }
  });

  it('stands only while the parcel waits', () => {
    const pickup_deadline = '2026-03-09';
    for (const current_stage of ['in_transit', 'out_for_delivery', 'delivered', 'returned']) {
      expect(normalizeCarrierResult({ ...waiting, current_stage, pickup_deadline })).not.toHaveProperty('pickup_deadline');
    }
    expect(normalizeCarrierResult({ status: 'delivered', events: [], pickup_deadline })).not.toHaveProperty('pickup_deadline');
    // Without a stage of the adapter's own, the newest scan's decides.
    const scan = (stage: string) => ({ status: 'unknown', pickup_deadline, events: [{ time: '2026-03-02T10:00:00+01:00', description: 'Synthetic scan', stage }] });
    expect(resolveResult(scan('ready_for_pickup')).pickup_deadline).toBe(pickup_deadline);
    expect(resolveResult(scan('delivered'))).not.toHaveProperty('pickup_deadline');
  });
});

describe('who brings the parcel and where it is left', () => {
  it('keeps the courier, their telephone and the note as plain words, and none that says nothing', () => {
    expect(normalizeCarrierResult({ status: 'out_for_delivery', courier_name: 'Ann&nbsp;Example', courier_phone: '000 000 001', delivery_note: 'Behind the <b>shed</b>' }))
      .toMatchObject({ courier_name: 'Ann Example', courier_phone: '000 000 001', delivery_note: 'Behind the shed' });
    const nothing = normalizeCarrierResult({ status: 'out_for_delivery', courier_name: '***', courier_phone: '-', delivery_note: '.' });
    for (const field of ['courier_name', 'courier_phone', 'delivery_note'] as const) expect(nothing[field]).toBeUndefined();
    expect(() => normalizeCarrierResult({ courier_phone: 1 })).toThrow('invalid courier phone');
  });
});
