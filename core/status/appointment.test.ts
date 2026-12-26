import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { recipientAction } from './action.js';
import { isAddressProblem } from './address.js';
import { isAppointmentNeeded } from './appointment.js';

const CARRIERS = path.join(import.meta.dirname, '..', '..', 'carriers');

describe('delivery days to book', () => {
  it('reads a parcel that waits until its recipient books a day', () => {
    for (const wording of [
      "Votre livraison est en attente d'une prise de rendez-vous : reprogrammez votre livraison maintenant",
      "Votre colis n'a pas pu être livré, car nous avons besoin d'un code porte ou d'un interphone : reprogrammez votre livraison maintenant",
      'Livraison reportée, prise de rendez-vous nécessaire',
      'Recipient could not be met 3 times. Please book a delivery request within 10 days. Otherwise the shipping will be returned.',
      'Empfänger*in wurde 3 Mal nicht angetroffen. Bitte buche innerhalb von 10 Tagen einen Zustellwunsch. Sonst erfolgt ein Rückversand.',
      'Leider konnten wir dich telefonisch nicht erreichen. Bitte kontaktiere das Depot, um den Liefertermin zu bestätigen.',
      'We have tried to deliver a +20 kg shipment item to you. Please contact us to agree on a date for collection.',
      'Reminder to Schedule Redelivery of your item before December 9, 2026',
    ]) expect(isAppointmentNeeded(wording), wording).toBe(true);
    for (const wording of [
      // The next round comes by itself, another day is only offered, or the recipient was only told.
      "Votre colis n'a pas pu être livré ce jour, votre livraison est reprogrammée au prochain jour ouvré",
      'Empfänger*in wurde nicht angetroffen. Neuer Zustellversuch erfolgt am nächsten Werktag oder WunschZustellung buchen.',
      'Le destinataire est informé par SMS de la nécessité de reprogrammer sa livraison',
      // The day is booked, or the sender is the one to ask.
      'Votre rendez-vous est confirmé.', 'Delivery appointment booked',
      'Shipment in storage at GLS Depot, we are awaiting instructions. Please contact sender to schedule redelivery.',
      // A freight line's own steps, and a pickup at the sender's.
      'Shipment in warehouse - Awaiting delivery appointment', 'Ready to schedule', 'Pickup scheduled',
    ]) expect(isAppointmentNeeded(wording), wording).toBe(false);
  });

  it("flags only the listed wordings among the carriers' vocabularies", () => {
    const flagged = new Set<string>();
    for (const carrier of readdirSync(CARRIERS)) {
      let records: { entries?: { wording?: string }[] };
      try {
        records = JSON.parse(readFileSync(path.join(CARRIERS, carrier, 'statuses.json'), 'utf8'));
      } catch {
        continue;
      }
      for (const { wording } of records.entries ?? []) {
        if (!isAppointmentNeeded(wording)) continue;
        flagged.add(wording!);
        // One request a scan.
        expect(recipientAction(wording), wording).toBeUndefined();
        expect(isAddressProblem(wording), wording).toBe(false);
      }
    }
    expect([...flagged].sort()).toEqual([
      'Destinatario assente al primo passaggio. Prego prenotare la consegna entro 3 giorni lavorativi, seguendo le istruzioni ricevute via mail o sms.',
      'Not in delivery. Awaiting instructions by link included in received email or sms',
      'Parcel not delivered as the consignee was absent, please book redelivery within 3 working days as per instructions provided by email or sms.',
      'REMINDER TO SCHEDULE REDELIVERY',
      'Reminder to Schedule Redelivery of your item',
      "Spedizione non in consegna. Il destinatario puo' prenotare la riconsegna tramite link presente in email / sms ricevuto",
      "Votre colis n'a pas pu être livré, car le destinataire était absent : reprogrammez votre livraison maintenant",
      "Votre livraison est en attente d'une prise de rendez-vous : reprogrammez votre livraison maintenant",
    ]);
  });
});
