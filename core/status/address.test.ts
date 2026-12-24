import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { recipientAction } from './action.js';
import { isAddressProblem } from './address.js';

const CARRIERS = path.join(import.meta.dirname, '..', '..', 'carriers');

describe('wrong addresses', () => {
  it('reads a wrong or incomplete address the carrier waits to have corrected', () => {
    for (const wording of [
      'Wrong Address(Insufficient address details)', 'WA-Incorrect House Number', '<Incorrect address.>', 'Incorrect / Incomplete Address',
      'Your shipment delivery attempt failed [Recipient address unknown/incorrect]',
      'Incorrect/Insufficient Address, Additional Details Required for Delivery.',
      "We couldn't deliver - the address details appear to be incorrect. Please update your delivery address.",
      'The parcel is stored in the parcel center. It cannot be delivered as further address information is needed.',
      'Aufgrund eines Adressfehlers konnte die Sendung nicht zugestellt werden.',
      "Consegna non andata a buon fine perché l'indirizzo del destinatario risulta errato o incompleto. Contatta Assistenza",
      'EL ENVÍO NO SE HA ENTREGADO PORQUE LA DIRECCIÓN DE ENTREGA ES INCORRECTA.',
      'Przesyłka niedoręczona - błędny adres',
    ]) expect(isAddressProblem(wording), wording).toBe(true);
    for (const wording of [
      // The carrier corrects or checks it itself.
      "Le point d'adresse est incomplet. Nous procédons à sa correction.", 'We are attempting to update the address',
      'Address corrected', 'Der Adressfehler wurde behoben',
      // Going back already, or nobody of that name there.
      'Incorrect address, the parcel is returned to the sender', 'Addressee unknown at this address', 'Recipient has moved',
      // Not the parcel's delivery address.
      'Wrong address label', 'Address',
    ]) expect(isAddressProblem(wording), wording).toBe(false);
  });

  it("flags only the listed wordings among the carriers' vocabularies", () => {
    const address = new Set<string>();
    for (const carrier of readdirSync(CARRIERS)) {
      let records: { entries?: { wording?: string }[] };
      try {
        records = JSON.parse(readFileSync(path.join(CARRIERS, carrier, 'statuses.json'), 'utf8'));
      } catch {
        continue;
      }
      for (const { wording } of records.entries ?? []) {
        if (!isAddressProblem(wording)) continue;
        address.add(wording!);
        // Never both: customs asks for something else.
        expect(recipientAction(wording), wording).toBeUndefined();
      }
    }
    expect([...address].sort()).toEqual([
      '<Bad Address>',
      '<Incorrect address.>',
      '<Wrong address>',
      '<wrong address>',
      'A entrega falhou: Endereço de destinário errado',
      'Address incomplete/incorrect, delivery failed. Fees per invoice. Recipient to contact local office, Phone:…',
      'Adresse incorrecte',
      'Attempted Delivery - Consignee Address Is Incorrect',
      'Attempted Delivery: Address is unknown/Wrong',
      'BAD ADDRESS',
      'Bad Address',
      'Bad address',
      'Consegna fallita, tipo: Indirizzo errato',
      "Consegna non andata a buon fine perché l'indirizzo del destinatario risulta errato o incompleto. Contatta assistenza",
      "Couldn't deliver your parcel due to incorrect address",
      'Delivery Exception, Incorrect/Insufficient Address',
      'Delivery attempt (incorrect address)',
      'Delivery exception — Incorrect address',
      'Delivery failed-address issue',
      'Delivery in progress-Address Issue (please e-mail to make arrangement)',
      'Delivery office: Wrong delivery address',
      'Direccion incorrecta',
      'Direccion incorrecta - faltan datos',
      'Dirección Incorrecta.',
      'Dirección entrega incompleta',
      'Dirección incorrecta',
      'EL ENVÍO NO SE HA ENTREGADO PORQUE LA DIRECCIÓN DE ENTREGA ES INCORRECTA.',
      'EL ENVÍO NO SE HA ENTREGADO PORQUE LA DIRECCIÓN DE ENTREGA ESTÁ INCOMPLETA O ERRÓNEA.',
      'EL ENVÍO NO SE HA ENTREGADO PORQUE LA DIRECCIÓN DE ENTREGA ESTÁ INCOMPLETA.',
      'ENDEREÇO DO DESTINATÁRIO INCOMPLETO OU ILEGÍVEL',
      'INCORRECT / INCOMPLETE ADDRESS',
      'INCORRECT ADDRESS',
      'INDIRIZZO ERRATO',
      'INSUFFICIENT ADDRESS',
      'Incidencia Validada - Datos de dirección de entrega incorrectos',
      'Incidencia de entrega(Se marca una incidencia[Dirección incorrecta].)',
      'Incidencia en el reparto.Dirección incorrecta',
      'Incorrect Address',
      'Incorrect address',
      'Incorrect address details: delivery not possible',
      'Incorrect address.',
      'Incorrect/Insufficient Address, Additional Details Required for Delivery.',
      'Indirizzo Errato',
      'Insufficient Address',
      'NOT DELIVERED - ADDRESS INCOMPLETE',
      'Not delivered-Bad address',
      'Parcel delivery failed [Wrong Address]. Parcel will be returned to the warehouse.',
      'Parcel not delivered - wrong address',
      'Parcel received but with incorrect address. Note: please contact with customer service directly and schedule delivery.',
      'Przesyłka niedoręczona - błędny adres',
      'Shipment Delayed,Incorrect Address',
      'Shipment not delivered; incorrect address',
      'Te visitamos y no logramos realizar la entrega. Motivo: Direccion Incorrecta No Existe Calle. Pronto tendrás novedades.',
      'The address is insufficient. Could you please ask the recipient to contact their local phone number:…',
      'The delivery address is incomplete or incorrect.',
      'The delivery address is incorrect. Please ask the recipient to contact their local area?',
      'The item could not be delivered due to an incorrect address',
      'The parcel is stored in the parcel center. It cannot be delivered as further address information is needed.',
      'The shipment could not be delivered because the address was not found.',
      'Undelivered and Exceptions - Invalid Address or Contact Information',
      'Unfortunately we have not been able to deliver your parcel. Consignee address not correct.',
      'WA-Incorrect House Number',
      'WA-Incorrect Postal Code',
      'WA-Incorrect Street Name',
      'WRONG ADDRESS',
      "We couldn't deliver - the address details appear to be incorrect. Please update your delivery address.",
      "We couldn't deliver your parcel, the address is incorrect",
      'Wrong Address',
      'Wrong Address(Insufficient address details)',
      'Wrong address',
      'Your shipment delivery attempt failed [Recipient address unknown/incorrect]',
      'Your shipment delivery attempt failed [Recipient address unknown/incorrect] Dirección de entrega incorrecta',
      'Your shipment delivery attempt failed [recipient address unknown/incorrect]',
      'adresse incorrecte',
      "consegna non andata a buon fine perché l'indirizzo del destinatario risulta errato o incompleto. Contatta Assistenza",
      'indirizzo errato',
      "l'adresse de livraison est incomplète et nous ne pouvons pas vous livrer votre colis. Nous sommes à la recherche d'informations complémentaires nous permettant d'assurer la bonne livraison de votre colis. Vous pouvez contacter notre service clients pour apporter les compléments nécessaires.",
      'not delivered-bad address',
      'wrong address',
      '收件人地址不详或有误，派送失败，逾期退回或销毁的具体费用以账单为准，麻烦让收件人联系下当地',
      '收件人地址不详或有误，派送失败，逾期退回或销毁的具体费用以账单为准，麻烦让收件人联系下当地，当地电话…',
    ]);
  });
});
