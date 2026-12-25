import { describe, expect, it } from 'vitest';
import { finishAdapterAnswer } from '../adapter/run.js';
import type { CarrierResult } from '../result/index.js';
import { deliveryHandoff } from './handoff.js';
import { withScannedPartner } from './scannedPartner.js';

const copied = (country: string, ...descriptions: string[]): CarrierResult => ({ status: 'in_transit', destination_country: country,
  events: descriptions.map((description, index) => ({ description, time: `2026-01-0${9 - index}T10:00:00Z` })) });
const named = (origin: string, country: string, ...descriptions: string[]) => withScannedPartner(origin, copied(country, ...descriptions)).delivery_carrier;

describe('the courier a forwarder’s copied scans are from', () => {
  it('names the courier by the sentences it writes of itself, where it works', () => {
    for (const [country, description, courier] of [
      ['US', 'Arrived at USPS Facility', 'usps'],
      ['US', 'Accepted at USPS Regional Origin Facility', 'usps'],
      ['US', 'USPS Awaiting Item, Shipping Label Created', 'usps'],
      ['US', 'U.S. Postal Service, The goods are in transit', 'usps'],
      ['PR', 'Departed USPS Facility', 'usps'],
      ['ES', 'Shipment information sent to FedEx', 'fedex'],
      ['US', '货件信息已发送给 FedEx', 'fedex'],
      ['US', 'On FedEx vehicle for delivery', 'fedex'],
      ['PT', 'Pendiente de recepción en CTT Express, Ya tenemos todos los detalles de tu envío.', 'ctt-express'],
      ['DE', 'THE SHIPMENT IS IN TRANSIT TO DHL', 'dhl'],
      ['DE', '【iMile Example DC Center】Parcel shipped to【Example01】.', 'imile'],
      ['DE', 'In Transit, Your order has been shipped from iMile Example DC Center.', 'imile'],
      ['DE', 'Die Sendung wurde Hermes elektronisch angekündigt.', 'hermes-de'],
      ['GB', 'Parcel accepted by Evri gateway', 'evri-uk'],
      ['IT', 'In transit along Poste Italiane’s logistic network', 'poste-italiane'],
      ['FR', 'Votre Colissimo est en cours de traitement sur le site de tri local.', 'la-poste'],
      ['FR', 'Your package is in transit to Colis Privé', 'colis-prive'],
      ['US', 'Arrived at GOFO Regional Hub', 'gofo'],
      ['FR', 'Arrived at GOFO Regional Destination Facility', 'gofo-fr'],
      ['AU', 'Shipping information received by Australia Post', 'australia-post'],
      ['CA', 'Shipment picked up by Canada Post', 'canada-post'],
      ['EE', 'Parcel was picked up in DPD terminal.', 'dpd-group'],
      ['PL', 'The parcel was handed over to GLS.', 'gls-pl'],
      ['DE', 'Die Auftragsdaten für diese Sendung wurden elektronisch an J&T Express übermittelt', 'j-and-t-de'],
      ['GB', 'Your parcel is on its way to InPost. Please check back for updates', 'inpost'],
    ] as const) expect(named('shouwu', country, 'Out for delivery', description, 'Departed from sorting center'), description).toBe(courier);
  });

  it('names nobody by a sentence another courier writes too, or by one that only mentions the courier', () => {
    // UPS Mail Innovations writes it for parcels USPS delivers.
    expect(named('jrt', 'US', 'Shipper created a label, UPS has not received the package yet.')).toBeUndefined();
    expect(named('jcex', 'US', 'Delivery scheduled via Example Ground, not US Postal Service')).toBeUndefined();
    // DHL Paket hands its parcels to other countries on.
    expect(named('jrt', 'PL', 'The instruction data for this shipment have been provided by the sender to DHL electronically')).toBeUndefined();
    expect(named('shouwu', 'DE', 'Arrived at USPS Facility')).toBeUndefined();
  });

  it('takes the newest courier of a parcel two of them scanned', () => {
    expect(named('shouwu', 'US', 'Arrived at USPS Facility', 'Departed GOFO Regional Hub')).toBe('usps');
  });

  it('leaves alone a partner already named, a parcel without a destination and a carrier that forwards nothing from China', () => {
    const result = copied('US', 'Arrived at USPS Facility');
    expect(withScannedPartner('shouwu', result)).toMatchObject({ delivery_carrier: 'usps', delivery_carrier_source: 'scans' });
    for (const [origin, other] of [['shouwu', { ...result, delivery_carrier: 'gofo' }], ['shouwu', { ...result, destination_country: undefined }], ['usps', result], ['globalpost', result]] as const) {
      expect(withScannedPartner(origin, other)).toBe(other);
    }
    expect(finishAdapterAnswer('whatsship', result).delivery_carrier).toBe('usps');
  });

  it('names the courier of a number told without its carrier only when the number is of its shape', () => {
    const fedex = { ...copied('NO', 'Arrived at FedEx hub'), delivery_tracking_number: '123456789012' };
    expect(withScannedPartner('js-express', fedex).delivery_carrier).toBe('fedex');
    const other = { ...fedex, delivery_tracking_number: 'EXAMPLE000000001' };
    expect(withScannedPartner('js-express', other)).toBe(other);
  });
});

describe('the hand-off of a courier known by its scans', () => {
  it('asks it about a number the reply gives, never about the forwarder’s own', () => {
    const answer = finishAdapterAnswer('js-express', copied('US', 'Arrived at USPS Facility'));
    expect(answer).toMatchObject({ delivery_carrier: 'usps', delivery_carrier_source: 'scans' });
    expect(deliveryHandoff('js-express', 'JSEKC0000000001YQ', answer)).toBeNull();
    // An app may keep the answer without its scans.
    expect(deliveryHandoff('js-express', 'JSEKC0000000001YQ', { ...answer, events: undefined })).toBeNull();
    expect(deliveryHandoff('js-express', 'JSEKC0000000001YQ', { ...answer, delivery_carrier: 'fedex', delivery_tracking_number: '123456789012' }))
      .toEqual({ carrier: 'fedex', number: '123456789012', basis: 'partner' });
  });

  it('leaves a postal item to the post of the country it goes to, as without the name', () => {
    const unnamed = copied('US', 'Arrived at USPS Facility');
    const answer = withScannedPartner('china-post', unnamed);
    expect(answer.delivery_carrier).toBe('usps');
    expect(deliveryHandoff('china-post', 'LZ000000005CN', answer)).toEqual(deliveryHandoff('china-post', 'LZ000000005CN', unnamed));
  });
});
