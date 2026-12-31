import { describe, expect, it } from 'vitest';
import { broughtToAddress } from './deliveredTo.js';
import { scanTemplate } from './templates.js';

/** The template of a delivery in these words, of a carrier that has no entry for them. */
const told = (description: string) => scanTemplate('not-a-carrier', { description, stage: 'delivered' });

describe('how a delivery was handed over', () => {
  it.each([
    ['Your order has been delivered successfully, Receiver Type: neighbors.', 'delivered_neighbor'],
    ['Your parcel was delivered at one of your neighbours. You can find all delivery details in your mailbox.', 'delivered_neighbor'],
    ['Your order has been delivered successfully, Receiver Type: Mail box.', 'delivered_mailbox'],
    ['Example Town Ohio 12345, Delivered to mailbox', 'delivered_mailbox'],
    ['Delivered by Mailbox, PIN: No, Door NO: -. If you have any questions, please contact us', 'delivered_mailbox'],
    ['Hooray! Your package is here (It was left in your mailbox or mail slot)', 'delivered_mailbox'],
    ['Delivered to Agent, Front Desk/Reception/Mail Room', 'delivered_reception'],
    ['Your order has been delivered successfully, Receiver Type: Concierge', 'delivered_reception'],
    ['Delivered — Left in mail room. Signature Service not requested.', 'delivered_reception'],
    ['Delivered, Parcel Locker -> Your item was delivered to a parcel locker at 6:13 pm on December 1, 2025 in EXAMPLE TOWN, OH.', 'delivered_locker'],
    ['Delivered, Door/Yard. For Delivery Issues & Tracking Support, Contact us', 'delivered_door'],
    ['We have delivered your item and left at your front door, please contact your local depot for any enquiries', 'delivered_door'],
    ['Your parcel has been delivered to a safe place (Front Porch)', 'delivered_safe_place'],
    ['Delivered — Left at garage. Signature Service not requested.', 'delivered_no_handover'],
    ['Delivered, Left with Individual', 'delivered_at_address'],
    ['Your order has been delivered successfully, Receiver Type: Self or family.', 'delivered_at_address'],
    ['Your order has been delivered successfully, Receiver Type: Self.', 'delivered_to_recipient'],
    ['The parcel has been successfully delivered to the recipient', 'delivered_to_recipient'],
    ['Delivered by Hand to Recipient, PIN: No, Door NO: -.', 'delivered_to_recipient'],
    ['Delivered — Delivered to recipient at FedEx Office', 'collected_by_recipient'],
    ['Delivered (Parcel collected from the locker)', 'collected_by_recipient'],
    ['Picked up at locker by customer', 'collected_by_recipient'],
    ['THE RECIPIENT HAS PICKED UP THE SHIPMENT FROM THE PACKSTATION.', 'collected_by_recipient'],
  ])('reads %s in English', (words, id) => {
    expect(told(words)).toEqual({ id, language: 'en' });
  });

  it.each([
    ['de', 'Das Paket wurde bei einem Nachbarn abgegeben.', 'delivered_neighbor'],
    ['de', 'Sendung in Postkasten zugestellt', 'delivered_mailbox'],
    ['de', 'Sendung wurde an Kolleg∗in an Lieferadresse zugestellt', 'delivered_at_address'],
    ['de', 'Das Paket wurde erfolgreich zugestellt (abgestellt / eingeworfen).', 'delivered_no_handover'],
    ['de', 'Die Sendung wurde vom Empfänger an der Abholstelle abgeholt', 'collected_by_recipient'],
    ['fr', 'Votre colis est livré à votre voisin. Son nom est indiqué sur l\'avis déposé dans votre boîte aux lettres.', 'delivered_neighbor'],
    ['fr', 'Votre envoi a été distribué au gardien ou à l\'accueil.', 'delivered_reception'],
    ['fr', 'Livré dans la boite aux lettres', 'delivered_mailbox'],
    ['fr', 'Livraison effectuée (Colis remis sur présentation du code PIN ou QR code (sans signature))', 'delivered_to_recipient'],
    ['fr', 'Votre colis est livré . Colis retiré et signé par le destinataire', 'collected_by_recipient'],
    ['it', 'Consegnato in portineria', 'delivered_reception'],
    ['it', 'La spedizione è stata consegnata vicino alla porta', 'delivered_door'],
    ['it', 'Consegnato Il pacco è stato ritirato dal destinatario!', 'collected_by_recipient'],
    ['es', 'Envío entregado al destinatario', 'delivered_to_recipient'],
    ['es', 'Paquete entregado a un vecino', 'delivered_neighbor'],
    ['pt', 'Objeto entregue ao destinatário', 'delivered_to_recipient'],
    ['pt', 'O pacote foi assinado! O signatário é [familiar], se você tiver alguma dúvida, entre em contato', 'delivered_at_address'],
    ['pt', 'O pacote foi assinado! O signatário é [vizinho], se você tiver alguma dúvida, entre em contato', 'delivered_neighbor'],
    ['pt', 'Recolhido pelo cliente', 'collected_by_recipient'],
    ['pl', 'Odebrana przez Klienta', 'collected_by_recipient'],
    ['zh', '您的快件已送达，签收人：【门卫代收】。如有疑问请联系快递员【某某】', 'delivered_reception'],
    ['zh', '您的快件已投递，收件人:家门口。如遇找不到包裹等问题，请联系快递员', 'delivered_door'],
    ['zh', '您的快件已领取，收件人在[示例驿站]取件（凭取件码领取），如有疑问请联系站点', 'collected_by_recipient'],
  ])('reads %s: %s', (language, words, id) => {
    expect(told(words)).toEqual({ id, language });
  });

  it('leaves a delivery alone whose words do not tell, or leave it open', () => {
    for (const words of [
      'Delivered', 'Delivered by Example Town DO', 'The shipment was delivered to the recipient address.',
      'Delivered — Delivered to address other than recipient',
      'Parcel is delivered successfully or that the parcel is collected successfully from a DPD Parcel Shop.',
      'Delivered. Shipment delivered to recipient or authorized representative', 'Envío entregado al destinatario o autorizado',
      'Delivered., The journey of the parcel from the Sender to the Recipient has ended, but it does not have to mean the end of our acquaintance',
      'Delivered. If you cannot find it, please check your mailbox or ask your neighbours', 'Delivered, COD amount collected',
      'Delivered at the delivery address , PIN: No , Door NO: -.', 'Votre colis est livré. Un avis a été déposé dans votre boîte aux lettres.',
      'Die Sendung wurde an der Empfangsadresse zugestellt.', 'Your order has been delivered successfully, Receiver Type: Others.',
      '正常签收，如有疑问请联系驿站前台', 'Delivered to VOISIN',
      'Delivered. Not left with a neighbour', 'Delivered, no neighbour was available', 'Delivered, letter box too small',
      'The parcel was delivered in Porch Street', 'Delivered in Neighbor Town', 'Delivered at Locker Hill',
      'Parcel has been collected from the shipper and delivered', 'Pacco ritirato dal mittente', "Colis retiré chez l'expéditeur",
      'Encomenda recolhida no remetente', 'Uw pakket is opgehaald bij de afzender',
    ]) expect(told(words)?.id ?? 'delivered', words).toBe('delivered');
  });

  it('reads the way it was handed over beside the one it was not', () => {
    for (const [words, id] of [
      ['Letter box too small, left with neighbour', 'delivered_neighbor'], ['Recipient not home, left with neighbour', 'delivered_neighbor'],
      ['Delivered in Porch Street, left in mailbox', 'delivered_mailbox'], ['Entregue no locker', 'delivered_locker'],
      ['Nicht an der Haustür übergeben, bei einem Nachbarn abgegeben', 'delivered_neighbor'],
    ] as const) expect(told(words)?.id, words).toBe(id);
  });

  it('tells a delivery at an address from a collection', () => {
    for (const words of ['Delivered - Left in a safe place', 'Votre colis a été livré en boîte aux lettres', '您的快件已送货上门，签收人：本人', '包裹已按址投递！', 'Zugestellt an Ihren Nachbarn']) {
      expect(broughtToAddress(words), words).toBe(true);
    }
    for (const words of [undefined, 'Delivered', 'Votre colis a été retiré au point relais', '您的快件已签收，如需送货上门请联系快递员', 'Delivered. If you did not get it, ask your neighbour', 'Collected from locker']) {
      expect(broughtToAddress(words), words).toBe(false);
    }
  });

  it('gives every reader the template where the words are in two languages', () => {
    expect(told('Seu pacote foi entregue a [Exemplo] [Receptionist]')).toEqual({ id: 'delivered_reception', language: 'und' });
    expect(told('Signed by 3rd party (家门口). Thank you for using us.')).toEqual({ id: 'delivered_door', language: 'und' });
  });

  it('says it of a delivery alone, and only where the carrier\'s own entry does not say how', () => {
    const words = 'Delivered, Left with Individual';
    expect(scanTemplate('not-a-carrier', { description: words })?.id).not.toBe('delivered_at_address');
    expect(scanTemplate('not-a-carrier', { description: words, stage: 'returned' })?.id).not.toBe('delivered_at_address');
    // Mondial Relay's entry says that it is delivered, its words to whom.
    expect(scanTemplate('mondial-relay', { description: 'Colis livré au destinataire', stage: 'delivered' })).toEqual({ id: 'delivered_to_recipient', language: 'fr' });
    // The locker the entry knows of as the way the recipient got it.
    expect(scanTemplate('dhl', { description: 'Abholung aus Packstation', stage: 'delivered' })?.id).toBe('collected_by_recipient');
  });
});
