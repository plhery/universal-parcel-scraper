import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { recipientAction } from './action.js';
import { isAddressProblem } from './address.js';
import { isRequestAnswered } from './answered.js';
import { isAppointmentNeeded } from './appointment.js';

const CARRIERS = path.join(import.meta.dirname, '..', '..', 'carriers');

describe('answered requests', () => {
  it('reads a carrier that has the address, the day or the instruction it waited for', () => {
    for (const wording of [
      'Les instructions de livraison ont bien été prises en compte. Le destinataire a programmé une nouvelle livraison à son adresse pour le 09/12/2026',
      "Les instructions de livraison transmises par l'expéditeur ont bien été prises en compte.",
      'We received your instructions to deliver to your neighbour', 'We received your request to reschedule your delivery',
      'Unfortunately we have not been able to deliver your parcel. New delivery date agreed upon.',
      "L'instruction de livraison est transmise et traitée par GLS", 'A opção de alteração de entrega foi salva no sistema GLS e será implementada conforme solicitado.',
      'Votre Colissimo sera livré à la date convenue entre le destinataire et le site de livraison.', 'Consegna prenotata il 05/11/26', 'Du hast einen neuen Liefertermin am 30.11.2026 von 08:00 - 12:00 Uhr beauftragt.',
      'MUDANÇA DE DESTINO. A incidência já foi gerida e o envio está a avançar novamente. Será entregue na data prevista.',
    ]) expect(isRequestAnswered(wording), wording).toBe(true);
    for (const wording of [
      // Still open, or only asked for.
      "Le point d'adresse est incomplet. Nous procédons à sa correction.", 'We are attempting to update the address',
      'Your shipment delivery attempt failed [Recipient requested to change delivery date/time]', 'PEDIDO DE ALTERAÇÃO DE MORADA PELO DESTINATÁRIO',
      // Another thing was updated, or an ask that names the booking.
      "Consignee's email address updated by customer service",
      "Votre livraison est en attente d'une prise de rendez-vous : reprogrammez votre livraison maintenant",
      'Votre livraison est reprogrammée au prochain jour ouvré',
    ]) expect(isRequestAnswered(wording), wording).toBe(false);
  });

  it("flags only the listed wordings among the carriers' vocabularies", () => {
    const answered = new Set<string>();
    for (const carrier of readdirSync(CARRIERS)) {
      let records: { entries?: { wording?: string }[] };
      try {
        records = JSON.parse(readFileSync(path.join(CARRIERS, carrier, 'statuses.json'), 'utf8'));
      } catch {
        continue;
      }
      for (const { wording } of records.entries ?? []) {
        if (!isRequestAnswered(wording)) continue;
        answered.add(wording!);
        // An answer asks nothing.
        expect(recipientAction(wording), wording).toBeUndefined();
        expect(isAddressProblem(wording) || isAppointmentNeeded(wording), wording).toBe(false);
      }
    }
    expect([...answered].sort()).toEqual([
      'Address Corrected',
      'Address Corrected.',
      'Address Updated',
      'Address corrected',
      'Address details corrected',
      'Address updated - recipient has provided feedback and confirmed.',
      'As requested, your parcel will now be delivered',
      'As requested, your parcel will now be delivered on Thu 05 November 2026 at 11:00',
      'Buyer info: Form Received',
      'Buyer info: Formulario recibido',
      'Change of delivery address',
      'Consegna concordata con il destinatario.',
      'Consegna prenotata il <date>',
      "Consignee's address updated by customer service",
      'Delivery Address is Corrected',
      'Delivery Address is corrected',
      'Delivery address updated',
      'Delivery date agreed with recipient.',
      'Delivery instruction added or address updated',
      'Delivery instruction received',
      'Delivery instructions are provided by the recipient.',
      'Delivery instructions have been provided by the receiver.',
      'Der Liefertermin deines Auftrags wurde dir per E-Mail mitgeteilt.',
      'Der Liefertermin deines Auftrags wurde dir per SMS mitgeteilt.',
      'Die geänderte Zustelloption wurde im GLS System erfasst und wird wunschgemäß umgesetzt.',
      'Direccion corregida por el destinatario',
      'Dirección de destino actualizada',
      'Du hast den Liefertermin bestätigt.',
      'Ein WunschTag für die Zustellung wurde gebucht.',
      'Für die Lieferung wurde die Zustellung an eine Wunschadresse gebucht. Das Gepäck wird dorthin umgeleitet.',
      'Für die Sendung wurde ein WunschNachbar gebucht.',
      'Für die Sendung wurde ein WunschPaketShop gebucht.',
      'Instruction de livraison reçue',
      'LOS DATOS DEL ENVÍO HAN SIDO MODIFICADOS Y SE ENTREGARÁ EN UN PUNTO SEUR PICKUP.',
      'LOS DATOS DEL ENVÍO HAN SIDO MODIFICADOS: CAMBIO DE DIRECCIÓN.',
      'LOS DATOS DEL ENVÍO HAN SIDO MODIFICADOS: CAMBIO DE DOMICILIO.',
      'Later delivery date agreed',
      'Les instructions de livraison ont bien été prises en compte.',
      "Les instructions de livraison transmises par l'expéditeur ont bien été prises en compte",
      'MORADA CORRIGIDA PELO EXPEDIDOR',
      'New delivery address stated.',
      'New delivery instructions received',
      'The changed delivery option has been saved in the GLS system and will be implemented as requested.',
      'We received your delivery instructions',
      'Your delivery has been scheduled according to your instructions',
      'Your delivery was rescheduled according to your instructions',
      'Your parcel will be delivered to a retrieval point according to your instructions',
      'Your parcel will be delivered to a safe place according to your instructions',
      'Your shipment address has been updated successfully , we wil arrange delivery according to new address',
    ]);
  });
});
