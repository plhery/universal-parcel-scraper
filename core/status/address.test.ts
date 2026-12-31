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
      // GLS's two sentences in the languages of its sites.
      'Das Paket konnte nicht zugestellt werden, da weitere Adressinformationen benötigt werden.',
      "Le colis est en instance dans l'agence GLS. Il ne peut pas être livré car un complément d'adresse est nécessaire.",
      'Spedizione ferma per indirizzo sconosciuto', 'Envío almacenado en GLS. Se necesita información adicional para realizar la entrega.',
      'A encomenda não pode ser entregue pois é necessário mais informação sobre a morada.', 'Paczka niedoreczona - zly adres', 'Cod postal gresit',
      // A town before the words, a colon after the round.
      '[Example Town] Delivery attempt unsuccessful. Delivery address is incorrect', 'Incidencia en el reparto: Dirección incorrecta',
    ]) expect(isAddressProblem(wording), wording).toBe(true);
    for (const wording of [
      // The carrier corrects or checks it itself.
      "Le point d'adresse est incomplet. Nous procédons à sa correction.", 'We are attempting to update the address',
      'Address corrected', 'Der Adressfehler wurde behoben',
      // Going back already, or nobody of that name there.
      'Incorrect address, the parcel is returned to the sender', 'Addressee unknown at this address', 'Recipient has moved',
      // The parcel goes to the post office or back without waiting for an address, or the carrier says more later.
      'Objeto não entregue - Endereço insuficiente', 'Sendung kann wegen eines Adressfehlers aktuell nicht zugestellt werden. Weitere Info folgt.',
      // Closed or away: the address is right.
      'Le colis ne peut pas être livré - destinataire absent.', 'Paczka w magazynie GLS',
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
      'Buyer info: Dirección no localizada',
      'Buyer info: Unlocatable Address',
      'Colis non livré : adresse inconnue ou incorrecte (Contact expéditeur ou destinataire en cours)',
      'Consegna fallita, tipo: Indirizzo errato',
      "Consegna fallita, tipo:L'indirizzo è errato",
      "Consegna non andata a buon fine perché l'indirizzo del destinatario risulta errato o incompleto. Contatta assistenza",
      "Couldn't deliver your parcel due to incorrect address",
      'Delivery Exception, Incorrect/Insufficient Address',
      'Delivery Exception, Incorrect/Insufficient Address.',
      'Delivery Failed - Address Could Not Be Located.',
      'Delivery Failed - Incorrect Address.',
      'Delivery Failed: Recipient address unknown/incorrect',
      'Delivery attempt (incorrect address)',
      'Delivery attempt unsuccessful. Delivery address is incorrect',
      'Delivery exception — Incorrect address',
      'Delivery failed Note: Delivery address could not be located. Please verify and provide correct address information. For assistance, Contact SwiftX at …',
      'Delivery failed because the address could not be found',
      'Delivery failed, type: Incorrect address or recipient has moved. Please check the email from GOFO to update your delivery details. If you have any questions, please contact GOFO at https://www.gofo.com/fr/.',
      'Delivery failed-address issue',
      'Delivery in progress-Address Issue (please e-mail to make arrangement)',
      'Delivery office: Wrong delivery address',
      'Die Zustelladresse wurde nicht gefunden. Mögliche Gründe: Fehler in der Adressübermittlung. Bitte PaketShop buchen oder Kundenservice kontaktieren.',
      'Die Zustellung der Sendung ist fehlgeschlagen, da die Adresse nicht gefunden werden konnte',
      'Direccion incorrecta',
      'Direccion incorrecta - faltan datos',
      'Dirección Incorrecta.',
      'Dirección entrega incompleta',
      'Dirección incorrecta',
      'EL ENVÍO NO SE HA ENTREGADO PORQUE LA DIRECCIÓN DE ENTREGA ES INCORRECTA.',
      'EL ENVÍO NO SE HA ENTREGADO PORQUE LA DIRECCIÓN DE ENTREGA ESTÁ INCOMPLETA O ERRÓNEA.',
      'EL ENVÍO NO SE HA ENTREGADO PORQUE LA DIRECCIÓN DE ENTREGA ESTÁ INCOMPLETA.',
      'ENDEREÇO DO DESTINATÁRIO INCOMPLETO OU ILEGÍVEL',
      'INCIDENCE. INCOMPLETE / INCORRECT ADDRESS',
      'Endereço errado',
      'INCORRECT / INCOMPLETE ADDRESS',
      'INCORRECT ADDRESS',
      'INDIRIZZO ERRATO',
      'INSUFFICIENT ADDRESS',
      'Incidencia Validada - Datos de dirección de entrega incorrectos',
      'Incidencia de entrega(Se marca una incidencia[Dirección incorrecta].)',
      'Incidencia en el reparto.Dirección incorrecta',
      'Incidencia en el reparto: Dirección incorrecta',
      'Incorrect Address',
      'Incorrect address',
      'Incorrect address details: delivery not possible',
      'Incorrect address, please contact sender to schedule redelivery.',
      'Incorrect address.',
      'Incorrect/Insufficient Address, Additional Details Required for Delivery.',
      'Indirizzo Errato',
      'Indirizzo errato, ti invitiamo a contattare il mittente per programmare la riconsegna.',
      'Insufficient Address',
      "L'adresse de livraison nécessite un complément d'informations de la part de l'expéditeur",
      "Le colis ne peut pas être livré. Un complément d'adresse est nécessaire.",
      'More address details needed',
      'NOT DELIVERED - ADDRESS INCOMPLETE',
      'Not delivered-Bad address',
      'Not delivered: the address needs more details',
      "Nous n'avons pas pu livrer votre colis L'adresse de livraison nécessite un complément d'informations de la part de l'expéditeur",
      'Parcel delivery abnormal [Missing apartment/unit/suite number].Parcel will be returned to the warehouse.',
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
      'The item could not be delivered, because the address is incorrect',
      'The parcel is stored in the parcel center. It cannot be delivered as further address information is needed.',
      'The shipment could not be delivered because the address was not found.',
      'Unable to Deliver - Address Could Not Be Located.',
      'Unable to Deliver - Incorrect Address.',
      'Unable to deliver, incomplete address',
      'Undelivered and Exceptions - Invalid Address or Contact Information',
      'Undelivered package - wrong address',
      'Unfortunately we have not been able to deliver your parcel. Consignee address not correct.',
      'WA-Incorrect House Number',
      'WA-Incorrect Postal Code',
      'WA-Incorrect Street Name',
      'WRONG ADDRESS',
      "We couldn't deliver - the address details appear to be incorrect. Please update your delivery address.",
      "We couldn't deliver your parcel, the address is incorrect",
      'We need some more information about your address. Please chat with us',
      'Wrong Address',
      'Wrong Address(Insufficient address details)',
      'Wrong address',
      'Your package has been back to the sorting center, type: Incorrect address or recipient has moved. Please check the email from GOFO to update your delivery details. If you have any questions, please contact GOFO at https://www.gofo.com/fr/.',
      'Your shipment delivery attempt failed [Recipient address unknown/incorrect]',
      'Your shipment delivery attempt failed [Recipient address unknown/incorrect] Dirección de entrega incorrecta',
      'Your shipment delivery attempt failed [recipient address unknown/incorrect]',
      'adresse incorrecte',
      "consegna non andata a buon fine perché l'indirizzo del destinatario risulta errato o incompleto. Contatta Assistenza",
      'indirizzo errato',
      "l'adresse de livraison est incomplète et nous ne pouvons pas vous livrer votre colis. Nous sommes à la recherche d'informations complémentaires nous permettant d'assurer la bonne livraison de votre colis. Vous pouvez contacter notre service clients pour apporter les compléments nécessaires.",
      'not delivered-bad address',
      'wrong address',
      '【<town>】[<facility>] [Información de dirección incompleta o incorrecta], problemType=<number>',
      '【…】[C.…] [address not found]',
      '收件人地址不详或有误，派送失败，逾期退回或销毁的具体费用以账单为准，麻烦让收件人联系下当地',
      '收件人地址不详或有误，派送失败，逾期退回或销毁的具体费用以账单为准，麻烦让收件人联系下当地，当地电话…',
    ]);
  });
});
