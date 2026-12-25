import { describe, expect, it } from 'vitest';
import { CARRIER_DEFINITIONS } from '../catalog/definitions.js';
import { TRACKING_LINK_RULES } from '../catalog/linkRules.js';
import { parseTrackingInput } from './index.js';

describe('the delivery postcode a pasted carrier link holds', () => {
  it.each([
    ['https://parcel.trunkrs.nl/400000001/0000AA', 'trunkrs', '0000AA'],
    ['https://parcel.trunkrs.nl/400000001/0000%20aa/', 'trunkrs', '0000 AA'],
    ['https://my.dhlecommerce.nl/home/tracktrace/JVGL09999999000000000000/0000AA?lang=nl-NL', 'dhl-ecommerce-nl', '0000AA'],
    ['https://my.dhlecommerce.nl/go-track-trace?tc=JVGL09999999000000000000&pc=0000+aa&lc=nl-NL', 'dhl-ecommerce-nl', '0000 AA'],
    ['https://www.gls-info.nl/tracking?parcelNo=12345678901&zipCode=0000AA', 'gls-nl', '0000AA'],
    ['https://www.gls-info.nl/tracking?trackid=12345678901&zipcode=0000+aa', 'gls-nl', '0000 AA'],
    ['https://track.relaytech.co/orders/RELR00000000?pcv=ZZ1%201ZZ', 'relaytech', 'ZZ1 1ZZ'],
    ['https://xdp.co.uk/track.php?c=000000001&code=ZZ11ZZ', 'xdp', 'ZZ11ZZ'],
    ['https://www.mondialrelay.fr/suivi-de-colis/?numeroExpedition=12345678&codePostal=00000', 'mondial-relay', '00000'],
    ['https://mygls.gls-spain.es/e/61771001712345/00000/es', 'gls-es', '00000'],
    ['https://mygls.gls-portugal.pt/e/61771001712345/0000-000', 'gls-es', '0000-000'],
    ['https://api.trans-mission.nl/tt/12345678/0000AA', 'transmission', '0000AA'],
    ['https://askaxl.co.uk/tracking?upi=848L00000000A000&postcode=ZZ1+1ZZ', 'arrow-xl', 'ZZ1 1ZZ'],
    ['https://www.ids-logistik.de/de/sendungsverfolgung?trackingNumber=1234567890123456&zipCode=00000', 'ids-logistik', '00000'],
    ['https://www.packs.nl/tracktrace?zendingnr=12345678&postcode=0000AA', 'packs', '0000AA'],
    ['https://jphome.eu/suivi-de-livraison/?reference=10000017&zipcode=00000', 'jp-home', '00000'],
    ['https://www.postmediaparcelservices.com/?bniTrackingID=BNI000000001&bniPostalCode=Z0Z%200Z0', 'postmedia-parcel-services', 'Z0Z 0Z0'],
  ])('%s', (link, carrier, postcode) => {
    expect(parseTrackingInput(link)).toMatchObject({ carrier, postcode, source: 'link' });
    expect(parseTrackingInput(`Your parcel is on its way: ${link} (order 98765)`)).toMatchObject({ carrier, postcode, source: 'link' });
  });

  it('leaves the postcode out when the link holds none where its rule says', () => {
    for (const input of [
      'https://parcel.trunkrs.nl/barcode/400000001',
      'https://parcel.trunkrs.nl/400000001/track',
      'https://parcel.trunkrs.nl/400000001/%E0%A4%A',
      'https://www.gls-info.nl/tracking?parcelNo=12345678901',
      'https://www.gls-info.nl/tracking?parcelNo=12345678901&zipCode=',
      'https://www.gls-info.nl/tracking?parcelNo=12345678901&city=0000AA',
      'https://mygls.gls-spain.es/e/61771001712345/es',
      'https://track.relaytech.co/orders/RELR00000000?ref=ZZ1%201ZZ',
      'Trunkrs 400000001, 0000 AA Exampletown',
    ]) expect(parseTrackingInput(input)).not.toHaveProperty('postcode');
  });

  it('is declared only for carriers that take a postcode', () => {
    for (const { carrier, postcodeParams, postcodePath } of TRACKING_LINK_RULES) {
      if (postcodeParams || postcodePath) {
        expect(CARRIER_DEFINITIONS[carrier].tracking.requirements?.map(({ field }) => field), carrier).toContain('postcode');
      }
    }
  });
});
