import { describe, expect, it } from 'vitest';
import type { CarrierEvent } from './index.js';
import { withoutSecondWordings } from './twoWordings.js';

const scan = (time: string, description: string, location = 'SAMPLETOWN', extra: Partial<CarrierEvent> = {}): CarrierEvent =>
  ({ time: `2026-03-04T${time}Z`, description, location, stage: 'in_transit', ...extra });
const left = (...events: CarrierEvent[]) => withoutSecondWordings({ status: 'in_transit', events }).events;
const lines = (...events: CarrierEvent[]) => left(...events)?.map((event) => event.description);

describe('one scan told in two sentences', () => {
  it.each([
    ['Mondial Relay', 'Colis en cours de traitement sur le site SAMPLETOWN', 'Prise en charge de votre colis sur notre site logistique de SAMPLETOWN.'],
    ['Mondial Relay, Spain', 'Paquete en proceso de tratamiento en el centro SAMPLETOWN', 'admisión en Agencia'],
    ['Mondial Relay, Portugal', 'Encomenda em tratamento nas instalações SAMPLETOWN', 'Aceite na Agência SAMPLETOWN'],
    ['YWE', 'Parcel received by ORD01.', 'Parcel received by Destination Facility.'],
    ['YWE, its hub in words', 'Parcel received by Transit Facility.', 'Parcel received by Destination Facility.'],
    ['GLS, a ParcelShop pickup', 'The parcel has been picked up.', 'The parcel has been picked up from the ParcelShop.'],
    ['GLS, sorted by hand', 'The parcel has reached the parcel center.', 'The parcel has reached the parcel center and was sorted manually.'],
    ['GLS, sorted by hand, in German', 'Das Paket ist im Paketzentrum eingetroffen.', 'Das Paket ist im Paketzentrum eingetroffen; das Paket wurde manuell sortiert.'],
    ['GLS, at a ParcelShop', 'The parcel has reached the Parcelshop.', 'The parcel has been delivered at the Parcelshop (see Parcelshop information).'],
    ['360Lion, the sorting centre', 'Recibido(Ya recibió el paquete.)', 'Arribado DC(El paquete ha llegado a la estación.)'],
    ['360Lion, the last-mile station', 'Arribado DS(El paquete ha llegado a la estación.)', 'Primer escaneo en estación (DS)(El paquete ha llegado a la estación de última milla por la primera vez.)'],
    ['Chronopost, late', "Colis en cours d'acheminement", "Colis retardé durant l'acheminement (Livraison reportée)"],
    ['Chronopost, at the pickup point', 'Colis réceptionné par le point de retrait.', 'Colis mis à disposition au point de retrait'],
    ['Colis Privé', 'Votre colis est arrivé sur notre agence régionale de distribution.', 'Votre colis est arrivé sur notre agence régionale de distribution, il va être remis à votre livreur'],
    ['DPD Germany', 'Your parcel has been delivered to the retrieval point', 'Your parcel has been delivered to the retrieval point, it will soon be available for collection'],
    ['Poste Italiane', 'In transit along Poste Italiane’s logistic network', 'First parcel scan along Poste Italiane’s logistic network'],
    ['Česká pošta', 'The consignment is transported.', 'The consignment is being transported to the delivering post office.'],
    ['DHL eCommerce UK', 'Your shipment is at the delivery location', 'Your shipment is at the delivery depot'],
    ['Shouwu', 'SHIPMENT INFORMATION SUBMITTED', 'Shipment information received'],
    ['JS Express', 'Processed', 'Shipment Data Uploaded'],
    ['JCEX', 'The order information has been sent', 'Shipment information received.'],
    ['JCEX, in two languages', 'The order information has been sent', '预报订单信息已收到Shipment order info received'],
    ['Shouwu, the goods', 'The electronic cargo information has been received', 'Shipment information received'],
    ['JRT', 'Parcel Information Received', 'Shipment information received'],
    ['JRT, in two languages', '货件信息已发送给 FedEx', 'Shipment information sent to FedEx'],
    ['SXW', 'Electronic notification of order creation received.', 'The electronic cargo information has been received'],
    ['Yanwen, the pickup', 'Processing information input', 'Yanwen Pickup Scan'],
    ['Yanwen, the hand-over', 'Batch delivery to carrier', 'Pick up by local carrier at destination port'],
    ['Yanwen, the booking', '已预报. Tracking number：，Carrier：', '已预报. Tracking number：TEST0000000000，Carrier：EXAMPLE'],
    ['PostNL', 'The item is at the PostNL sorting center', 'The item is processed at the PostNL sorting center'],
    ['ePost Global', 'Parcel Shipped', 'In transit to Royal Mail, tracking number TEST0000000000'],
    ['ePost Global, in its own words', 'Parcel Shipped', 'In transit via PostNL tracking#: TEST0000000000'],
    ['iMile', 'Your order has been received.', 'Your order has arrived at SAMPLETOWN Center'],
    ['iMile, in Spanish', 'Su paquete ha sido recibido en SAMPLETOWN Center.', 'Su paquete ha llegado a SAMPLETOWN Center'],
    ['YunExpress, the release', 'Clearance processing completed - Import', 'Customs released - Import'],
    ['YunExpress, the landing', 'ARRIVED AT DESTINATION AIRPORT', 'International flight has arrived'],
    ['YunExpress, the terminal', 'COLLECTED FROM AIRPORT TERMINAL', 'Collected at Cargo Terminal'],
    ['PostNord, a loading', 'The shipment item is under transportation.', 'The shipment item has been loaded.'],
    ['PostNord, a departure', 'The shipment item is under transportation.', 'The shipment item has left the country of the sender.'],
    ['PostNord, a sort', 'The shipment item is under transportation.', 'Your item is being processed at our sorting center.'],
    ['a leg before its step', 'In transit to destination country. Flight', 'Flight'],
  ])('keeps the sentence that says more: %s', (_name, less, more) => {
    expect(lines(scan('08:20:11', less), scan('08:20:08', more))).toEqual([more]);
    expect(lines(scan('08:20:11', more), scan('08:20:08', less))).toEqual([more]);
    // Alone, or more than a minute away, each stays.
    expect(lines(scan('08:20:11', less))).toEqual([less]);
    expect(lines(scan('08:21:12', less), scan('08:20:11', more))).toEqual([less, more]);
  });

  const site = 'Colis en cours de traitement sur le site SAMPLETOWN';
  const taken = 'Prise en charge de votre colis sur notre site logistique de SAMPLETOWN.';

  it('keeps both at two places, in two stages, or dated by their day', () => {
    expect(lines(scan('08:20:11', site), scan('08:20:08', taken, 'OTHERTOWN'))).toEqual([site, taken]);
    expect(lines(scan('08:20:11', site), scan('08:20:08', taken, 'SAMPLETOWN', { stage: 'accepted' }))).toEqual([site, taken]);
    const day = { time: undefined, local_time: '2026-03-04' };
    expect(lines(scan('08:20:11', site, 'SAMPLETOWN', day), scan('08:20:08', taken, 'SAMPLETOWN', day))).toEqual([site, taken]);
  });

  it('gives the sentence that stays the place only the other names, and leaves the other fields alone', () => {
    const kept = scan('08:20:08', taken, '', { provider_code: 'X1' });
    expect(left(scan('08:20:11', site), kept)).toEqual([{ ...kept, location: 'SAMPLETOWN' }]);
    expect(left(scan('08:20:11', site, ''), { ...kept, location: 'SAMPLETOWN' })).toEqual([{ ...kept, location: 'SAMPLETOWN' }]);
  });

  it('keeps steps that only come together', () => {
    const steps = ['Parcel received at SAMPLETOWN Sorting Centre.', 'Parcel processed at SAMPLETOWN Sorting Centre.',
      'The item is received by PostNL', 'The item is processed at the PostNL sorting center', 'International shipment release - Export', 'Port of departure - Received by carrier',
      "Colis en cours d'acheminement", "Tri effectué dans l'agence de départ", 'The parcel was handed over to GLS.', 'The parcel has reached the parcel center.'];
    const events = steps.map((step) => scan('08:20:00', step));
    const result = { status: 'in_transit' as const, events };
    expect(withoutSecondWordings(result)).toBe(result);
  });

  it('reads wall clocks when the answer has no instant', () => {
    const wall = (time: string, description: string): CarrierEvent => ({ local_time: `2026-03-04T${time}`, description, stage: 'in_transit' });
    expect(lines(wall('08:20:11', site), wall('08:20:08', taken))).toEqual([taken]);
  });
});
