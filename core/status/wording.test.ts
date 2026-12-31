import { describe, expect, it } from 'vitest';
import { classifyWording, wordingStage } from './wording.js';
import { trackingLanguageStage } from './language.js';
import deppon from '../../carriers/deppon/statuses.json' with { type: 'json' };
import jAndTCn from '../../carriers/j-and-t-cn/statuses.json' with { type: 'json' };
import jumppoint from '../../carriers/jumppoint/statuses.json' with { type: 'json' };

describe('classifyWording', () => {
  it.each(['Not delivered to sender', 'Will be delivered back to sender', 'May have been delivered to the sender',
    "Wasn't delivered back to shipper", 'To be delivered to the shipper', 'Being delivered back to sender', 'Will not be delivered to sender'])(
    'does not complete sender delivery from %s', wording => {
      expect(trackingLanguageStage(wording)).toBe('exception');
      expect(wordingStage(wording)).toBe('exception');
    },
  );
  it.each(['Returning to sender', 'Return to sender', 'The item will be returned to sender',
    'To be returned to the sender', 'The item is being returned to the sender', 'Return initiated',
    'Will soon be returned to sender', 'Not yet returned to sender', 'Could not be returned to sender',
    'Cannot be returned to sender', 'Will not be returned to sender', "Hasn't been returned to sender",
    'Hasn’t yet been returned to the sender', "Won't be returned to sender", "Wasn't returned to sender",
    'May be returned to sender', 'Should be returned to sender', 'Might have been returned to sender',
    'Will have been returned to sender', 'Could already have been returned to sender',
    'Back to sender in transit', 'Back to sender: on its way'])(
    'keeps %s nonterminal', wording => {
      expect(wordingStage(wording)).toBe('exception');
    },
  );

  it('reads a non-breaking or Unicode hyphen as an ASCII one', () => {
    for (const wording of ['Awaiting pick-up', 'Parcel ready for pick-up at the post office', 'Out-for-delivery']) {
      for (const hyphen of ['\u2010', '\u2011']) expect(classifyWording(wording.replaceAll('-', hyphen))).toEqual(classifyWording(wording));
    }
    expect(classifyWording('Awaiting pick\u2011up')).toEqual({ stage: 'ready_for_pickup', source: 'wording:language' });
  });
  it('never reads a pickup that did not happen, or is still to come, as the acceptance', () => {
    for (const wording of ['Not picked up', 'Parcel not picked up by the recipient', "Parcel wasn't picked up",
      'The recipient has not picked up the shipment from the retail outlet within the seven-day storage period',
      'Consignment has not been picked up', 'Shipment(s) not picked up due to backlog, pickup order cancelled', 'Item not collected',
      'Uncollected parcel', 'Die Sendung wurde nicht abgeholt', "Le colis n'a pas été retiré", 'Il pacco non è stato ritirato',
      'No se ha recogido el envío']) expect(trackingLanguageStage(wording), wording).toBe('exception');
    // One yet to be made waits for whoever the scan names.
    for (const wording of ['Shipment not yet picked up by the courier', 'Label created, not yet picked up',
      'Not yet picked up by the last-mile carrier']) expect(trackingLanguageStage(wording), wording).toBe('registered');
    expect(trackingLanguageStage('Parcel not yet collected by the recipient')).toBe('ready_for_pickup');
    // Poczta Polska's one-word statuses, as Yanwen relays them in Polish.
    expect(['Przygotowana', 'Nadana', 'W transporcie', 'W doręczeniu', 'Doręczona', 'Udostępnienie EPO'].map(trackingLanguageStage))
      .toEqual(['registered', 'accepted', 'in_transit', 'out_for_delivery', 'delivered', undefined]);
    for (const wording of ['If not picked up within 7 days the parcel returns', 'Shipment will be picked up as scheduled', 'To be picked up by courier']) {
      expect(trackingLanguageStage(wording), wording).toBeUndefined();
    }
    for (const wording of ['Picked up', 'Shipment has been picked up by the courier']) expect(trackingLanguageStage(wording), wording).toBe('accepted');
    // A request about the parcel taken up is not the parcel.
    expect(trackingLanguageStage('Nous avons bien pris en charge de votre demande, une réponse vous sera apportée prochainement sur votre suivi/ici.')).toBeUndefined();
    expect(trackingLanguageStage('Colis pris en charge en Point Relais')).toBe('accepted');
    // One the recipient can make now is the parcel waiting for them, unless the courier is to make it.
    expect(trackingLanguageStage('Item can be picked up at the Post Office')).toBe('ready_for_pickup');
    // Hermes Germany's recipient at the ParcelShop, and its driver collecting what the sender left there.
    expect(trackingLanguageStage('The shipment was successfully picked up at the Hermes Parcel Shop Example Kiosk, Sample Str. 1, 12345 Sampleton')).toBe('delivered');
    expect(trackingLanguageStage('Die Sendung wurde im Hermes PaketShop Example Kiosk, Beispielweg 1, 12345 Musterhausen erfolgreich abgeholt.')).toBe('delivered');
    expect(trackingLanguageStage('Die Sendung wurde von Hermes aus dem PaketShop abgeholt.')).toBe('accepted');
    // Nor is one that failed, that a courier made, or that goes on its way.
    for (const wording of ['Die Sendung wurde im Hermes PaketShop Example Kiosk nicht erfolgreich abgeholt',
      'Die Sendung wurde im Hermes PaketShop Example Kiosk noch nicht erfolgreich abgeholt',
      'Die Sendung wurde im Hermes PaketShop Example Kiosk durch unseren Zusteller erfolgreich abgeholt',
      'The shipment was successfully picked up at the Hermes ParcelShop by our courier',
      'The package was successfully picked up at the Hermes ParcelShop and is on its way']) {
      expect(trackingLanguageStage(wording), wording).not.toBe('delivered');
    }
    expect(trackingLanguageStage('Parcel can be collected by the courier')).toBeUndefined();
  });

  it.each(["Il va être retourné à l'expéditeur", "Retour à l'expéditeur en cours", "Votre colis est en cours de retour vers l'expéditeur",
    "Le colis sera livré à son expéditeur", 'Die Sendung wird an den Absender zurückgesendet', 'Die Sendung ist auf dem Rückweg zum Absender',
    'Aufgrund einer Beschädigung der Umverpackung wurde die Sendung von DHL nachverpackt und befindet sich jetzt auf dem Weg zum Absender.',
    'Sendung wird retourniert', 'Il pacco sarà restituito al mittente', 'In restituzione al mittente',
    'In resa al mittente', 'In corso di resa al mittente', 'Resa al mittente in corso', 'Avviata la resa al mittente', 'Reso avviato',
    'Het pakket wordt teruggestuurd naar de afzender', 'Przesyłka zostanie zwrócona do nadawcy', 'Zwrot do nadawcy',
    'Devolver a origen', 'Will be returned to the shipper', 'Unsuccessful delivery, Incorrect Address/Item returned to sender', 'Your parcel will be returned to its origin', 'Return in progress',
    "Retour à l'expéditeur", 'Retour expéditeur', 'Zurück an Absender', 'Rücksendung an den Absender', 'Ritorno al mittente',
    'Retour afzender', 'Terug naar de afzender', 'Retorno al remitente'])(
    'keeps a return under way nonterminal in any language: %s', wording => {
      expect(classifyWording(wording)).toEqual({ stage: 'exception', source: 'wording:language' });
    },
  );

  it.each(["Votre colis est livré à son expéditeur à la suite d'un retour.", "Le colis est livré à l'expéditeur",
    "Colis en retour, livré à l'expéditeur", 'Paket wurde an den Absender zugestellt', 'Die Sendung wurde dem Absender zugestellt',
    'Il pacco è stato consegnato al mittente', 'Het pakket is afgeleverd bij de afzender', 'Teruggestuurd naar afzender',
    'Przesyłka doręczona do nadawcy', 'Przesyłka zwrócona do nadawcy', 'The return was handed over to the sender',
    "Retour à l'expéditeur effectué", "Retour à l'expéditeur, livré à l'expéditeur", 'Rücksendung an Absender zugestellt',
    'Sendung an den Absender zurückgesendet', 'Zwrócono do nadawcy', 'Resa al Mittente'])(
    'reads a parcel delivered back to its sender as returned, not delivered: %s', wording => {
      expect(classifyWording(wording)).toEqual({ stage: 'returned', source: 'wording:language' });
    },
  );

  it('takes a parcel for back with its sender only where the scan names them or says no more', () => {
    for (const [wording, stage, source] of [
      ['Returned', 'returned', 'wording:returned'], ['Your parcel has been returned.', 'returned', 'wording:returned'], ['Returned to Merchant', 'returned', 'wording:returned'],
      ['Order returned to vendor', 'returned', 'wording:returned'], ['Retourné au vendeur', 'returned', 'wording:returned'], ['We have returned the parcel back to the sender.', 'returned', 'wording:returned'],
      // A depot, a station or a partner that took it back between two rounds.
      ['Returned to hub', 'in_transit', 'none'], ['Returned To Station', 'in_transit', 'none'], ['Shipment Returned to Warehouse', 'in_transit', 'none'], ['Returned by Airline', 'in_transit', 'none'],
      ['Your order was successfully returned to Example for redelivery.', 'in_transit', 'none'], ['Retourné au centre', 'in_transit', 'none'],
      // The way back that starts, or goes on.
      ['The shipment item will be returned.', 'exception', 'wording:returning'], ['Your parcel is being returned to seller', 'exception', 'wording:returning'],
      ['The Parcel was returned due to aviation security', 'exception', 'wording:returning'], ['Shipment returned - storage period exceeded.', 'exception', 'wording:returning'],
      ['Retour - Empfängeradresse ungenügend', 'exception', 'wording:returning'], ['Le retour du colis a commencé', 'exception', 'wording:returning'],
      ['Возвращается отправителю', 'exception', 'wording:returning'], ['Vrácená (odepřeno přijetí)', 'exception', 'wording:returning'],
    ] as const) expect(classifyWording(wording), wording).toEqual({ stage, source });
  });

  it('reads no return in a pickup at the sender', () => {
    expect(wordingStage('Ripresa al mittente')).not.toBe('returned');
  });

  it('still reads deliveries to come to the recipient as forecasts', () => {
    expect(wordingStage('Die Sendung wird morgen zugestellt')).toBe('in_transit');
    expect(wordingStage('Uw pakket wordt vandaag bezorgd')).toBe('in_transit');
    expect(wordingStage('Die Sendung konnte nicht zugestellt werden und wurde an den Absender zurückgeschickt')).toBe('returned');
  });

  it('reads the way to the sender as a return only for the parcel, not for a courier collecting it', () => {
    expect(wordingStage('Das Paket ist auf dem Weg zum Absender')).toBe('exception');
    expect(wordingStage('Der Fahrer ist auf dem Weg zum Absender, um die Sendung abzuholen')).not.toBe('exception');
  });

  it.each(['Returned to sender', 'Has been returned to the sender', 'Delivered back to sender',
    'Delivered to the shipper', 'Has been delivered back to the sender',
    'Has already been returned to sender', 'The item was not delivered and has been returned to sender',
    'Not delivered to recipient; delivered back to sender'])(
    'recognizes completed sender delivery: %s', wording => {
      expect(wordingStage(wording)).toBe('returned');
    },
  );

  it('names the rule that decided the stage', () => {
    expect(classifyWording('Delivery attempt failed')).toEqual({ stage: 'failed_attempt', source: 'wording:language' });
    expect(classifyWording('Confirmation of receipt')).toEqual({ stage: 'delivered', source: 'wording:delivered' });
    expect(classifyWording('Parcel is out for delivery')).toEqual({ stage: 'out_for_delivery', source: 'wording:language' });
    expect(classifyWording('Reported')).toEqual({ stage: 'registered', source: 'wording:language' });
  });

  it('reads a German delivery under way as out for delivery, and one booked, chosen or stopped as no round', () => {
    for (const wording of ['Zustellung heute', 'Zustellung heute Morgen', 'Ihre Sendung befindet sich in der Zustellung', 'Die Sendung wurde zur Zustellung übergeben']) {
      expect(classifyWording(wording), wording).toEqual({ stage: 'out_for_delivery', source: 'wording:out_for_delivery' });
    }
    for (const wording of ['Ein WunschTag für die Zustellung wurde gebucht.', 'Wunschzustellung gebucht', 'Zustellung an Nachbarn gewünscht',
      'Ablageort für die Zustellung festgelegt', 'Zustellung ist gestoppt',
      'Wir planen aktuell die Zustellung deiner Bestellung.', 'Die Zustellung ist in Planung',
      'Zur Terminabstimmung für die Zustellung rufen wir dich an.',
      'Aufgrund des Feiertags erfolgt die Zustellung am nächsten Werktag', 'Zustellung am folgenden Tag', 'Die Zustellung erfolgt morgen']) {
      expect(classifyWording(wording), wording).toEqual({ stage: 'in_transit', source: 'none' });
    }
  });

  it("reads CTT Express's incident of a local holiday as on its way, as providers relay it", () => {
    expect(classifyWording('Incidencia en el reparto: Envío demorado por festivo local')).toEqual({ stage: 'in_transit', source: 'wording:language' });
    expect(classifyWording('Incidencia en el reparto').stage).toBe('exception');
  });

  it("reads FAN Courier's round as a provider relays it as out for delivery", () => {
    for (const wording of ['Shipment taken over for delivery', 'Delivery in process']) {
      expect(classifyWording(wording).stage, wording).toBe('out_for_delivery');
    }
  });

  it("reads TipTop's leg to its next hub as in transit", () => {
    expect(classifyWording('Send it to the next stop', 'pending')).toEqual({ stage: 'in_transit', source: 'wording:language' });
  });

  it("reads a provider's German air and sea legs and its round", () => {
    for (const wording of ['An die Fluggesellschaft übergeben', 'Abgefahren vom Ursprungsport', 'Am Zielhafen angekommen',
      'Ankunft in der Zielstadt, bereit zur Verteilung an die Poststelle']) {
      expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'in_transit', source: 'wording:language' });
    }
    for (const wording of ['Paket wird gerade zugestellt', 'Wird zugestellt']) {
      expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'out_for_delivery', source: 'wording:language' });
    }
    for (const wording of ['Paket wird gerade nicht zugestellt', 'Die Sendung wird morgen zugestellt']) {
      expect(classifyWording(wording, 'pending').stage, wording).not.toBe('out_for_delivery');
    }
    // The local courier holding the parcel before it books the delivery: no round yet.
    expect(classifyWording('Der Kurier hat dieses Paket zur Zustellung erhalten und wird bald eine Lieferzeit festlegen', 'pending'))
      .toEqual({ stage: 'in_transit', source: 'wording:language' });
    expect(trackingLanguageStage('Der Kurier hat dieses Paket zur Zustellung erhalten und wird bald eine Lieferzeit festlegen')).toBe('in_transit');
  });

  it("reads a provider's Spanish relay of a consolidator's steps, and its hand-over to the last mile, as no delivery", () => {
    for (const wording of ['Escaneo en almacén, embolsado', 'Escanear el recibo', 'Número de guía aérea maestra recibido', 'Salir del almacén',
      'Llegando al aeropuerto de salida, en proceso de organizar', 'Salió a tiempo del aeropuerto de origen',
      'Entregado a la empresa de última milla', 'Received from Flight, qty: 2, weight: 328']) {
      expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'in_transit', source: 'wording:language' });
    }
    expect(classifyWording('Se recibió la información del envío', 'pending')).toEqual({ stage: 'registered', source: 'wording:language' });
    // The flight's planned departure is no step.
    expect(classifyWording('Hora estimada de salida 12/18 18:55', 'pending')).toEqual({ stage: 'pending', source: 'none' });
  });

  it("reads a post's office of exchange taking the item in, its bag's arrival, a forwarder's city departure and a depot preparing a later round, as in transit", () => {
    for (const wording of ['Item received at inbound office of exchange', 'Item received at outbound office of exchange', 'leave the city',
      'Bag received in destination country', 'Preparing for delivery']) {
      expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'in_transit', source: 'wording:language' });
    }
  });

  it("reads the flight, customs and warehouse steps a provider relays bare, and a post's first steps as Postal Ninja relays them", () => {
    for (const wording of ['Documents Received, qty: 6, weight: 984', 'Flight', 'Transshipment - Transfer', 'Move in', 'Move out',
      'Scanned for bundling', 'IN THE CLASSIFICATION PROCESS']) {
      expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'in_transit', source: 'wording:language' });
    }
    expect(classifyWording('PRE-IMPOSITION', 'pending')).toEqual({ stage: 'registered', source: 'wording:language' });
    expect(classifyWording('ENTRY TO THE MAIL', 'pending').stage).toBe('accepted');
    // The papers alone, without the airline's pieces, say nothing of the parcel.
    expect(classifyWording('Documents received', 'pending').source).toBe('none');
  });

  it("reads DHL's simplified delivery to a business customer, booked at the parcel center, as delivered", () => {
    for (const wording of ['Vereinfachte Zustellung', 'Vereinfachte Firmenzustellung']) {
      expect(classifyWording(wording), wording).toEqual({ stage: 'delivered', source: 'wording:language' });
    }
  });

  it('reads a German substitute delivery to another person present at the address as delivered', () => {
    for (const wording of ['Andere Gründe / Zustellung an andere anwesende Person', 'Zustellung an eine andere anwesende Person']) {
      expect(classifyWording(wording), wording).toEqual({ stage: 'delivered', source: 'wording:language' });
    }
    expect(classifyWording('Keine Zustellung an andere anwesende Person gewünscht').stage).not.toBe('delivered');
  });

  it('classifies carrier-reported problems as exception', () => {
    expect(classifyWording('Colis endommagé')).toEqual({ stage: 'exception', source: 'wording:language' });
    expect(classifyWording('Package refused by the recipient')).toEqual({ stage: 'exception', source: 'wording:language' });
    expect(classifyWording('Indirizzo errato')).toEqual({ stage: 'exception', source: 'wording:language' });
    expect(classifyWording('Carrier exception')).toEqual({ stage: 'exception', source: 'wording:exception_incident' });
    expect(classifyWording('Updated delivery address required from customer')).toEqual({ stage: 'exception', source: 'wording:language' });
    // Relayed in capitals and cut short, for a parcel filed under no carrier.
    for (const wording of ['NON-EXISTENT/INCOMPLETE ADDRES', 'Non-existent address']) {
      expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'exception', source: 'wording:language' });
    }
    expect(wordingStage('Przesyłka zatrzymana')).toBe('exception');
  });

  it('keeps missed delivery attempts and returns out of exception', () => {
    expect(wordingStage('Delivery attempt, recipient absent')).toBe('failed_attempt');
    expect(wordingStage('Non livré, destinataire absent')).toBe('failed_attempt');
    // Like "Return to sender", the bare noun says where the parcel goes, not that it got there:
    // the return is under way until a scan says it reached the sender.
    expect(wordingStage('Retour à l\'expéditeur')).toBe('exception');
    expect(wordingStage('Retourné à l\'expéditeur')).toBe('returned');
  });

  it('reads missed rounds worded around the attempt, the absent recipient or a closed business', () => {
    for (const wording of [
      "We've attempted to deliver the shipment, but the customer was not available at the time. Not to worry, the delivery has been rescheduled",
      "We've attempted to deliver the shipment, but the customer was not available at the time. Not to worry, the delivery will be re-attempted",
      'Attempted delivery - receiver unavailable',
      'Absence. Attempted delivery.',
      '<User not at home>',
      'Unsuccessful delivery. Reason : Absence of addressee Result :',
      // Poste Italiane's failed round, which names the day the next one starts from.
      'Non è stato possibile effettuare la consegna. La spedizione sarà in consegna il primo giorno lavorativo utile a partire dal 2026-01-01 00:00',
      // Poste Italiane's locker failure as a universal provider relays it in English.
      'Delivery not successful due to locker not available. The shipment will be delivered on the next business day.',
      "We're sorry but we were unable to complete your delivery. Please continue to check your tracking for real time updates",
      'The driver tried to deliver the package, but the business was closed. We will reattempt up to 3 times. Contact us with any access or delivery instructions',
      'Business closed. Please provide hours',
      // A business's goods receipt closed, as a provider relays Dachser's in English.
      'Information - Goods receipt dept. closed. Info:concertar',
      // Bring's missed round as a provider relays it in English.
      'Delivery of the shipment has been attempted, but there was nobody available to receive it/the store was closed.',
      'Delivery was attempted',
      // The card a missed round leaves, as YunExpress relays Australia Post's scan.
      '1 item has been transferred to 0000 (example) card left', 'Card left - item held at post office', 'Carded',
      // Indian couriers' hyphenated or spaced "undelivered" is no delivery.
      'Un-Delivered', 'Un Delivered', 'Undelivered',
      // Nor is the word run into an operational code, as Ekart writes its failed round beside its hub.
      'ShipmentUndeliveredAttempted - ExampleHub', 'UndeliveredAttempted', 'NotDelivered',
      // DHL's failed round as a universal provider relays it in English.
      'Delivery not possible. Pickup information will follow by mail', 'Delivery not possible. Forwarding in postal retail outlet',
      'Delivery was not possible', 'Delivery impossible',
      // Cainiao's last mile when the pickup point would not take the parcel in (closed).
      'Delivered to PUDO Failure', 'Your shipment has been failed to be delivered to the parcelshop [parcelshop closed]',
    ]) expect(classifyWording(wording)).toEqual({ stage: 'failed_attempt', source: 'wording:language' });
    // A scheduled attempt, a sender pickup attempt or a hypothetical absence is not a missed round.
    for (const wording of [
      'Attempted delivery tomorrow', 'Attempted delivery scheduled for tomorrow', 'Delivery will be attempted tomorrow',
      'Pickup attempted', 'Pickup attempted - business closed', 'Attempted pickup, customer not available',
      'Pickup attempted - card left', 'Parcel discarded',
      'If you are not at home, the courier will leave the parcel with a neighbour',
      'If the recipient is not available, the parcel goes to the nearest pickup point',
    ]) expect(wordingStage(wording, 'pending')).not.toBe('failed_attempt');
  });

  it('reads the postal and aggregator labels of first scans, the round and delivery', () => {
    for (const [wording, stage] of [
      ['Posting/Collection', 'accepted'],
      ['Posted', 'accepted'],
      ['Origin Scan', 'accepted'],
      ['The shipment has been received at our Aramex origin office and will continue its journey to the destination country', 'accepted'],
      ['The shipment item has been dropped off after latest drop-off time.', 'accepted'],
      ['Item created', 'registered'],
      ['Item out for physical delivery', 'out_for_delivery'],
      ['Final delivery', 'delivered'],
    ] as const) expect(classifyWording(wording)).toEqual({ stage, source: 'wording:language' });
    for (const wording of ['Final delivery attempt tomorrow', 'Posted to the wrong address']) {
      expect(wordingStage(wording, 'pending')).not.toBe('delivered');
      expect(wordingStage(wording, 'pending')).not.toBe('accepted');
    }
  });

  it('tells a courier on the round from a notice that only mentions the round', () => {
    expect(classifyWording("An Aramex Delivery Champion has the shipment and is expected to reach the customer's doorstep shortly"))
      .toEqual({ stage: 'out_for_delivery', source: 'wording:language' });
    // New instructions with the round still to come, like "Delivery option requested".
    expect(wordingStage('The customer has shared new delivery instructions and the status will be updated once shipment is out for delivery'))
      .toBe('in_transit');
    // A depot's receipt with the round still to come, as Apple Express words it.
    expect(wordingStage('Parcel Received, Out for Delivery Soon')).toBe('in_transit');
    // Evri's depot, as a provider relays it: the round is still to come.
    expect(wordingStage("Your parcel is at the delivery depot and we'll let you know when it's out for delivery")).toBe('in_transit');
  });

  it('keeps sender pre-advice and labels the carrier has not received at registered', () => {
    for (const wording of [
      'We have received a notification from your shipper that they are preparing an item for you. The tracking information will be updated when the parcel is handed over to PostNord.',
      'Shipper generated a new shipment label, but the shipment has not been handed over to Aramex, yet. Shipment will be updated once collected from shipper and received in Aramex offices',
      'The package data was sent to OnTrac, but we have yet to receive the package from the sender. Tracking will update once it arrives. Please contact the sender for more information',
      // Lietuvos paštas' label, as aggregators relay it for a parcel filed under no carrier.
      'The label for the parcel has been created',
      // PostNL's pre-alert, as aggregators relay it.
      'Pre-alerted shipment enriched by PostNL management', 'Shipment pre-alerted',
      // Paquetexpress's web-services and online labels, as aggregators relay them with the account that made them.
      'Documentación De Servicios Web', 'Documentación De Servicios Web POR Sampleuser', 'Documentación En Línea POR Sampleuser',
      // An electronic advice, abbreviated as Ship24 relays it.
      'Elec Advice recd by carrier',
    ]) expect(classifyWording(wording, 'pending')).toEqual({ stage: 'registered', source: 'wording:language' });
    // The carrier itself taking the parcel is still acceptance.
    expect(wordingStage('The parcel was handed over to GLS.')).toBe('accepted');
    // A handover that has not happened is not, with or without "yet".
    for (const wording of ['The parcel has not been handed over to GLS.', "The parcel hasn't been handed over to DPD",
      'Shipment not handed over to the carrier']) {
      expect(classifyWording(wording), wording).toEqual({ stage: 'registered', source: 'wording:language' });
    }
    // Nor is a parcel not handed to the recipient's side or to customs still with its sender.
    for (const wording of ['The parcel was not handed over to the recipient', 'Parcel was not handed over to a neighbour',
      'Parcel has not been handed over to customs', 'The parcel was not handed to you', 'Parcel not handed to the person named']) {
      expect(wordingStage(wording), wording).not.toBe('registered');
    }
  });

  it('reads the data registered, and a collection from the sender that failed, as registered', () => {
    for (const wording of ['Data registered', 'DATA REGISTERED TO DHL', 'Shipment data has been registered', 'Pickup failed: parcel not ready',
      'Pick-up failed - parcel not ready', 'Collection unsuccessful, the parcel was not ready for collection', 'Pickup failed: business closed']) {
      expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'registered', source: 'wording:language' });
      expect(trackingLanguageStage(wording), wording).toBe('registered');
    }
    // Customs data and a failed delivery are not.
    expect(wordingStage('Customs data registered', 'pending')).not.toBe('registered');
    expect(wordingStage('Delivery failed: parcel not ready', 'pending')).not.toBe('registered');
  });

  it('takes no failed message, collection from the sender, return or check for a missed delivery', () => {
    // A message that was not sent says nothing about the parcel.
    expect(classifyWording("Driver's notification unsuccessful.", 'pending')).toEqual({ stage: 'pending', source: 'none' });
    for (const wording of ['Pickup of the item failed.', 'Unsuccessful pick-up', 'Unsuccessful collection attempt', 'Pickup Process: Failed pickup']) {
      expect(wordingStage(wording), wording).toBe('registered');
    }
    for (const wording of ['Return to Branch Failed', 'Return failed', 'Security inspection failed', 'Payment failed', 'Failed to place the order']) {
      expect(wordingStage(wording), wording).not.toBe('failed_attempt');
    }
    // The recipient's own collection, and the round, are missed ones.
    for (const wording of ['Unsuccessful delivery', 'Failed collection from pickup point', 'Self pickup failed', 'Return trip: delivery failed']) {
      expect(wordingStage(wording), wording).toBe('failed_attempt');
    }
  });

  it('reads "received at" as the acceptance only where it was received', () => {
    for (const wording of ['NOT RECEIVED AT PILOT HUB', 'Not Received at Warehouse', 'RETURN RECEIVED AT WAREHOUSE']) {
      expect(wordingStage(wording), wording).not.toBe('accepted');
    }
    expect(wordingStage('Item received at delivery office')).toBe('accepted');
  });

  it('reads the start of a page\'s text pasted into one scan', () => {
    expect(classifyWording(`Out for delivery${' and more'.repeat(3_000)}`).stage).toBe('out_for_delivery');
    expect(classifyWording(`${'and more '.repeat(3_000)}delivered`, 'pending')).toEqual({ stage: 'pending', source: 'none' });
  });

  it('reads a handover that has not happened as registered in French, German and Italian too', () => {
    for (const wording of [
      "Le colis n'a pas encore été remis à GLS.", "Le colis n'a pas été remis au transporteur",
      'Colis pas encore confié au transporteur', "Le colis n'a jamais été remis à l'opérateur",
      'Das Paket wurde noch nicht an GLS übergeben.', 'Die Sendung ist noch nicht an den Paketdienst übergeben worden',
      'Paket noch nicht an DPD übergeben', 'Il pacco non è ancora stato affidato a GLS.',
      'Spedizione non affidata al corriere', "Pacco non ancora affidato all'operatore",
    ]) expect(classifyWording(wording), wording).toEqual({ stage: 'registered', source: 'wording:language' });
    // The handover made keeps its reading.
    for (const [wording, stage] of [
      ['Le colis a été remis à GLS.', 'accepted'], ['Le colis a été remis au transporteur', 'in_transit'],
      ['Il a été remis au transporteur pour son acheminement.', 'in_transit'],
      ['Das Paket wurde an GLS übergeben.', 'accepted'], ['Il pacco è stato affidato a GLS.', 'accepted'],
    ] as const) expect(wordingStage(wording), wording).toBe(stage);
    // So does what else the scan reports.
    expect(wordingStage('Im Paketzentrum angekommen; noch nicht an den Zusteller übergeben')).toBe('in_transit');
    // Only a handover to a carrier or an operator that has not happened: not one that
    // cannot or will not happen, nor one to the recipient's side, a place, the sender or
    // customs, nor an idiom. Each keeps the reading it had.
    for (const [wording, stage] of [
      ['Die Sendung konnte nicht an der Haustür übergeben werden', 'pending'],
      ['Das Paket wird nicht an Feiertagen übergeben', 'pending'],
      ['Le colis ne peut pas être remis au point relais', 'pending'],
      ["Le suivi n'a pas été remis à jour", 'pending'],
      ['Le colis ne sera pas remis au transporteur', 'in_transit'],
      ['Retour : colis pas remis au point relais', 'exception'],
      ['Il pacco non è stato affidato al corriere: mancata consegna', 'failed_attempt'],
      // DPD's round that missed the recipient, as YunExpress relays it, with the day agreed for the next one.
      ['Unfortunately we have not been able to deliver your parcel. New delivery date agreed upon.', 'failed_attempt'],
      ["Le colis n'a pas encore été remis au destinataire", 'pending'],
      ["Le colis n'a pas été remis à la douane", 'customs'],
      // A return not back with the sender yet reads like English "not yet returned to sender".
      ["Le colis n'a pas encore été remis à l'expéditeur", 'exception'],
      ['Das Paket wurde noch nicht an den Empfänger übergeben', 'pending'],
      ['Das Paket wurde nicht an die Packstation übergeben', 'pending'],
      ['Das Paket wurde nicht an den Zoll übergeben', 'customs'],
      ['Il pacco non è ancora stato affidato al destinatario', 'pending'],
      ["Il pacco non è stato affidato all'indirizzo indicato", 'pending'],
      ['Il pacco non è stato affidato alla dogana', 'customs'],
      // A carrier's shop, locker or pickup point is a place too, named by brand or not.
      ['Das Paket wurde noch nicht an die DHL Packstation übergeben', 'pending'],
      ['Paket noch nicht an DHL-Packstation übergeben', 'pending'],
      ['Das Paket wurde noch nicht an den GLS PaketShop übergeben', 'pending'],
      ['Das Paket wurde noch nicht an den Hermes PaketShop übergeben', 'pending'],
      ['Das Paket wurde noch nicht an den DPD Pickup Paketshop übergeben', 'pending'],
      ['Das Paket wurde noch nicht an den UPS Access Point übergeben', 'pending'],
      ['Das Paket wurde noch nicht an die Post Filiale übergeben', 'pending'],
      ["Le colis n'a pas encore été remis au Chronopost Pickup", 'pending'],
      ["Le colis n'a pas encore été remis à UPS Access Point", 'pending'],
      ["Le colis n'a pas encore été remis à la poste restante", 'pending'],
      ['Il pacco non è ancora stato affidato al BRT-fermopoint', 'pending'],
      ['Il pacco non è ancora stato affidato a InPost locker', 'pending'],
      ['Parcel not yet handed to the DHL Packstation', 'pending'],
    ] as const) expect(wordingStage(wording, 'pending'), wording).toBe(stage);
    // The carrier named on its own, or its post, still is one.
    for (const wording of ["Le colis n'a pas encore été remis à la Poste", "Le colis n'a pas encore été remis aux transporteurs",
      'Il pacco non è ancora stato affidato alle Poste', 'Das Paket ist noch nicht an die Deutsche Post übergeben worden']) {
      expect(classifyWording(wording), wording).toEqual({ stage: 'registered', source: 'wording:language' });
    }
  });

  it('reads a hold the recipient asked for as a delivery choice, not a problem', () => {
    for (const wording of [
      "Item on hold at recipient's request", 'Held at customer request', 'On hold per recipient’s request',
      'Shipment held at the request of the consignee', 'Customer requested hold',
      'Article retenu à la demande du destinataire', 'Sendung auf Wunsch des Empfängers zurückgehalten',
      'Spedizione trattenuta su richiesta del destinatario', 'Retenido a petición del destinatario',
      'Retido a pedido do destinatário', 'Przesyłka zatrzymana na prośbę odbiorcy',
    ]) expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'in_transit', source: 'wording:language' });
    // Held at a counter for the recipient to collect.
    expect(wordingStage('Held at Post Office, At Customer Request')).toBe('ready_for_pickup');
    // The recipient handed the parcel at the pickup point, not the parcel left there.
    for (const wording of ['Delivered to customer at pick up point', 'Your parcel has been delivered to the recipient at the pick-up point.', 'Delivered to addressee from parcel locker']) {
      expect(trackingLanguageStage(wording), wording).toBe('delivered');
    }
    for (const wording of ['Parcel delivered to pick up location', "Delivered to recipient's pick up point", 'Delivered to customer service at pick up point']) {
      expect(trackingLanguageStage(wording), wording).toBe('ready_for_pickup');
    }
    // Ready for the customs agent, as DealerSend words it, is customs at work.
    expect(wordingStage('Customs Agent: Ready For Pickup')).toBe('customs');
    expect(wordingStage('Fermo in ufficio postale su richiesta del destinatario')).toBe('ready_for_pickup');
    // A hold nobody asked for, or a missed attempt, keeps its own stage.
    for (const wording of ['Shipment on hold', 'Shipment held, awaiting instructions', 'Colis retenu', 'Sendung zurückgehalten']) {
      expect(wordingStage(wording), wording).toBe('exception');
    }
    expect(wordingStage("Delivery attempt failed; parcel on hold at recipient's request")).toBe('failed_attempt');
  });

  it('reads a pickup point closed or unavailable as a carrier-reported problem, not a parcel waiting there', () => {
    for (const wording of [
      // La Poste's point the recipient chose, though the sentence names the choice of a pickup point.
      'Vous aviez choisi une mise à disposition dans un point de retrait, celui-ci est temporairement indisponible. Nous '
        + 'travaillons à trouver une solution pour vous livrer le plus rapidement possible. Dès que votre Colissimo sera '
        + 'arrivé dans un point de retrait, vous recevrez une notification vous indiquant où et comment le récupérer.',
      'Le point relais que vous avez choisi est fermé. Votre colis sera livré dans un autre point relais.',
      'Pickup point closed, parcel redirected to another pickup point',
      'The pickup point is temporarily unavailable',
      'Die Packstation ist vorübergehend nicht verfügbar',
      'Il punto di ritiro è temporaneamente chiuso',
    ]) expect(classifyWording(wording), wording).toEqual({ stage: 'exception', source: 'wording:language' });
    // A condition, or a carrier's tracker named after its points, reports no closed point.
    for (const wording of [
      'Si votre point relais est fermé, votre colis sera livré dans un autre point relais.',
      'If the pickup point is closed, the parcel goes to the nearest post office',
      'Relais Colis tracking page is unavailable',
    ]) expect(wordingStage(wording, 'pending'), wording).not.toBe('exception');
    // "Indisponible" holds "disponible", which says nothing about a parcel waiting at a point.
    expect(wordingStage('Service indisponible, retrait impossible pour le moment', 'pending')).not.toBe('ready_for_pickup');
  });

  it('reads readiness at a pickup point still to come as no parcel waiting there', () => {
    for (const wording of [
      'Your package has been processed by the courier. We will notify you when it is ready for pickup at the point.',
      'Your parcel will be delivered to your chosen InPost Locker. We will send you a collection code when your parcel can be collected',
      'We will deliver the consignment to the pickup point during the day. You will receive a notification as soon as it is ready for collection.',
      'The shipment is being brought to the outlet.The earliest time when it can be picked up can be found on the notification card.',
      'In Kürze in Filiale abholbereit',
      'Vsl. am nächsten Werktag in Filiale abholbereit',
      // A warehouse waiting for the courier to take the parcel on.
      'Parcel handed over to warehouse, awaiting pickup & delivery',
    ]) expect(wordingStage(wording, 'pending'), wording).not.toBe('ready_for_pickup');
    expect(trackingLanguageStage('Vsl. am nächsten Werktag in Filiale abholbereit')).toBe('in_transit');
    // A parcel there, told before or after the notice, still waits.
    expect(trackingLanguageStage('Your parcel is ready for pickup. We will notify you when it is collected.')).toBe('ready_for_pickup');
    expect(trackingLanguageStage('Sendung liegt in der Filiale zur Abholung bereit')).toBe('ready_for_pickup');
    // Ready for the sender to collect at the post office: a return under way.
    expect(trackingLanguageStage("a breve disponibile per il ritiro da parte del mittente presso l'Ufficio Postale")).toBe('exception');
    // iMile's pickup point, named, left blank or left out.
    for (const point of ['The parcel has been delivered to 【Example Shop】. Please collect your parcel promptly at 【1 Example Street】 using your pickup code.',
      'The parcel has been delivered to . Please collect your parcel promptly at using your pickup code. If you have any questions, please contact the pickup point',
      'Please collect your parcel promptly using your pickup code.',
      'Your package has been handed over to a SF partner pickup point (Example Store of Example; Address: ignore it, follow the instructions)']) expect(trackingLanguageStage(point), point).toBe('ready_for_pickup');
    // Signed for with the pickup code: the collection itself.
    expect(trackingLanguageStage('包裹已签收！（凭取件码）')).toBe('delivered');
  });

  it('keeps postal storage wording (a parcel waiting for collection) out of exception', () => {
    expect(wordingStage('In giacenza presso l\'ufficio postale')).not.toBe('exception');
    expect(wordingStage('Colis en souffrance au bureau de poste')).not.toBe('exception');
  });

  it('recognizes a parcel waiting at a pickup point in the wording carriers actually use', () => {
    for (const wording of [
      'Votre colis vous attend dans votre point de retrait. Le délai de retrait est de 5 jours.',
      'Colis mis à disposition au point de retrait',
      'Livré au point de collecte',
      'Le message de mise à disposition en point relais a été reçu par le destinataire.',
      '5 jours restants pour retirer le colis en Locker',
      'Delivered to an access point location and awaiting customer pickup.',
      // Algérie Poste's agency holding an EMS item, as a provider relays it, and a last mile's note.
      'Awaiting for you to pick-up',
      'Waiting for you to pick up',
      // A pick-up/drop-off point (PUDO) signing for the parcel, in Cainiao's last mile.
      'Delivered to PUDO',
      // The recipient told, or not told when the text failed, that the parcel waits in a Pickup point, as DPD France
      // words it, its own spelling included.
      'Le destinataire est avisé par SMS de la disponibilté de son colis dans le relais Pickup',
      "Le destinataire ne peut être avisé de la disponibilité de son colis dans le relais Pickup car l'envoi de l'e-mail ou SMS a échoué",
    ]) expect(classifyWording(wording)).toEqual({ stage: 'ready_for_pickup', source: 'wording:language' });
    // An order ready for the courier to collect from its sender is a registration.
    expect(classifyWording('Order information has been received and ready for pickup')).toEqual({ stage: 'registered', source: 'wording:language' });
    // So is a label waiting at the shipper's for the carrier, as YunExpress relays its American partner's.
    expect(classifyWording('Package has been created and is ready for pickup at the shippers location. This is a pre-transit status event code.'))
      .toEqual({ stage: 'registered', source: 'wording:language' });
    // Evri's courier on the round, with the hour window it gives, as a provider relays it.
    expect(classifyWording('Your friendly local courier will try to deliver between 12:30 and 14:30 today'))
      .toEqual({ stage: 'out_for_delivery', source: 'wording:language' });
    // And its round without the window, which Ship24 relays at the same minute as "Out For Delivery".
    expect(classifyWording('Your parcel is on its way to you today')).toEqual({ stage: 'out_for_delivery', source: 'wording:language' });
    expect(classifyWording('Your package is moving within the network')).toEqual({ stage: 'in_transit', source: 'wording:language' });
    // A round that did not deliver, with another the next working day, is still on its way.
    expect(classifyWording("We've had an issue with delivering your parcel today. We'll try again the next working day but if you have any questions, please contact us"))
      .toEqual({ stage: 'in_transit', source: 'wording:language' });
    // Travelling to the pickup point, or handed back to the seller, is not availability.
    expect(wordingStage('Colis en cours de livraison au point de retrait')).toBe('in_transit');
    expect(wordingStage('Votre Colissimo ne peut pas vous être livré, il sera mis à disposition dans votre point de retrait EXEMPLE.')).toBe('in_transit');
    expect(wordingStage('Destinataire absent. Votre colis sera mis à disposition dans votre bureau de poste.')).toBe('failed_attempt');
    expect(wordingStage('Colis livré, la preuve de livraison sera mise à disposition en ligne')).toBe('delivered');
    expect(wordingStage('Colis mis à disposition du vendeur suite à un retour')).toBe('returned');
    // A carrier collecting the parcel is no pickup by the recipient, as DHLink words the hand-over after clearance.
    expect(wordingStage('Awaiting pickup by local carrier')).not.toBe('ready_for_pickup');
    expect(wordingStage('Customs import clearance completed, awaiting pickup by local carrier')).toBe('in_transit');
  });

  it('reads French missed attempts, same-day delivery notices and mailbox deliveries', () => {
    expect(wordingStage('Nous sommes passés mais nous n\'avons pu vous remettre votre colis. Il va être acheminé vers votre point de retrait.')).toBe('failed_attempt');
    expect(wordingStage('Votre envoi n\'a pas pu être distribué ce jour.')).toBe('failed_attempt');
    // Relayed without the apostrophes, the notice card no longer reads as a drop-off.
    expect(wordingStage('FR, Votre envoi na pas pu être distribué ce jour. Un avis de passage a été déposé par le facteur dans votre boîte aux lettres.,Exemple')).toBe('failed_attempt');
    // La Poste's round put off for its own reasons (PB1), with or without the apostrophes and the reason: a delay.
    expect(wordingStage("Votre envoi n'a pas pu être distribué ce jour en raison d'une situation indépendante de notre volonté. Il sera remis en distribution au plus tôt.")).toBe('in_transit');
    expect(wordingStage('FR, Votre envoi na pas pu être distribué ce jour en raison dune situation indépendante de notre volonté. Il sera remis en distribution au plus tôt.,Exemple')).toBe('in_transit');
    expect(wordingStage('FR, Votre envoi na pas pu être distribué ce jour. Il sera remis en distribution au plus tôt. Nous vous prions daccepter nos excuses.,运输中')).toBe('in_transit');
    // A day's delivery called off, worded as the next round to come.
    expect(wordingStage('Votre colis ne peut être livré ce jour. Il sera mis en livraison au plus tôt.')).toBe('failed_attempt');
    expect(wordingStage('Il sera mis en livraison au plus tôt.')).toBe('in_transit');
    expect(wordingStage("Echec de livraison suite à l'absence du destinataire.")).toBe('failed_attempt');
    expect(wordingStage("Avis de passage suite à l'absence du destinataire")).toBe('failed_attempt');
    expect(wordingStage("En cas d'absence du destinataire, le colis sera déposé en point relais")).not.toBe('failed_attempt');
    expect(wordingStage('Livraison reportée de 24h')).toBe('in_transit');
    expect(wordingStage('Le destinataire est informé par SMS de la livraison de son colis ce jour')).toBe('out_for_delivery');
    expect(wordingStage('Le destinataire est informé par e-mail de la livraison de son colis ce jour')).toBe('out_for_delivery');
    expect(wordingStage('Votre envoi a été distribué dans la boîte à lettres.')).toBe('delivered');
    // An announced distribution is not a delivery.
    expect(wordingStage('Votre envoi sera distribué dans la journée.')).toBe('in_transit');
    expect(wordingStage('Votre colis va être distribué à votre adresse.')).toBe('in_transit');
    expect(wordingStage('Instruction de livraison reçue')).toBe('in_transit');
    expect(wordingStage('Colis expédié depuis le site logistique')).toBe('in_transit');
  });

  it('separates customs formalities in progress from their completion', () => {
    expect(wordingStage('Les formalités import/export sont en cours sur votre colis.')).toBe('customs');
    expect(wordingStage('Les formalités import/export de votre colis sont terminées et il poursuit son acheminement.')).toBe('in_transit');
    expect(wordingStage('Import customs clearance started')).toBe('customs');
    for (const wording of ['Import customs clearance complete', 'Export clearance success', 'Leaving customs', 'Departed from customs',
      'Customs Import cleared', 'B2C Clearance 4. Customs Import cleared']) {
      expect(wordingStage(wording)).toBe('in_transit');
    }
  });

  it('reads verb-first clearance as completed and keeps negated or pending clearance in customs', () => {
    for (const wording of [
      'Your parcel cleared customs successfully', 'Cleared customs', 'Shipment cleared by customs',
      'The parcel has been cleared through customs', 'Shipment completed the customs clearance process at destination',
      'Shipment completed customs clearance process.', 'The parcel has finished import customs clearance',
    ]) {
      expect(classifyWording(wording)).toEqual({ stage: 'in_transit', source: 'wording:language' });
    }
    for (const wording of [
      'The parcel has not cleared customs yet', 'Parcel has not yet been cleared through customs',
      "Shipment hasn't cleared customs", 'Your parcel will be cleared through customs',
      'Parcel is being cleared by customs', 'Shipment started the customs clearance process at destination',
      'The parcel has not completed customs clearance', "Shipment hasn't completed the customs clearance process",
      'The parcel moves on once it has completed customs clearance', 'Shipment is yet to complete customs clearance',
    ]) {
      expect(wordingStage(wording)).toBe('customs');
    }
  });

  it('distinguishes release from import or export customs from pending release', () => {
    for (const customs of ['customs', 'import customs', 'export customs', 'import/export customs']) {
      expect(wordingStage(`Released from ${customs}`)).toBe('in_transit');
      expect(wordingStage(`Item has been released from ${customs}`)).toBe('in_transit');
      for (const prefix of ['Item has not been', 'Item has not yet been', "Item hasn't been", 'Item will be', 'Item is being']) {
        expect(wordingStage(`${prefix} released from ${customs}`)).toBe('customs');
      }
    }
  });

  it('reads a release from a country, not from a place or a hold, as the journey', () => {
    for (const wording of ['Released from Russia', 'Released from United Kingdom']) expect(trackingLanguageStage(wording), wording).toBe('in_transit');
    for (const wording of ['Released from hold', 'Released from the warehouse', 'Released from storage', 'Released from post office',
      'Released from sender']) expect(trackingLanguageStage(wording), wording).toBeUndefined();
  });

  it('reads a customs hold as customs and a customs problem as an exception', () => {
    for (const wording of [
      'Held by customs', 'Held by Custom', 'Shipment held at customs', 'Parcel on hold at customs', 'Customs hold', 'The shipment is held for customs clearance',
      'Detained by customs', 'Colis retenu en douane', 'Vom Zoll zurückgehalten', 'Fermo in dogana', 'Retenido en aduana',
      'Retido na alfândega', 'Przesyłka zatrzymana przez urząd celny',
      // UPS's customs broker, which it calls the clearing agency.
      'The package is at the clearing agency awaiting final release.', 'Your package is being held by the clearing agency.',
    ]) expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'customs', source: 'wording:language' });
    for (const wording of ['Customs issue', 'Customs problem, documents missing', 'Problème de douane', 'Zollproblem',
      'Problema doganale', 'Problema de aduana', 'Problem celny', 'Shipment on hold']) {
      expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'exception', source: 'wording:language' });
    }
    expect(wordingStage('Customs hold lifted')).toBe('in_transit');
    expect(wordingStage('Held by customs, delivery attempt failed')).toBe('failed_attempt');
  });

  it('reads customs refusing a parcel, and the return it then allows, as an exception', () => {
    for (const wording of ['Customs clearance: Refusal to release', 'Return: Refusal by customs', 'Failed to clear at import customs',
      'Customs clearance: Return allowed', 'Возврат,Отказ в выпуске таможней', 'Таможенное оформление,Возврат разрешен']) {
      expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'exception', source: 'wording:language' });
    }
    expect(wordingStage('Handed over to the customs')).toBe('customs');
  });

  it('reads a parcel made ready for customs as transit, before customs has it', () => {
    expect(classifyWording('Preparing for customs handover', 'pending')).toEqual({ stage: 'in_transit', source: 'wording:language' });
    expect(wordingStage('Preparing for customs clearance')).toBe('customs');
  });

  it('reads import charges the recipient still owes as customs', () => {
    for (const wording of [
      // UPS's OQ activity, as universal providers relay it, and cut short.
      'Your package is being held until duties and taxes are paid. Awaiting customer action.',
      'Your package is being held until duties and taxes are paid. Awaiting customer ac',
      'Awaiting payment of duties and taxes', 'Import duties are due', 'Shipment on hold pending customs charges',
      'Duty payment required',
    ]) expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'customs', source: 'wording:language' });
    expect(wordingStage('Held at the counter, duties paid')).not.toBe('customs');
    expect(wordingStage('Duties and taxes paid, out for delivery')).toBe('out_for_delivery');
  });

  it('reads a completed release or clearance as transit in each language', () => {
    for (const wording of [
      'Released From Import Customs', 'Shipment released from customs', 'Cleared by the broker and released at customs',
      'Customs clearance finished', 'Customs clearance processing complete', 'Parcel has cleared export customs',
      'Left the customs terminal', 'Item returned from import customs', 'Released from customs hold',
      // A heading and its line, as MailAmericas words its release and providers relay it.
      'Destination customs: Released', 'Destination customs. Released',
      // China Post's release label in English, as forwarders and providers relay it.
      'Export customs release', 'Export customs/release [Example City]',
      // The clearance and the release that ends it, as TopYou labels the step and Ship24 relays it.
      'Import customs clearance and customs release',
      'The package was released by the clearing agency.',
      // An export declaration done, as Take Send, Yanwen and their peers word it.
      'Export customs declaration completed', 'Export customs declaration has been completed',
      // A declaration's data sent ahead of the parcel, as Asendia's summary words it, and NZ Post's import data on a parcel
      // still on its way, as Post Haste relays it: paperwork, not customs holding the parcel.
      'Customs data sent', 'Customs data sent electronically', 'Electronic customs data sent', 'Customs declaration submitted',
      'Customs data sent to destination customs',
      'Customs Data received – shipment on route to destination country', 'Customs Data processed– shipment on route to destination country',
      // 17TRACK's entry allowed after an inspection hold.
      'Import allowed by destination customs', 'Import has been allowed by destination customs',
      // A line's export declaration, without its side, and customs handing the parcel back.
      'Customs declaration completed', 'Return item from customs (Otb)', 'Renvoyer envoi de la douane (Srt)', 'Parcel picked up from customs',
      'Problème douanier résolu, colis en cours d’acheminement', 'Colis dédouané', 'Dédouanement effectué', 'Sorti de la douane',
      'Verzollung abgeschlossen', 'Sendung verzollt', 'Zollfreigabe erfolgt', 'Die Sendung hat den Zoll verlassen',
      'Spedizione sdoganata', 'Sdoganamento effettuato', 'Svincolo avvenuto', 'Uscito dalla dogana',
      'Liberado por aduana', 'Salida de aduana', 'Trámites de aduana finalizados',
      'Aduanas liberadas', 'Liberación de aduanas de exportación completada', 'Liberación aduanera completada',
      'Liberado pela alfândega', 'Desalfandegado', 'Fiscalização aduaneira finalizada',
      'Odprawa celna zakończona', 'Przesyłka odprawiona celnie',
      'Випущено з митного контролю', 'Пройшло митний контроль', 'Выпущено таможней', 'Таможенное оформление завершено', 'Покинуло таможню',
      'Завершение таможенного контроля', 'Митний догляд завершено. Відправлення буде передане на доставку', 'Митне декларування завершене',
      'Вибуло із митного терміналу', 'Ваше отправление закончило таможенное оформление', 'Возвращено с таможни',
    ]) expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'in_transit', source: 'wording:language' });
    // Holds, inspections, submissions and a release still to come stay with customs.
    for (const wording of [
      'Not yet released by import customs', 'Your parcel will be released from customs after payment',
      'Once released from customs, your parcel will be forwarded', 'Customs clearance will be completed soon',
      'Customs clearance in progress, documents completed', 'The shipment item is being customs cleared by us.',
      'Awaiting release from customs', 'Released to customs broker', 'Held for export customs inspection', 'Submitted to customs',
      'Customs data missing', 'Customs information processed',
      'Import customs declaration completed', 'Customs declaration completed, awaiting inspection', 'Will be picked up from customs',
      'Destination customs: Released to customs broker',
      'Import not allowed by destination customs', "Shipment wasn't allowed by customs",
      'Waiting to be allowed by customs', 'Import to be allowed by destination customs',
      'The import will be allowed by customs after payment of duties', 'Import has yet to be allowed by destination customs',
      "Le colis n'a pas encore été dédouané", "Colis en attente d'être dédouané", 'Die Sendung wird verzollt', 'Noch nicht verzollt',
      'Non ancora sdoganato', 'In attesa di essere sdoganato', 'Pendiente de liberación por aduana', 'No ha sido liberado por aduana',
      'Envío en aduana', 'Liberación de aduanas en proceso', 'Liberación de aduanas no completada', 'Não foi liberado pela alfândega', 'Encaminhado para fiscalização aduaneira',
      'Przesyłka oczekuje na odprawę celną', 'Nie została odprawiona celnie',
      'Знаходиться в митниці', 'Не випущено з митниці', 'Очікує митного оформлення', 'Прибыло на таможню', 'Ожидает выпуска таможней', 'Мытны кантроль',
      'Таможенный досмотр не завершен', 'Митне оформлення не завершено',
    ]) expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'customs', source: 'wording:language' });
    // Customs sending the parcel back to the sender has not cleared it.
    for (const wording of ['Возвращено с таможни отправителю', 'Повернуто з митниці відправнику', 'Возвращено с таможни, возврат отправителю',
      'Возвращено с таможни. Возврат отправителю', 'Возвращено с таможни в адрес отправителя', 'Повернуто з митниці на адресу відправника',
      'Повернуто з митниці. Повернення відправнику']) {
      expect(wordingStage(wording, 'pending'), wording).not.toBe('in_transit');
    }
  });

  it('keeps a release with customs when the line goes on to an inspection, examination or detention', () => {
    for (const wording of [
      'Import allowed by destination customs, held for inspection', 'Allowed by customs, held for inspection',
      'Customs cleared, held for inspection', 'Released by customs; selected for examination', 'Released by customs, awaiting inspection',
      'Customs clearance completed, under examination', 'Import customs clearance completed. Shipment detained',
      'Released by customs, on hold for inspection',
      'Dédouané, en attente de contrôle', 'Vom Zoll freigegeben, zur Kontrolle angehalten', 'Verzollt, Prüfung läuft',
      'Liberado por aduana, retenido para inspección', 'Liberado pela alfândega, aguardando inspeção',
      'Odprawa celna zakończona, kontrola celna', 'Выпущено таможней, направлено на досмотр',
      // The same past a step the carrier has not taken yet.
      'Shipment has not been handed over to the carrier: customs cleared, held for inspection',
    ]) expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'customs', source: 'wording:language' });
    // An inspection done before the release or with it, one spared, or a release after the hold moves the parcel on.
    for (const wording of [
      'Cleared customs after inspection', 'Cleared customs after a physical inspection', 'Released from customs after examination',
      'Released by customs without inspection', 'Customs inspection completed, released', 'Cleared through customs, inspection completed',
      'Released by customs, inspection has been completed', 'Customs cleared; held for inspection; released by customs',
      'Held for inspection, then released by customs', 'Dédouané après passage de contrôle', 'Dédouané et contrôlé', 'Verzollt nach Prüfung',
    ]) expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'in_transit', source: 'wording:language' });
  });

  it('reads a post\'s movement and acceptance in Ukrainian and Russian', () => {
    for (const wording of [
      'Прибуло до Логістичного центру', 'Прибуло до міжнародного терміналу', 'Прибыло в сортировочный центр',
      'Виїхало з Відділення', 'Виїхало з Логістичного центру', 'Убыло из сортировочного центра', 'Отправлено из России',
      'Оброблено на міжнародному терміналі та прямує до країни призначення', 'Обработано в сортировочном центре',
    ]) expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'in_transit', source: 'wording:language' });
    for (const wording of ['Прийнято', 'Принято']) expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'accepted', source: 'wording:language' });
    // A branch may hold the parcel for pickup, and customs keeps its own stage.
    expect(classifyWording('Прибуло до відділення', 'pending').source).toBe('none');
    expect(classifyWording('Прибыло на таможню', 'pending').stage).toBe('customs');
  });

  it('maps sender drop-off and carrier pickup scans to accepted', () => {
    for (const wording of [
      'Drop-Off', 'Pickup Scan', 'Pick-up scan', 'Shipment pickup', 'Shipment acceptance', 'Salesperson collects the package.',
      'The UPS Access Point™ location has prepared the package for return to UPS or pickup by UPS.',
      'Die Sendung wurde vom Absender im PaketShop Beispielkiosk, Musterstraße 1, Musterstadt abgegeben.',
      'Die Sendung wurde vom Absender im Hermes PaketShop abgegeben',
      'Das Gepäck wurde vom Absender im PaketShop Beispielkiosk, Musterstraße 1, 00000 Musterstadt abgegeben.',
      // Hermes collecting it from the shop.
      'Die Sendung wurde von Hermes aus dem PaketShop abgeholt.', 'Das Gepäck wurde von Hermes aus dem PaketShop abgeholt.',
      'The package was dropped off by the sender at the PaketShop Example Kiosk, Example Street 1, 01234 Exampletown',
      'The parcel has been dropped off by the sender at the Hermes ParcelShop.',
      // Hermes's luggage service, as Postal Ninja relays it.
      'Das Gepäck wurde vom Absender im PaketShop Beispielkiosk, Musterstraße 1, 01234 Musterstadt abgegeben',
      'The luggage was dropped off by the sender at the ParcelShop Example Kiosk, Example Street 1, 01234 Exampletown',
    ]) expect(classifyWording(wording, 'pending')).toEqual({ stage: 'accepted', source: 'wording:language' });
    // Its hub preparing the parcel or the luggage for the journey on, with the hub's town.
    for (const wording of ['Das Gepäck wurde in Beispielburg (Musterstadt) für den Weiterversand vorbereitet',
      'Die Sendung wurde in EXEMPLEVILLE für den Weiterversand vorbereitet (Frankreich).',
      'The luggage was prepared for onward shipment in Exampletown (Example County).']) {
      expect(classifyWording(wording, 'pending')).toEqual({ stage: 'in_transit', source: 'wording:language' });
    }
    expect(wordingStage('Die Retoure wurde in Beispielburg für den Weiterversand vorbereitet.')).not.toBe('in_transit');
    // Recipient-side pickup wording must not be read as the carrier accepting the parcel.
    expect(wordingStage('Ready for pickup')).toBe('ready_for_pickup');
    expect(wordingStage('Drop-off point closed, delivery attempt failed')).toBe('failed_attempt');
    // Only the bare scan label is the sender's hand-in; a parcel left at the recipient's pickup shop is not.
    expect(wordingStage('Your parcel has been dropped off at your chosen pickup shop')).not.toBe('accepted');
    // Nor is a parcel the courier left at a shop for the recipient, or a drop-off still to come.
    expect(wordingStage('Die Sendung wurde im PaketShop abgegeben')).not.toBe('accepted');
    expect(wordingStage('Die Sendung wurde vom Absender im PaketShop noch nicht abgegeben')).not.toBe('accepted');
    // A Hermes hub preparing the parcel to go on, with the hub or the country, is transit; a return's is not this rule's.
    for (const wording of ['Das Gepäck wurde in Musterstadt (Musterkreis) für den Weiterversand vorbereitet.',
      'Die Sendung wurde für den Weiterversand vorbereitet (Musterland).', 'Die Sendung wurde in Musterstadt für den Weiterversand vorbereitet']) {
      expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'in_transit', source: 'wording:language' });
    }
    expect(wordingStage('The package was dropped off by the driver at the PaketShop Example Kiosk')).not.toBe('accepted');
  });

  it('maps facility scans, handovers and notices that carry no milestone of their own', () => {
    for (const wording of [
      'At local carrier facility', 'Left origin facility', 'Parcel is leaving airport', 'Item Dispatched', 'Delay',
      'Received by local delivery company', 'Received by logistics company', 'Delivery option requested', 'Cambio disposizioni di consegna',
      'The parcel is at the distribution center', 'Your package is now at the distribution centre',
      "L'envoi est dans le réseau de livraison local.",
      'The notification for delivery has been sent to the recipient',
      // DHL eCommerce Netherlands' notice of the delivery window, as a provider relays it.
      'Notification Of Time Frame Has Been Sent',
      'Item handed over to delivery partner', 'Item distributed', 'The shipment item has been loaded.',
      'Your package has been loaded onto a vehicle',
      'The latest feedback from abroad is expected to arrange truck transfer to the destination port of Example on October 13th',
    ]) expect(classifyWording(wording)).toEqual({ stage: 'in_transit', source: 'wording:language' });
    expect(wordingStage('On vehicle for delivery')).toBe('out_for_delivery');
    expect(wordingStage('On FedEx vehicle for delivery')).toBe('out_for_delivery');
    // Australia Post's wording, which providers relay for parcels filed under no carrier.
    expect(classifyWording('Onboard for delivery', 'pending')).toEqual({ stage: 'out_for_delivery', source: 'wording:language' });
    expect(wordingStage('On board for delivery')).toBe('out_for_delivery');
    expect(wordingStage('Loaded onto the delivery vehicle')).toBe('out_for_delivery');
    // Lines providers relay for parcels filed under no carrier: a checkpoint scan, and the pallet broken down (拆板).
    for (const line of ['Parcel scanned at checkpoint.', 'Example City IL, parcel scanned at checkpoint', 'Dismantling the board',
      // China Post's office of exchange, as a tracking service relays it.
      'In exchange office. The shipment has reached the international logistics center of origin',
      // The destination's office of exchange holding an item without a reason, a minute after customs released it.
      'Item held at inward office of exchange', 'Held at destination import office']) {
      expect(classifyWording(line, 'pending')).toEqual({ stage: 'in_transit', source: 'wording:language' });
    }
    expect(wordingStage('Delivery successful.')).toBe('delivered');
    expect(wordingStage('Delivery complete. Recipient : () Result : Delivery complete')).toBe('delivered');
    expect(wordingStage('Delivery completion expected tomorrow', 'pending')).not.toBe('delivered');
    expect(wordingStage('Parcel Data Received')).toBe('registered');
    expect(wordingStage('Shipment information sent to FedEx')).toBe('registered');
    // A parcel left with the recipient is a delivery, not a departure.
    expect(wordingStage('Delivered, left at front door')).toBe('delivered');
  });

  it('reads the Spanish and Portuguese labels carriers send', () => {
    // Labels from the carrier vocabularies (statuses.json) and TIPSA's history as a provider relays it.
    for (const [wording, stage] of [
      ['ENTREGADO', 'delivered'],
      ['EL ENVÍO HA SIDO ENTREGADO A UN VECINO.', 'delivered'],
      ['Entregue', 'delivered'],
      ['Objeto entregue ao destinatário', 'delivered'],
      ['REPARTO', 'out_for_delivery'],
      ['EL ENVÍO ESTÁ EN REPARTO.', 'out_for_delivery'],
      ['En proceso de entrega a domicilio', 'out_for_delivery'],
      ['Objeto saiu para entrega ao destinatário', 'out_for_delivery'],
      ['Ausente', 'failed_attempt'],
      ['Intento de entrega. Ausente', 'failed_attempt'],
      ['Realizado intento de entrega', 'failed_attempt'],
      ['Disponible en punto NACEX', 'ready_for_pickup'],
      ['Disponible en Punto Collectt Express', 'ready_for_pickup'],
      ['DEVUELTO', 'returned'],
      ['En devolución', 'exception'],
      ['LECTURA EN AGENCIA DESTINO [location]', 'in_transit'],
      ['LEIDO EN DESTINO', 'in_transit'],
      ['Clasificado', 'in_transit'],
      ['Alta en la unidad de reparto', 'in_transit'],
      ['Registration in the distribution unit. The shipment has entered the unit responsible for its delivery', 'in_transit'],
      ['Your shipment is being sent to the unit responsible for its delivery', 'in_transit'],
      ['Failed locker booking: Redirection to Parcelshop', 'in_transit'],
      ['5 days left to pick up the parcel from the Locker', 'ready_for_pickup'],
      ['1 day left to pick up the parcel from the Locker', 'ready_for_pickup'],
      ['EN RUTA A LOCALIDAD DE DESTINO', 'in_transit'],
      ['Objeto em transferência - por favor aguarde', 'in_transit'],
      ['Saída do Centro Internacional', 'in_transit'],
      ['PENDIENTE DE ENTREGAR A TIPSA', 'registered'],
      ['Pendiente de recepción en CTT Express', 'registered'],
      ['Pendiente de entrada en red', 'registered'],
      ['Aguarda entrada nos CTT', 'registered'],
      // GOFO's scans in Spanish, as a provider relays them beside the English ones.
      ['Etiqueta de envío creada', 'registered'],
      ['Cargado en el vehículo', 'in_transit'],
      ['Em espera - O envio encontra-se em espera.', 'in_transit'],
      ['En camino para entrega', 'out_for_delivery'],
      ['Cargado en el vehículo de reparto', 'out_for_delivery'],
      // J&T Mexico's courier collecting the parcel and on the round, as a provider relays them.
      ['【SAMPLE.pdv】¡Recolección exitosa!. El mensajero de J&T asignado Sample Name recolectó tu envío. Si requieres mayor información, comunícate al: 000', 'accepted'],
      ['【SAMPLE】El mensajero de J&T Express Sample2.pcp está en camino a tu domicilio. Si requieres mayor información, comunícate al 000', 'out_for_delivery'],
      // CTT's pre-advice as a provider translates it.
      ['Waiting for entry at CTT. The information about the shipment has been received.', 'registered'],
      ['Waiting for entry at CTT', 'registered'],
      // CTT Express's pre-advice, and its 3900 from abroad, as a provider translates them.
      ['Awaiting receipt at CTT Express', 'registered'],
      ['In international transit. Awaiting receipt at CTT Express', 'in_transit'],
      ['The information about the shipment has been received.', 'registered'],
    ] as const) expect(classifyWording(wording)).toEqual({ stage, source: 'wording:language' });
    // Carriers disagree on a new round, and a failed pickup or a cancelled round is
    // not a missed delivery: the carrier maps decide these.
    for (const wording of ['NUEVO REPARTO', 'Recogida fallida', 'Saída para entrega cancelada']) {
      expect(trackingLanguageStage(wording)).toBeUndefined();
    }
    // A parcel on its way without a courier, a courier who will be, or a collection that failed.
    expect(trackingLanguageStage('Tu envío está en camino a tu domicilio')).toBe('in_transit');
    expect(trackingLanguageStage('El mensajero estará en camino a tu domicilio mañana')).not.toBe('out_for_delivery');
    expect(trackingLanguageStage('El mensajero no recolectó tu envío')).not.toBe('accepted');
    expect(trackingLanguageStage('Recolección fallida')).not.toBe('accepted');
  });

  it('keeps Spanish and Portuguese negations, handoffs, returns and forecasts apart from delivery', () => {
    for (const [wording, stage] of [
      ['No entregado', 'failed_attempt'],
      ['No se ha podido entregar', 'failed_attempt'],
      // InPost Spain's missed round as 17TRACK relays it.
      ['Intentamos entregar tu paquete pero no fue posible hacerlo con éxito. Volveremos a intentarlo.', 'failed_attempt'],
      ['Hemos intentado entregar tu envío sin éxito', 'failed_attempt'],
      ['Não entregue', 'failed_attempt'],
      ['Não foi possível efetuar a entrega', 'failed_attempt'],
      ['Objeto não entregue - carteiro não atendido', 'failed_attempt'],
      ['Estabelecimento fechado', 'failed_attempt'],
      // BFE's reason in Argentina a minute after its failed round, the country first.
      ['AR, Local comercial cerrado', 'failed_attempt'],
      ['Em distribuição', 'out_for_delivery'],
      ['Está a ser entregue', 'out_for_delivery'],
      ['Chegada ao centro de distribuição', 'in_transit'],
      ['In viaggio', 'in_transit'],
      ['Przesyłka w drodze', 'in_transit'],
      ['Pakket is onderweg', 'in_transit'],
      ['Entregado al transportista', 'in_transit'],
      // MailAmericas' Spanish hand-overs in the destination country, as a provider relays them.
      ['Arribado a país destino. Entregado por Aerolínea', 'in_transit'],
      ['Recepción correo de destino. Entregado a Distribuidor', 'in_transit'],
      ['Proceso finalizado. Entregado', 'delivered'],
      // 360Lion's Argentine leg loading the parcel for the next station, as a provider relays it.
      ['Salida(El paquete ya está cargado al vehículo a la próxima estación.)', 'in_transit'],
      ['Salida a reparto', 'out_for_delivery'],
      ['Entregue à transportadora', 'in_transit'],
      ['Entregado en el punto de recogida', 'ready_for_pickup'],
      ['Entregue no cacifo', 'ready_for_pickup'],
      ['Disponível para levantamento', 'ready_for_pickup'],
      ['Entregado al remitente', 'returned'],
      ['Devolvido ao remetente', 'returned'],
      ['Será devuelto al remitente', 'exception'],
      ['O envio está a ser devolvido ao remetente', 'exception'],
      ['Não foi devolvido', 'exception'],
      ['Su envío ha llegado al centro de distribución y será entregado mañana', 'in_transit'],
      ['A encomenda chegou ao centro de distribuição e será entregue amanhã', 'in_transit'],
      ['Pendiente de entrega', 'in_transit'],
      ['In attesa di consegna secondo i tempi previsti', 'in_transit'],
      ['Estará disponible para recoger mañana', 'in_transit'],
      ['En breve podrás recoger tu envío. Recibirás una notificación con los detalles', 'in_transit'],
      ['Ya puedes recoger tu envío', 'ready_for_pickup'],
    ] as const) expect(classifyWording(wording)).toEqual({ stage, source: 'wording:language' });
    // A condition, a scheduled attempt, a sender pickup or a delivery still to come.
    for (const wording of [
      'Si el destinatario está ausente, el paquete irá al punto de recogida',
      'Em caso de ausência, o envio fica no ponto de recolha',
      'Intento de entrega programado para mañana',
      'Intento de recogida, cliente ausente',
      'Recibirás un SMS una vez entregado',
      'Quando for entregue, receberá um SMS',
      'Fecha de entrega modificada',
      'No disponible para recoger',
      'Intentamos entregar tu paquete hoy',
    ]) expect(['delivered', 'failed_attempt', 'ready_for_pickup']).not.toContain(wordingStage(wording, 'pending'));
  });

  // GENERATED notices: a delivery still to come reports no movement, so a
  // forecast alone takes the caller's fallback and a sentence that also
  // reports a scan keeps that scan's stage.
  it.each(['Your parcel will be delivered on Tuesday between 10:00 a.m. and 11:00 a.m.',
    'Your parcel will be delivered to a safe place as you instructed', 'Your parcel will now be delivered on Wednesday',
    'Will not be delivered today', "Won't be delivered before Monday", 'Your parcel will be delivered to a pickup point',
    'Votre colis sera livré demain', 'Il sera livré après paiement des droits et taxes', 'Votre colis va être livré aujourd’hui',
    'Ihre Sendung wird am Dienstag zugestellt', 'Voraussichtliche Zustellung am 06.10.2026', 'Zustellung voraussichtlich morgen',
    'Il pacco sarà consegnato domani', 'Il pacco verrà consegnato domani', 'Será entregado mañana', 'Se entregará a la mayor brevedad',
    'Será entregue amanhã', 'Vai ser entregue hoje',
    // Estimates are forecasts too, so "to be delivered" does not read them as transit.
    'Your parcel is estimated to be delivered on: Friday, July 17, 2026', 'Expected to be delivered on Monday',
    'Your package has been scheduled to be delivered by 08:00 PM on Mar 11.', 'Due to be delivered tomorrow',
    'The parcel is now expected to be delivered on 17.07.2026', 'Your parcel is due to be delivered on Monday 02nd November 2026',
    'Your shipment is due to be delivered on Monday',
    // A condition is one too: "once the parcel is delivered" still waits for it.
    'You will receive a notification once your parcel has been successfully delivered',
    'Once the parcel is delivered to the selected machine, the recipient will receive an e-mail with the details',
    'You will get a text when your parcel is delivered', 'Keep this number until it has been delivered'])('gives the notice "%s" no stage', wording => {
    expect(trackingLanguageStage(wording)).toBeUndefined();
    expect(classifyWording(wording, 'pending')).toEqual({ stage: 'pending', source: 'none' });
    expect(classifyWording(wording, 'in_transit')).toEqual({ stage: 'in_transit', source: 'none' });
  });

  it.each([
    ['Your parcel has arrived at the depot and will be delivered tomorrow', 'in_transit'],
    ['Out for delivery. Your parcel will be delivered between 10:00 and 11:00', 'out_for_delivery'],
    ['Label created; your parcel will be delivered by the carrier', 'registered'],
    ['Shipment information received, it will be delivered next week', 'registered'],
    ["Les formalités d'importation de votre envoi sont terminées et il sera livré contre paiement des droits et taxes", 'in_transit'],
    ['Les formalités d’importation de votre envoi sont terminées et il sera livré contre paiement de droits et taxes de douane.', 'in_transit'],
    ['Votre colis est dédouané. Il sera livré contre paiement des droits et taxes de douane', 'in_transit'],
    ['Votre colis est en cours de livraison, il sera livré avant 13 h', 'out_for_delivery'],
    ['Die Sendung ist im Paketzentrum angekommen und wird voraussichtlich am 06.10.2026 zugestellt', 'in_transit'],
    ['Die Sendung wird heute nicht zugestellt', 'failed_attempt'],
    ['Sendung konnte nicht an der Lieferadresse zugestellt werden. Weitere Info folgt in Kürze.', 'failed_attempt'],
    ['Die Sendung wurde nicht erfolgreich zugestellt.', 'failed_attempt'],
    // The recipient away and a neighbour or a substitute handed the parcel is a delivery; the neighbour away too is not.
    ['Empfänger nicht zu Hause - Sendung wurde beim Nachbarn zugestellt', 'delivered'],
    ['Empfänger nicht anwesend / Ersatzempfänger zugestellt', 'delivered'],
    ['Die Sendung konnte nicht beim Nachbarn zugestellt werden', 'failed_attempt'],
    ['Die Sendung konnte nicht zu Hause zugestellt werden', 'failed_attempt'],
    ['Não será entregue hoje', 'failed_attempt'],
    ['Delivery attempt failed. Your parcel will be delivered again tomorrow', 'failed_attempt'],
    ['Your parcel cannot be delivered', 'failed_attempt'],
    ['Will be delivered back to sender', 'exception'],
    ['Arrived at the depot. Your parcel is estimated to be delivered on: Friday, July 17, 2026', 'in_transit'],
    ['The shipment was loaded into the delivery vehicle and is expected to be delivered today.', 'out_for_delivery'],
    ['Arrived at the depot. Once the parcel is delivered, you will receive an e-mail', 'in_transit'],
  ] as const)('reads only what "%s" reports: %s', (wording, stage) => {
    expect(classifyWording(wording, 'pending')).toEqual({ stage, source: 'wording:language' });
  });

  it('reads the round beside an estimate, and keeps what still waits to be delivered in transit', () => {
    expect(classifyWording('The item is expected to be delivered today. The item is out for doorstep delivery', 'pending'))
      .toEqual({ stage: 'out_for_delivery', source: 'wording:out_for_delivery' });
    for (const wording of ['Parcel to be delivered', 'Waiting to be delivered', 'The package is ready to be delivered to the final destination']) {
      expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'in_transit', source: 'wording:language' });
    }
  });

  it('files a linehaul handover as transit, not acceptance', () => {
    expect(classifyWording('Handed over from linehaul office', 'pending')).toEqual({ stage: 'in_transit', source: 'wording:language' });
    expect(classifyWording('Parcel handed over', 'pending')).toEqual({ stage: 'accepted', source: 'wording:accepted' });
  });

  it('reads the last-mile wording that consolidators relay', () => {
    for (const [wording, stage] of [
      ['Your package is ready to be picked up.', 'ready_for_pickup'],
      ['Parcel has been handed over to a third-party courier', 'in_transit'],
      ['New delivery attempt on the next delivery day', 'in_transit'],
      ['We missed each other', 'failed_attempt'],
      ['We missed you. We deliver your shipment at a pickup point.', 'failed_attempt'],
      ['No payment, new delivery attempt on the next delivery day', 'failed_attempt'],
      ['Shipment not yet received or processed', 'registered'],
      ['Registered parcel data, parcel not dispatched yet', 'registered'],
      ['Not yet accepted', 'registered'],
      ['Shipment not accepted yet', 'registered'],
      // A forwarder's hand-over to the airport for its flight, as Mayi Yinfu translates it.
      ['The goods have been delivered to the airport and are awaiting the arrangement of flights.', 'in_transit'],
      ['Shipment delivered to the airport', 'in_transit'],
      // A forwarder's hand-over to its destination agent after clearance, as Linhan relays it.
      ['transfer to local acting company International self-operation team', 'in_transit'],
      ['Transfer to the destination delivery partner', 'in_transit'],
      // The last-mile carrier taking the parcel over, as DHLink relays it, is a handover, not the acceptance.
      ['Package picked up by last-mile carrier', 'in_transit'],
      ['Collected by the final mile courier', 'in_transit'],
      // The same handover after clearance, as a universal provider relays it.
      ['Handover To Last Mile', 'in_transit'], ['Received by Last Mile Provider', 'in_transit'],
      // A hand-over to the last-mile partner's regional centre, as 4PX relays iMile's.
      ['Shipment delivered to iMile RDC or lastmile vendor', 'in_transit'], ['Delivered to the last-mile vendor', 'in_transit'],
      // A hand-over to a warehouse on the way, as JCEX words its partner's depot; the recipient's own is a delivery.
      ['Delivered to warehouse, waiting to be scanned（已交仓，待扫描）', 'in_transit'], ['Delivered to the warehouse', 'in_transit'],
      ['Delivered to overseas warehouse', 'in_transit'], ['Delivered to the transit warehouse', 'in_transit'], ['Delivered to origin warehouse', 'in_transit'],
      // The origin post's hand-over to the postal agent that flies the parcel, as Ordertracker relays a USPS parcel's.
      ['Delivered to Postal Agent', 'in_transit'],
      // Taken in there, the whole scan; a warehouse that is not on the way says whose it is.
      ['Received at warehouse', 'in_transit'], ['Received at the warehouse', 'in_transit'],
      ['Received at warehouse of the sender', 'registered'],
      ['Delivered to the warehouse of the recipient', 'delivered'], ['Delivered to recipient', 'delivered'], ['Delivered to the mailbox', 'delivered'], ['Delivered', 'delivered'],
      // A forwarder's warehouse steps, its collection from the destination airport and the pallets broken down after it.
      ['Weighed at Warehouse', 'in_transit'], ['Consolidation Completed', 'in_transit'],
      ['Picked up at destination airport', 'in_transit'],
      // BUFFALO's local courier collecting a parcel from BUFFALO's depot, as Yanwen relays it.
      ['The parcel has been picked up from Buffalo. Site: CIT JHB', 'in_transit'],
      // BUFFALO's warehouse in China taking in the seller's parcel and sending it to the airport, as a provider relays them.
      ['Scanned in at Buffalo China warehouse: [Guangzhou]', 'accepted'], ['Outbound from BUFFALO China warehouse', 'in_transit'],
      // A Shenzhen forwarder's warehouse and its wait for a flight, and SFC's collection from the shop, relayed without the carrier.
      ['scanned in Warehouse', 'accepted'], ['The Package Is Ready for Shipped Out', 'in_transit'],
      ['Waiting for flight loading information', 'in_transit'], ['SFC driver pick-up', 'accepted'],
      ['Pallet deconsolidation in progress', 'in_transit'], ['Flight arrived, pallet breakdown in progress', 'in_transit'],
      // A consolidator's order and the label its last-mile carrier sent back, then the parcel sent off.
      ['下单成功，等待包裹全部到仓', 'registered'], ['下单成功，包裹待入库', 'registered'], ['Order successful, waiting for all packages to arrive at the warehouse', 'registered'], ['服务商回传面单', 'registered'], ['Carrier has returned the waybill', 'registered'],
      ['The package has been shipped out', 'in_transit'],
      // The last-mile courier's warehouse after the import clearance, and FAN Courier's depot keeping the parcel before the round.
      ['Local courier warehouse', 'in_transit'], ['Shipment in the warehouse', 'in_transit'],
      // A consolidator's bag for the destination country, with its synthetic id.
      ['Grouped when client bag scanned (PLT-ABC-0000-000000-0000)', 'in_transit'], ['Grouped when client bag scanned', 'in_transit'],
      // Royal Mail's mail centre written out, as its "Outward MC" is.
      ['Outward Mail Centre Automation Acceptance', 'in_transit'],
      // BUFFALO's depot taking back a parcel from its local courier, which gave up on the delivery.
      ['Returned to BUFFALO warehouse[JHBDC]', 'exception'],
      // UniUni's local warehouse and driver, as Ship24 relays them before the round goes out.
      ['Parcel sent to local UniUni warehouse for delivery', 'in_transit'], ['Your parcel has been assigned to a delivery driver', 'in_transit'],
      // Mondial Relay's English, as a provider relays it: the sender preparing the parcel, then a site taking it in and sending it on.
      ['Parcel in preparation at the sender', 'registered'], ['Parcel taken over by agency HUB EXAMPLE TOWN', 'in_transit'],
      ['Parcel shipped from the site HUB EXAMPLE TOWN', 'in_transit'],
      // The sender's hand-in at a shop, as a provider relays a Nordic carrier's.
      ['Shipment has been handed in to Example Kiosk Shop and Wine.', 'accepted'],
      ['The warehouse changed the last-mile vendor due to the weight difference, the new tracking number is GFUS0000000000', 'in_transit'],
      ['Package picked up', 'accepted'],
      ['Picked up by the carrier', 'accepted'],
      // Colis Privé's English as a provider relays it: its takeover, its depot with the driver's round to come, and a pickup point.
      ['Your package is taken care of by Colis Privé. It will be shipped to our regional distribution center.', 'in_transit'],
      ['Your package has arrived at our regional distribution agency, it will be handed over to your delivery driver.', 'in_transit'],
      ['Your package is waiting for you at the collection point.', 'ready_for_pickup'],
      // The UPU's arrival at the recipient's collection point (EDH), as posts and aggregators word it.
      ['Item arrival at collection point for pick-up', 'ready_for_pickup'],
      ['Receive item at collection point for pick-up (Inb)', 'ready_for_pickup'],
      // La Poste's English for it, as SpeedPAK relays it.
      ['ITEM ARRIVED AT THE COLLECTION POINT WAITING FOR YOUR COLLECT', 'ready_for_pickup'],
    ] as const) expect(classifyWording(wording, 'pending'), wording).toEqual({ stage, source: 'wording:language' });
    // A hand-over to come to the carrier is still a registration.
    expect(classifyWording('Your package is being prepared by the sender. It will be handed over to us soon.', 'pending').stage).toBe('registered');
    expect(wordingStage('Not yet picked up by the last-mile carrier')).not.toBe('in_transit');
    expect(wordingStage('Not yet received by last mile provider')).not.toBe('in_transit');
    // Only the day's delivery is Royal Mail's round; a later day is still a forecast.
    expect(wordingStage('Due to be delivered tomorrow')).toBe('in_transit');
    // A notice the carrier failed to send is no scan; a failed delivery still is.
    for (const wording of ['REMINDER EMAIL SENT FAILED', 'SMS notification failed', 'Failed to send notification for collection']) {
      expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'pending', source: 'none' });
    }
    expect(wordingStage('Failed delivery notification sent')).toBe('failed_attempt');
    // A parcel the carrier still has to collect, a failed new attempt, a missed
    // round with the parcel waiting, a parcel already abroad.
    expect(wordingStage('Parcel ready to be picked up by the courier')).not.toBe('ready_for_pickup');
    expect(wordingStage('New delivery attempt failed')).toBe('failed_attempt');
    expect(wordingStage('Your shipment delivery attempt failed [Parcel lost]')).toBe('exception');
    expect(wordingStage('We missed each other, ready for collection at the sorting centre')).toBe('ready_for_pickup');
    expect(wordingStage('Item not yet received at the destination office')).not.toBe('registered');
  });

  it('reads a parcel turned away as a fault, not an acceptance', () => {
    for (const wording of ['Package not accepted by sorting center', 'Inbound failure in sorting center', "Parcel wasn't accepted at the depot",
      'Could not be accepted', 'Not accepted by the recipient']) expect(wordingStage(wording), wording).toBe('exception');
    // Cainiao's outbound failure is a processing delay.
    expect(wordingStage('Outbound failure in sorting center')).not.toBe('exception');
    for (const wording of ['Accepted', 'Parcel accepted at the post office', 'Item accepted, not yet dispatched']) {
      expect(wordingStage(wording), wording).toBe('accepted');
    }
  });

  it('lets the rest of a scan outrank a step not yet taken and a courier handover', () => {
    for (const [wording, stage] of [
      // A step the carrier has not taken yet leaves the rest of the scan to read.
      ['Clearance delay: payment not yet received', 'customs'],
      ['Arrived at hub; not yet processed', 'in_transit'],
      ['Parcel not yet handed over to the courier', 'registered'],
      // Clearance worded within the step's own sentence stays with customs too.
      ['Payment not yet received: clearance delay', 'customs'],
      ['Not handed over to the carrier: awaiting customs clearance', 'customs'],
      ['Not yet handed over to the carrier: awaiting customs clearance', 'customs'],
      ['Not handed over to the carrier yet, awaiting customs clearance', 'customs'],
      ['Item not yet handed over to customs', 'customs'],
      // A release moves the parcel on, whatever the punctuation, but not one still to come.
      ['Not yet handed over to the carrier: customs cleared', 'in_transit'],
      ['Not yet handed over to the carrier. Customs cleared', 'in_transit'],
      ['Not yet handed over to the airline; export customs cleared', 'in_transit'],
      ['Das Paket wurde noch nicht an GLS übergeben: Zollabfertigung abgeschlossen', 'in_transit'],
      ['Not yet handed over to the carrier: customs clearance not completed', 'customs'],
      ['Not yet handed over to the carrier: once released from customs', 'customs'],
      ['Not yet handed over to the carrier: waiting for customs clearance to be completed', 'customs'],
      ['Das Paket wurde noch nicht an GLS übergeben: Zollabfertigung nicht abgeschlossen', 'customs'],
      ["Le colis n'a pas encore été remis au transporteur : dédouanement non terminé", 'customs'],
      ['Il pacco non è ancora stato affidato al corriere: sdoganamento non completato', 'customs'],
      // The courier alone is the round; a carrier or a courier set apart is another network.
      ['Out for delivery, handed over to our courier', 'out_for_delivery'],
      ['Handed over to the courier', 'out_for_delivery'],
      ['Handed Over to SingPost Courier', 'in_transit'],
      ['Handed over to the last-mile carrier', 'in_transit'],
      ['Handed over to the courier company', 'in_transit'],
      ['Handed over to The Courier Guy', 'in_transit'],
    ] as const) expect(classifyWording(wording, 'pending'), wording).toEqual({ stage, source: 'wording:language' });
    // A pickup order, a return or the sender's hand-in is not the round.
    for (const wording of ['Pickup order handed over to the courier', 'Return handed over to the courier',
      'Parcel handed over to the courier by the sender']) expect(trackingLanguageStage(wording), wording).toBeUndefined();
    // Nor is a handover still to come, as Sameday words a redirect before it has the parcel.
    for (const wording of ['The shipment was redirected. It will be processed according to the request as soon as it is handed over to the courier',
      'Your parcel will be handed over to the courier tomorrow']) expect(trackingLanguageStage(wording), wording).not.toBe('out_for_delivery');
  });

  it('reads customs from Spanish and Portuguese stems, not from a Malay or Indonesian complaint', () => {
    for (const wording of ['Pengaduan pelanggan diterima', 'Aduan pelanggan diterima']) {
      expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'pending', source: 'none' });
    }
    for (const wording of ['Envío en aduana', 'Gestión aduanera en curso', 'Desaduanaje en proceso',
      'Em fiscalização aduaneira', 'Aguardando liberação aduaneira']) {
      expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'customs', source: 'wording:language' });
    }
  });

  it('reads the first scans, the round and a cancellation that universal providers relayed', () => {
    for (const [wording, stage] of [
      // Sender data and a shipment record, as Paack's, DPD UK's, InPost's and Asendia's maps file them.
      ['order details received', 'registered'],
      // DHL Parcel Spain's data received, as Postal Ninja translates it.
      ['Shipment details received', 'registered'],
      ["We've received your order details, but have not yet received your parcel", 'registered'],
      ['Dane zamówienia otrzymane', 'registered'],
      ['shipment created', 'registered'],
      ['Shipment created, awaiting registration', 'registered'],
      ['Przesyłka utworzona', 'registered'],
      ['Gönderi oluşturuldu', 'registered'],
      ['notificado - el envío ha sido registrado.', 'registered'],
      ['El paquete fue registrado', 'registered'],
      ['The shipment has been registered', 'registered'],
      // GEODIS's notice of the sender's data, unlike a parcel transferred on.
      ['Transferred Data', 'registered'],
      ['Received data', 'registered'],
      ['Transferred to next facility', 'in_transit'],
      // DPD's notice of the sender's parcel data, unlike the parcel handed to it.
      ['Parcelinfo handed to DPD', 'registered'],
      ['Parcel handed to DPD', 'accepted'],
      // Correos: left by the sender in a locker or at a point, still to be left there, pre-registered, admitted.
      ['depositado para admisión. envío depositado por remitente en taquilla citypaq para admisión por correos', 'accepted'],
      ['Entregado en CityPaq para admisión', 'accepted'], ['Dropped off by the sender for admission', 'accepted'],
      ['Pendiente de ser depositado para admisión', 'registered'],
      ['pre-registered. shipment pre-registered in the postal correos spain system, pending acceptance', 'registered'],
      ['Prerregistrado', 'registered'],
      ['admitido.. el envío ha tenido admisión en origen.', 'accepted'],
      ['ADMITIDO EN OFICINA DE CORREOS', 'accepted'], ['Admisión país de origen', 'accepted'],
      // USPS before its acceptance scan, and CTT's acceptance.
      ['Shipment Received, Package Acceptance Pending, ZIP Code 10001', 'accepted'],
      ['USPS electronic receipt of item for mailing', 'accepted'],
      ['USPS electronic receipt of item for mailing -> USPS electronic data indicates receipt of your package at our Self-Service Kiosk', 'accepted'],
      ['Aceite', 'accepted'],
      ['Aceite. O envio foi aceite. O processo de envio foi iniciado.', 'accepted'],
      // DHL Express's round.
      ['shipment is out with courier for delivery', 'out_for_delivery'],
      // A cancellation, as carriers' codes file it.
      ['i̇ptal edildi', 'exception'],
      ['Gönderi iptal edildi', 'exception'],
      ['Order canceled', 'exception'],
      ['Your parcel has been cancelled', 'exception'],
      ['Przesyłka anulowana', 'exception'],
      // A forwarder's order cancelled and refunded, with its tracker's Chinese echo.
      ['Order cancellation. Refunded(中文:订单取消。已退款)', 'exception'], ['Order cancellation', 'exception'],
    ] as const) expect(classifyWording(wording, 'pending'), wording).toEqual({ stage, source: 'wording:language' });
    // A cancelled return, pickup or hold lets the parcel go on; a return
    // label is no new shipment; refused admission and a pickup round are
    // not these steps. Too specific or too bare to read: Paack's origin
    // scan, a Turkish "entered", Swiss Post's forward order.
    for (const wording of ['Return cancelled', 'Pickup cancelled', 'Hold cancelled', 'Pickup order cancelled', 'Order cancellation requested',
      'Return shipment created', 'No admitido', 'Out with driver for pickup', 'O pedido de devolução foi aceite',
      "in paack's distribution centre", 'girildi', 'order triggered by recipient: forward']) {
      expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'pending', source: 'none' });
    }
  });

  it('reads the recipient collecting a parcel as delivered, and the courier collecting it as acceptance', () => {
    for (const wording of [
      // By the recipient, consignee, addressee or customer, as DPD Germany, DHL eCommerce and Asendia word it.
      'Parcel picked up by recipient', 'Picked up by consignee', 'Picked up from Pickup parcelshop by consignee.',
      'Picked up from DPD Pickup station by consignee.', 'Collected by the recipient', 'collected by recipient',
      'Collected at DHL ServicePoint by the recipient', 'Your shipment has been collected by consignee at the parcelshop',
      'The recipient has picked up the shipment from the retail outlet.', 'Your parcel was collected by the addressee',
      'Picked up by the customer', 'Picked-up by recipient',
      // From a pickup point, a locker or a counter.
      'Your parcel has been picked up from the Pickup point', 'Collected from DHL Locker by the recipient',
      'Item collected from Parcel Locker', 'Final delivery - Collected at counter', 'Collected at the post office counter',
      // French, German, Italian, Spanish, Portuguese and Polish.
      'Retiré par le destinataire', 'Colis retiré par son destinataire', 'Votre colis a été retiré au point relais',
      'Le destinataire a retiré son colis', 'Vom Empfänger abgeholt', 'Die Sendung wurde vom Empfänger in der Filiale abgeholt.',
      'Der Empfänger hat die Sendung in der Filiale abgeholt.', 'Die Sendung wurde aus der Packstation abgeholt.',
      'Abholung im Paketshop durch Empfänger',
      'Ritirato dal destinatario', "La spedizione è stata ritirata dal destinatario presso l'ufficio postale",
      'Il destinatario ha ritirato la spedizione', 'Recogido por el destinatario', 'Retirado por el destinatario',
      'El destinatario ha retirado el envío de la tienda SEUR Pickup seleccionada.', 'Levantado pelo destinatário', 'Recolhido pelo cliente',
      'Odebrana przez odbiorcę',
    ]) expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'delivered', source: 'wording:language' });
    // A bare pickup is the sender's hand-in, and so is the courier's collection, even at a pickup point.
    for (const wording of ['Picked up', 'Picked up at the client', 'Picked up by the courier', 'Picked up by the driver',
      'Picked up from the sender', 'Picked up from shipper', 'Picked up at DHL ServicePoint by the courier',
      'Picked up from DHL Locker by the courier', 'Picked up at post office by the courier', 'Picked up at parcelshop']) {
      expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'accepted', source: 'wording:language' });
    }
    // A parcel shop or service point also takes in drop-offs the courier
    // collects. Nor is a pickup point taking the parcel in, a mailbox
    // collection, a sender pickup or a parcel taken off the round a delivery.
    for (const wording of ['The shipment has been collected from the ServicePoint', 'Collected from the pickup point by the courier',
      'Parcel collected by pickup point', 'Shipment collected from the shipper', 'We successfully picked it up from your mailbox.',
      'Die Sendung wurde beim Absender abgeholt', 'Die Sendung wurde vom Paketboten in der Filiale abgeholt', 'Ritirato dal corriere',
      'Colis retiré de la tournée', 'Picked up by customer service', 'Abholung im Paketshop durch den Kurier',
      'Abholung durch Empfänger möglich']) {
      expect(wordingStage(wording, 'pending'), wording).not.toBe('delivered');
    }
    // A parcel still to collect.
    for (const wording of ['Ready to be picked up', 'Ready to be picked up by the recipient', 'Your parcel is ready to be collected',
      'Prêt à être retiré']) expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'ready_for_pickup', source: 'wording:language' });
    for (const wording of ['To be collected by the recipient', 'The parcel can be collected from the parcel locker',
      'Your parcel will be kept at the pickup point until it is collected', 'Die Sendung kann vom Empfänger in der Filiale abgeholt werden',
      'Held at the counter until collected by the recipient']) {
      expect(wordingStage(wording, 'pending'), wording).not.toBe('delivered');
    }
    // A parcel nobody collected, which Spanish and Portuguese used to read as delivered.
    for (const wording of ['Not collected by the recipient', 'Not collected at DHL ServicePoint', 'Parcel not picked up by the recipient',
      'Parcel has not been collected from the pickup point', 'The recipient has not collected the parcel', 'Non retiré par le destinataire',
      "Le colis n'a pas été retiré par le destinataire", 'Vom Empfänger nicht abgeholt', 'Non ritirato dal destinatario',
      'No recogido por el destinatario', 'Não levantado pelo destinatário']) {
      expect(wordingStage(wording, 'pending'), wording).not.toBe('delivered');
    }
    for (const [wording, stage] of [
      ['Not collected by the recipient, return to sender', 'exception'],
      ['Not collected from DHL Locker, return to the sender', 'exception'],
      ['Shipment not collected by recipient, awaiting instructions', 'exception'],
      ['Collected by the recipient and returned to sender', 'returned'],
    ] as const) expect(classifyWording(wording, 'pending'), wording).toEqual({ stage, source: 'wording:language' });
  });

  it('reads pickup points, failed rounds and hand-offs in the words carriers use', () => {
    for (const [wording, stage] of [
      // A pickup spelled "pick-up", and DPD's "retrieval point".
      ['Ready for pick-up at the example parcel point', 'ready_for_pickup'],
      ['Your parcel has been delivered to the retrieval point', 'ready_for_pickup'],
      ['Your parcel is available at the retrieval point', 'ready_for_pickup'],
      // "Couldn't", and premises that were closed.
      ["We couldn't deliver your parcel and had to return it to the depot", 'failed_attempt'],
      ["We couldn’t deliver your parcel, it will soon be available at a retrieval point", 'failed_attempt'],
      ['Your parcel is being held at our delivery depot, your premises were closed', 'failed_attempt'],
      // A delivery terminal is no delivery round.
      ['Shipment Unloaded in Delivery Terminal', 'in_transit'],
      ['Received at delivery terminal', 'in_transit'],
      // A bag scan at a delivery centre, before the parcel's own.
      ['Bag containing your shipment is received at Mumbai DC', 'in_transit'],
      ['Bag containing your shipment is received at Example EXM_Hub', 'in_transit'],
      // The sender's deposit with a postal partner, an airline taking the
      // parcel, and the recipient collecting it.
      ['Your shipment has been deposited by the sender with postal partner in their country of origin', 'accepted'],
      ['Handed over to airline.', 'in_transit'],
      ['You have collected your parcel', 'delivered'],
      // An export release, completed import procedures and a parcel cleared to leave move on.
      ['Item released by export Customs', 'in_transit'],
      ['The import procedures for your shipment are complete.', 'in_transit'],
      ['Your shipment is ready to leave the foreign territory. It will be handed over to the carrier for delivery', 'in_transit'],
      // A new delivery date someone asked for, and a parcel the carrier has not received yet.
      ['Delivery exception, A request was made to change this delivery date.', 'in_transit'],
      ["We've received your request to deliver your parcel to a ParcelShop", 'in_transit'],
      ['ParcelShop Divert Requested', 'in_transit'],
      // On its way from abroad to the carrier that has yet to receive it, as relayed without its code.
      ['En tránsito internacional. Pendiente de recepción en CTT Express', 'in_transit'],
      ['Pendiente de recepción en CTT Express', 'registered'],
      // SEUR's LI511 as providers relay it with its delay group, or translate it.
      ['EN DEMORA - EL ENVÍO ESTÁ PENDIENTE DE LLEGAR A DESTINO.', 'in_transit'],
      ['The shipment is pending to reach its destination', 'in_transit'],
      // A centre sending the parcel on to a station.
      ['Example center Parcel has been sent to AST 01.', 'in_transit'],
      // A sort in a logistics centre, as Ship24 relays Swiss Post's in English.
      ['Classified, shipment has been classified in the logistics centre', 'in_transit'],
      // Unless the sentence goes on to a pickup point or a delivery round.
      ['Your parcel has been sent to the pickup point and is ready for collection', 'ready_for_pickup'],
      ['Package has been sent to the parcel shop. Ready for pickup', 'ready_for_pickup'],
      ['Parcel has been sent to the courier and is out for delivery', 'out_for_delivery'],
      ['Your shipment has been received at the point of origin', 'accepted'],
      ['The shipment is on its way to be delivered', 'out_for_delivery'],
      ['The delivery of the shipment item is in progress.', 'out_for_delivery'], ['Scanned to vehicle', 'in_transit'],
      ["PostNL has the shipment's data", 'registered'], ['The cargo is being unloaded and picked up', 'in_transit'],
      ['The cargo has been counted in the customs warehouse', 'in_transit'],
      ['The shipment item is being held at a distribution terminal awaiting the booked delivery date or, awaiting an agreement of delivery with the recipient.', 'in_transit'],
      // JS Express's request to the recipient, and a sea line's container, whose plan is no scan.
      ['The address is insufficient. Could you please ask the recipient to contact their local phone number', 'exception'],
      ['Empty Container Release to Shipper', 'registered'], ['Gate In to Outbound Terminal', 'in_transit'],
      // Updated delivery details and a local carrier's bare shipment scan, relayed mid-route.
      ['Delivery details updated', 'in_transit'],
      ['Delivery information has been updated.', 'in_transit'],
      ['Package shipment', 'in_transit'],
      ["We're expecting your parcel to arrive with us soon and we'll update your tracking once we've received it", 'registered'],
      ["We're expecting your parcel from your sender. We will provide updates here once we receive it.", 'registered'],
      ['The shipment was created by the sender, we are waiting for it to be entrusted to us for sending to its destination', 'registered'],
      ['The shipment has been created by the sender, we are waiting for it to be entrusted to us for dispatch to its destination.', 'registered'],
      // Bring's pre-advice in English, as a provider relays it: the parcel is on its way to Bring, not with it.
      ['We have received a message from the sender that a shipment is on its way.', 'registered'],
      ['The sender has let us know that a parcel is on its way.', 'registered'],
      // Posti's pre-advice in English, as a provider relays it.
      ['We have received information about an upcoming delivery from the sender', 'registered'],
    ] as const) expect(classifyWording(wording, 'pending'), wording).toEqual({ stage, source: 'wording:language' });
    // A French sort still reads as one; "retrieval" is no sort, nor a notice a pickup.
    expect(wordingStage('Colis trié', 'pending')).toBe('in_transit');
    expect(classifyWording('Retrieval of shipment data', 'pending')).toEqual({ stage: 'pending', source: 'none' });
    expect(classifyWording('Package shipment information', 'pending')).not.toEqual({ stage: 'in_transit', source: 'wording:language' });
    expect(classifyWording('Please update your delivery details', 'pending')).toEqual({ stage: 'pending', source: 'none' });
    expect(wordingStage('Your parcel will be available at the retrieval point', 'pending')).toBe('in_transit');
    expect(wordingStage('Available for pickup shortly', 'pending')).toBe('in_transit');
    expect(wordingStage('In Kürze in Filiale abholbereit', 'pending')).toBe('in_transit');
    expect(wordingStage('Ready for pickup next business day', 'pending')).toBe('in_transit');
    expect(wordingStage('Die Sendung ist abholbereit. In Kürze erhalten Sie eine Nachricht', 'pending')).toBe('ready_for_pickup');
    expect(wordingStage('Your parcel is not available at the retrieval point', 'pending')).not.toBe('ready_for_pickup');
    // The round itself still reads as one, a terminal or depot does not.
    expect(wordingStage('The parcel is in delivery.', 'pending')).toBe('out_for_delivery');
    for (const wording of ['Arrived in delivery depot', 'Sorted in delivery centre', 'Parcel scanned in delivery hub']) {
      expect(wordingStage(wording, 'pending'), wording).not.toBe('out_for_delivery');
    }
    // A sender's deposit is no delivery; a deposit at the recipient's address is, and one in a locker waits there.
    expect(wordingStage('Deposited by the sender at the post office', 'pending')).not.toBe('delivered');
    for (const wording of ['Deposited in the mailbox', 'Item deposited in letterbox', 'Parcel deposited at the front door', 'Deposited at safe place']) {
      expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'delivered', source: 'wording:delivered' });
    }
    for (const wording of ['Deposited to Locker', 'Deposited in Citibox', 'Deposited in ParcelBOX']) {
      expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'ready_for_pickup', source: 'wording:ready_for_pickup' });
    }
    // Any other deposit, or a notice deposited at the address, is left to the carrier's map.
    for (const wording of ['Item deposited', 'Item deposited at ELTA', 'Item deposited to local postal operator', 'Notice deposited in mailbox',
      'A delivery card has been deposited in your letterbox', 'The consignment was deposited to Balíkovna.', 'deposited by sender in locker']) {
      expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'pending', source: 'none' });
    }
    for (const wording of ['Shipment in letterbox', 'Your parcel was left in the mailbox']) expect(wordingStage(wording, 'pending'), wording).toBe('delivered');
    expect(wordingStage('Handing over the parcel to the recipient at the GLS ParcelShop.', 'pending')).toBe('delivered');
    expect(wordingStage('Handing over the parcel to the courier', 'pending')).toBe('accepted');
    // A collection still to come is none.
    expect(wordingStage('Once you have collected your parcel, rate your delivery', 'pending')).not.toBe('delivered');
  });

  it('reads relayed pre-advice, receipts, cross-docks and flights the providers pass on', () => {
    for (const [wording, stage] of [
      ['Order submitted, pending to receive.', 'registered'], ['Order created. Order submitted and pending receipt', 'registered'],
      ['Order Submited.', 'registered'], ['Your order has been submitted', 'registered'],
      ['Shipment data uploaded', 'registered'], ['Sender preparing item', 'registered'], ['Forecast has been received', 'registered'],
      ['Sender preparing item. The sender has let us know they have despatched your item', 'registered'],
      ['The sender is now completing the final steps to prepare your parcel for pick-up. We’ll send another update when the parcel is in the hands of an Example courier', 'registered'],
      ['Sender preparing parcel. The sender has your parcel and is preparing it for delivery with us.', 'registered'],
      ['Sender has despatched item', 'registered'], ['Sender despatching item', 'registered'],
      ['Shipping info sent to BRT', 'registered'],
      ['Information, We have received your shipment information, we will have your goods soon', 'registered'],
      ['INFORMADO. Ya hemos recibido la información de su envío, en breve dispondremos de él', 'registered'],
      ['We will pick up the package from the sender soon', 'registered'],
      ['We will pick up your parcel from the sender soon.', 'registered'],
      ['Booked for collection', 'registered'], ['Processing at destination branch', 'in_transit'],
      ['Receipt of the package at the DPD branch', 'in_transit'], ['Release of shipment for delivery', 'out_for_delivery'],
      ['Erfolgreich abgeholt', 'accepted'], ['Die Sendung wurde erfolgreich abgeholt', 'accepted'],
      ['Expected from Forward2me Ltd', 'registered'],
      ['Csomagod elkészült. Csomagod létrejött a rendszerünkben, a feladó még nem adta át azt a FOXPOST részére.', 'registered'],
      ['The collection has been registered', 'registered'], ['The shipment has been deposited at a SEUR pickup point', 'accepted'],
      ['The collection has been carried out', 'accepted'], ['Order placed', 'registered'], ['Ordered', 'registered'], ['Sent abroad', 'in_transit'],
      ['Send item abroad (EDI-received)', 'in_transit'], ['Send item to destination country', 'in_transit'],
      ['Item received at office of exchange (Inb)', 'in_transit'], ['Receive item at office of exchange (Otb)', 'in_transit'],
      ['Send item to domestic location (Inb)', 'in_transit'],
      // Russian Post's bagging as a provider relays it, and the despatch beside it.
      ['Insert item into bag (Otb)', 'in_transit'], ['Insert item into bag (Otb) and Send item abroad ', 'in_transit'],
      // Pakajo's rows before it has the parcel, and its booking with the carrier that takes it on.
      ['The Pakajo tracking number has been generated and the sender has packed the parcel. As soon as the sender hands the parcel over to Pakajo, the shipment will receive the tracking number of the selected shipping provider.', 'registered'],
      ['The booking of the shipment has been confirmed', 'registered'],
      // Correos de El Salvador's rows as a provider translates them.
      ['Insert shipment into bag (outbound)', 'in_transit'], ['Send shipment abroad (received by EDI)', 'in_transit'],
      ['Receive shipment at exchange office (inbound)', 'in_transit'], ['Send shipment to national location (inbound)', 'in_transit'],
      ['Insert shipment into national bag', 'in_transit'], ['Receive shipment at delivery office (entrance)', 'in_transit'],
      // Correos de México's posting, receipt, outward office of exchange and bagging, as a provider words them, and its posting as 17TRACK relays it.
      ['Post Office Drop-off', 'accepted'], ['Depósito en Oficina de Correos', 'accepted'], ['Received at Post Office', 'in_transit'],
      ['In the international exchange area towards the destination country, prior to Customs', 'in_transit'],
      ['Piece deposited in a bag and sent to the destination country office.', 'in_transit'],
      // The sender's data before the hand-over, as providers relay GLS Italy's sentence and Magyar Posta's first row in English.
      ["La spedizione e' stata creata dal mittente, attendiamo che ci venga affidata per l'invio a destinazione.", 'registered'],
      ['The shipment has been predicted by the sender, we will start the processing after the handover', 'registered'],
      // wnDirect's manifest, its container scan and a misroute, as Ship24 relays them.
      ['Manifest received', 'registered'], ['Scanned to Container', 'in_transit'], ['Misroute', 'in_transit'], ['Mis-routed', 'in_transit'], ['Item misrouted', 'in_transit'],
      // DHL's sentence, as a provider relays it for a parcel it files under no carrier.
      ['The shipment was misrouted. The shipment will be redirected and forwarded to the recipient. The recipient has been informed. Please find more information here https://example.com/help', 'in_transit'],
      // Forwarders' line-haul scans, their place left unfilled or their step's name in front.
      ["Parti de l'AÉROPORT", 'in_transit'], ['Collecté au terminal de fret', 'in_transit'],
      ['International shipment release - Export', 'in_transit'], ['LOCATION, International shipment release - Import', 'in_transit'],
      ['The package has left the Sample transfer station', 'in_transit'], ['First Mile Pickup: The package has left the Sample transfer station', 'in_transit'],
      // DAO's hand-in at one of its shops, as a provider relays it for a parcel not filed under DAO.
      ['Handed in at daoSHOP', 'accepted'],
      // YunExpress's export declaration in China, as its own map reads it.
      ['The country of origin commences customs declaration.', 'in_transit'],
      // The hub row many forwarders' tracking platform writes, as a provider relays one.
      ['The shipment is being transshipped via the hub', 'in_transit'], ['Parcel is being transhipped through the hub.', 'in_transit'],
      // The destination's cargo terminal done with a post line's parcel after its clearance, as Ship24 relays TopYou's line.
      ['Cargo handling completed, awaiting final delivery', 'in_transit'], ['Cargo handling completed', 'in_transit'],
      // SEKO's order created but not dispatched, as SEKO's map reads it and as a provider relays it.
      ['Tracking number allocated & order ready', 'registered'], ['Tracking Number Allocated Order Ready', 'registered'],
      // An export clearance started or under way is a routine step before the flight; a hold there is customs.
      ['Export customs clearance started', 'in_transit'], ['Export declaration in progress.', 'in_transit'],
      ['Export Custom Clearance Processing and Flight Booking', 'in_transit'],
      ['Shipment started the customs clearance process at origin', 'in_transit'],
      ['The package is shipped from the transfer warehouse to the airport Export customs clearance in progress', 'in_transit'],
      ['出口报关中', 'in_transit'], ['出口清关中', 'in_transit'], ['快件从转运仓发出至机场，出口报关中', 'in_transit'],
      ['邮件到达始发地海关，等待清关', 'in_transit'], ['邮件到达始发地海关，海关查验', 'customs'],
      // At any other customs the parcel waits for its clearance.
      ['邮件到达【法国】海关【示例】，等待清关', 'customs'], ['货物到达海关，等待清关', 'customs'], ['到达目的地海关，等待清关', 'customs'],
      ['快件到达出口海关，等待清关', 'in_transit'],
      ['Export customs clearance in progress, held for inspection', 'customs'], ['Held for export customs inspection', 'customs'],
      ['出口清关中，海关查验', 'customs'], ['Import customs clearance in progress', 'customs'],
      // A government agency releasing the parcel, "a" or "the", and UPS's hold for the shipment's documents.
      ['Your package has been released by the Government Agency and is on the way.', 'in_transit'],
      ['Your package has been released by a government agency.', 'in_transit'],
      ["Your package is pending release from a Government Agency. We'll notify the receiver or sender if information is needed.", 'customs'],
      ["Your shipment's international documents are needing commodity classification. If you are the sender, please submit valid documents to resume the transit journey.", 'customs'],
      ['目的国清关完成【Example】', 'in_transit'], ['进口清关完成', 'in_transit'],
      // Customs releasing the parcel, with the customs office's town before it as Track123 relays China Post.
      ['Example进口海关放行', 'in_transit'], ['出口海关/放行', 'in_transit'], ['进口海关已放行', 'in_transit'],
      // Komon's clearance at the destination, under way and then released.
      ['快件正在清关', 'customs'], ['海关已经放行', 'in_transit'], ['清关已经完成', 'in_transit'],
      // Customs inspecting or holding the parcel after its clearance completed, until the inspection ends or a release.
      ['清关完成，海关查验', 'customs'], ['目的国清关完成，海关扣留', 'customs'], ['被海关扣留', 'customs'], ['海关扣押', 'customs'],
      ['海关滞留', 'customs'], ['清关异常', 'customs'], ['清关失败', 'customs'], ['海关退运', 'customs'], ['海关查验，暂未放行', 'customs'],
      ['海关查验完成', 'in_transit'], ['海关查验结束，已放行', 'in_transit'],
      // The last customs action counts: a release or an ended inspection, then a hold, is held.
      ['海关已放行，后被海关扣留', 'customs'], ['海关查验完成，后被海关扣留', 'customs'], ['被海关扣留，现已放行', 'in_transit'],
      ['海关扣留，待放行', 'customs'], ['海关查验完成，尚未放行', 'customs'],
      ['Shipment started the customs clearance process at destination', 'customs'],
      // The destination airport's cargo terminal calling the agent to collect, as Ship24 relays Cainiao's notice.
      ['The destination port cargo terminal notifies the delivery', 'in_transit'],
      ['LM Carrier: [DHL] , LM Tracking No.: [1234567890]', 'in_transit'],
      // Australia Post's scan by the post abroad, as Ship24 relays it without the code.
      ['Received by postal carrier for delivery', 'in_transit'], ['Item received by the destination postal carrier for delivery', 'in_transit'],
      ['Shipment is tendering to third party carrier for final delivery.', 'in_transit'],
      ['Address Corrected. For Delivery Issues & Tracking Support, Contact GOFO at the number on its site', 'in_transit'],
      // Poczta Polska's departure from Poland, as a provider words it.
      ['Sending the package from Poland', 'in_transit'],
      // Israel Post's English history of an EMS item from abroad, as Ship24 relays it.
      ['The EMS item was sent by the sender via the postal unit in Japan.', 'accepted'],
      ['The EMS item was sent by the sender via the postal unit in Japan. For additional information regarding the EMS item, please call Customer Relations at 000-00-0000000.', 'accepted'],
      ['Notification has been received regarding the EMS item being shipped to Israel', 'in_transit'],
      // Russian Post's operations, as a provider words them.
      ['Processing: Left pickup location', 'in_transit'], ['Export of international mail', 'in_transit'],
      ['Processing: Left the international exchange location', 'in_transit'],
      ['Kept at the branch until and including December 27th', 'ready_for_pickup'], ['Kept at the branch until January 3rd', 'ready_for_pickup'],
      ['Import of international mail', 'in_transit'], ['Released from Russia', 'in_transit'],
      ['Example Forwarding has received the goods, Example Town, CN.', 'accepted'],
      // DPD Poland's scans as a provider words them.
      ['Sending the package at the pickup point', 'accepted'], ['Handing over the package to the courier', 'accepted'],
      ['Acceptance of the package at the delivery branch abroad', 'in_transit'], ['Release for delivery abroad', 'out_for_delivery'],
      ['Acceptance of the package at the Pickup point', 'ready_for_pickup'],
      // A forwarder's warehouse receipt, as 17TRACK relays it.
      ["Package received & scanned at carrier's domestic warehouse.", 'accepted'],
      // The forwarder's receiving point before that warehouse, 17TRACK's first scan of the parcel.
      ['THE GOODS ARRIVE AT THE RECEIVING POINT', 'accepted'],
      // DAI Post's own words, relayed by universal providers.
      ["We’ve received your delivery details. We’ll let you know as soon as your parcel is in our hands.", 'registered'],
      ['Your parcel’s checked in and being prepared for its journey.', 'accepted'], ['Checked in at origin hub', 'accepted'],
      ['Your parcel is in the air and is heading your way.', 'in_transit'],
      ['Your parcel’s left the transfer country and is back on the move.', 'in_transit'],
      ['Touchdown! Your parcel has landed.', 'in_transit'], ['Collected from the airline for processing', 'in_transit'],
      ['Your parcel’s on an interstate journey. We’ll keep you updated as it travels.', 'in_transit'],
      ['It’s happening, your parcel will be delivered today. Get ready!', 'out_for_delivery'],
      ['Parcel out for final mile carrier delivery', 'out_for_delivery'], ['Parcel unsafe to leave at address', 'failed_attempt'],
      ['Parcel received by UniUni', 'in_transit'],
      ['The courier will deliver the parcel soon. Additional details are available in the app, email or SMS.', 'out_for_delivery'],
      ['Item received by Royal Mail', 'accepted'],
      // Royal Mail's delivery round, relayed by universal providers.
      ['Due to be delivered today', 'out_for_delivery'], ['Due to be delivered today by', 'out_for_delivery'],
      // DHL eCommerce UK's planned delivery day after the collection, relayed with and without the number.
      ['Your shipment 99999999999999 is due to be delivered on Tuesday 03rd November 2026', 'in_transit'],
      ['Your shipment is due to be delivered on Monday 02nd November 2026', 'in_transit'],
      ['Your shipment 99999999999999 is due to be delivered to your ServicePoint on Wednesday 18th November 2026', 'in_transit'],
      ['Your shipment 99999999999999 is at the delivery location', 'in_transit'],
      ['We’re sorry but we haven’t been able to deliver your shipment 99999999999999 as our driver was unable to gain access to the delivery address', 'failed_attempt'],
      // Posta Slovenije's and GLS's delivery rounds, relayed without their codes.
      ['The item is expected to be delivered today', 'out_for_delivery'],
      ['The parcel is expected to be delivered during the day.', 'out_for_delivery'],
      ['Consegna prevista nel corso della giornata odierna', 'out_for_delivery'],
      ['Left the hub', 'in_transit'], ['Reached Nagpur Hub', 'in_transit'], ['Left Navi Mumbai Hub', 'in_transit'], ['Delivery booked in', 'in_transit'], ['Missing item found——Urging the carrier to process the goods', 'in_transit'],
      ['The shipment was booked onto an aircraft', 'in_transit'],
      // The same leg in German, and the parcel handed to the post of the country it leaves.
      ['Die Sendung wurde auf ein Flugzeug gebucht', 'in_transit'], ['Die Sendung ist mit Flug XX123 abgeflogen', 'in_transit'],
      ['Das Flugzeug ist am Flughafen gelandet', 'in_transit'],
      ['Die Sendung wurde an das Postunternehmen im Absendeland (Brasilien) übergeben', 'accepted'],
      ['The Parcel has been placed in the DPD Pickup Station, Pickup Point: Automat DPD Pickup', 'ready_for_pickup'],
      ['Spedizione ritirata da GLS', 'accepted'], ['Item received at delivery unit', 'in_transit'],
      ['Shipment was created. Waiting for carrier to deliver to our network', 'registered'],
      ['Sender advised item dropped off at parcel locker', 'accepted'], ['Sender dropped off an item at Parcel Locker', 'accepted'], ['Dropped off at Postbox', 'accepted'],
      ['The shipment has been taken over by one of our operators at the post office.', 'accepted'],
      ['The shipment has been taken over at the post office point', 'accepted'],
      ['The shipment has been taken over at the Post-Locker point.', 'accepted'],
      ["We've received your parcel at the ParcelShop and will be collecting it shortly", 'accepted'],
      // InPost's UK lines, relayed without their codes.
      ['Your parcel is on its way to InPost. Please check back for updates', 'registered'],
      ['We have your parcel. Please check back for updates', 'accepted'], ['We have your parcel', 'accepted'],
      ['已入库,到达收货点', 'accepted'], ['国内清关中', 'customs'],
      ['Cross docked. Crossdock', 'in_transit'], ['Flight 202 is taking off and is expected to land on the 9th', 'in_transit'],
      ['The second leg is taking off, expected to land on the 9th', 'in_transit'],
      ['The flight landed, and the board was dismantled and cleared', 'in_transit'],
      ['Courier Pick-up', 'accepted'], ['Received in Office', 'in_transit'], ['Export to foreign provider', 'in_transit'],
      ['Parcel Stored by Customer', 'accepted'], ['Scan out - hub', 'in_transit'],
      ['Attempted but unfinished drop off at locker', 'registered'], ['Received by partner carrier', 'in_transit'],
      ['Operation center is processing package information', 'registered'], ['Preparing to leave Hong Kong operation center', 'in_transit'],
      ['The item is ready for shipment', 'registered'], ['Consignment received at the PostNL Acceptance Centre', 'accepted'],
      ['As requested, the UPS My Choice® delivery change was completed.', 'in_transit'], ['The address was changed as the receiver requested.', 'in_transit'],
      ["The company or receiver name is incorrect. This will delay delivery. We're attempting to update this information.", 'exception'],
      ['Due for delivery today', 'out_for_delivery'], ['NOA received', 'in_transit'],
      ['Your parcel will be with you today', 'out_for_delivery'], ['Your parcel will be with you today between 9:05 and 10:05.', 'out_for_delivery'],
      ['Your parcel is ready for you to collect at your DPD Pickup Shop', 'ready_for_pickup'],
      ['The NOA has been received', 'in_transit'], ['NOA-Notification of arrival from GHA', 'in_transit'],
    ['There has been a delay with your delivery', 'in_transit'], ['There has been a delay with your delivery. Your parcel is on hold', 'exception'],
      ['Shipment in Transit to the ePost Global Processing Center', 'registered'],
      ['Registered and being prepared', 'registered'], ['Left the branch', 'in_transit'], ['Left the branch 3', 'in_transit'],
      ['Collo in der nox Niederlassung eingetroffen. Sendung eingetroffen', 'in_transit'],
      ['Collo von der nox Niederlassung weiterverladen. Sendung weiterverladen', 'in_transit'],
      ['Collo is reloaded by the nox branch. Consignment reloaded', 'in_transit'],
      ["La spedizione e' regolarmente partita", 'in_transit'], ['Tendered to International Gateway.', 'in_transit'], ['TENDERED TO LOCAL CARRIER', 'in_transit'],
      ['Despatched to overseas (Country code: UY)', 'in_transit'],
      ['Received at international processing center', 'in_transit'], ['Received at the International Processing Centre.', 'in_transit'],
      ['Item has left the overseas International Processing Centre', 'in_transit'],
      ['[Shenzhen CHN] The order information has been sent', 'registered'],
      ['The shipment leaves the International processing center [Shenzhen]', 'in_transit'],
      ['During the panel removal process', 'in_transit'], ['Inspection documents are being submitted', 'customs'],
      ['Start Site Transport Shipment', 'in_transit'], ['SZX, START SITE TRANSPORT SHIPMENT', 'in_transit'], ['Shipped from the origin site', 'in_transit'],
      ['The flight has landed and its cargo waits to be unloaded', 'in_transit'], ['The cargo is unloaded and in customs clearance', 'customs'],
      ['The cargo is being unloaded, awaiting the notice for its pickup', 'in_transit'],
      ['About to be sent to the [España] warehouse', 'in_transit'], ['Move to the next lower-level branch office', 'in_transit'],
      ['Shipment has been temporarily placed in warehouse.', 'in_transit'], ['Enter the distribution center', 'accepted'],
      ['Spedizione affidata a una FedEx Location in attesa di ritiro del corriere', 'accepted'],
      ['Pending shipping by the seller', 'registered'], ['Connecting flights flight takeoff', 'in_transit'],
      ['Initial landing', 'in_transit'], ['Item flight landing', 'in_transit'],
      ['The cargo tally in the supervised warehouse is in progress.', 'in_transit'],
      ['Prepared for last mile handover', 'in_transit'], ['Ready to be handed over to the local carrier', 'in_transit'],
      ['Transferred to iMile or the local carrier', 'in_transit'], ['On its way to the next branch office', 'in_transit'],
      ['leave the city', 'in_transit'], ['Left the city', 'in_transit'], ['Domestic sorting has begun', 'in_transit'],
      ['Domestic sorting is in progress', 'in_transit'], ['Domestic sorting is complete', 'in_transit'],
      ['Parcel was dropped off at the parcel shop', 'accepted'], ['create, Shipment order created', 'registered'],
      ['Create. Shipment order created', 'registered'], ['Handover to airline', 'in_transit'],
      ['Shipping Order Created.', 'registered'], ['Parcel received by in ORD01.', 'in_transit'], ['到达收货点', 'accepted'],
      ['快件电子信息已经收到', 'registered'], ['货物电子信息已经收到', 'registered'], ['货物离开操作中心', 'in_transit'], ['已出库,货物离开操作中心', 'in_transit'], ['Delivery to local courier company', 'in_transit'], ['Cleared from Customs', 'in_transit'], ['Not yet cleared from customs', 'customs'],
      ['Package is missing', 'exception'], ['Export Scan', 'in_transit'], ['Export Released', 'in_transit'],
      ['抵达待拆板', 'in_transit'], ['拆板中', 'in_transit'], ['中国邮政已收取邮件', 'accepted'], ['邮件已在【示例揽收部】完成分拣，准备发出', 'in_transit'],
      ['邮件离开【示例揽收部】，正在发往【示例国际】', 'in_transit'], ['邮件离开【示例市国际互换局】，正在发往下一站', 'in_transit'], ['【示例市国际互换局】已出口直封', 'in_transit'],
      ['送交出口海关', 'customs'], ['已交承运商运输', 'in_transit'], ['航空公司接收', 'in_transit'], ['航空公司启运', 'in_transit'], ['飞机进港', 'in_transit'],
      ['到达寄达地', 'in_transit'], ['到达寄达地处理中心', 'in_transit'], ['【SAMPLETON】已到达。', 'in_transit'], ['【SAMPLETON】包裹已发往【】。', 'in_transit'],
      ['【Sample center】包裹已派出。', 'in_transit'], ['【Sample center】已收到货物。', 'in_transit'], ['<派件失败>', 'failed_attempt'], ['<客户拒收>', 'failed_attempt'],
      ['已成功下单', 'registered'], ['Forwarded -> Your item was forwarded to a different address at 2:34 pm in SAMPLETON, CA.', 'in_transit'],
      ['Tracking number allocated to parcel, The sender has allocated a tracking number to your parcel.', 'registered'],
      ['Cleared for import, Your item has been cleared for import into its destination country', 'in_transit'], ['Parcel received by NJC01.', 'in_transit'],
      ['The Shipment has been mailed and is awaiting scanning', 'in_transit'], ['中国邮政已收取快件', 'in_transit'],
      // UPS's label notice in Chinese, as a provider relays it.
      ['发件人已创建标签，但是 UPS 尚未收到包裹。', 'registered'],
      ['邮件到达投递点【zz sample town 00000】', 'in_transit'], ['邮件到达【示例市国际互换局】', 'in_transit'], ['邮件到达处理中心【示例】', 'in_transit'],
      // China Post's arrival in the destination country, as 17TRACK relays it in Chinese.
      ['抵达【示例国】', 'in_transit'], ['抵達【示例國】', 'in_transit'],
      // JD Express's collection, its arrivals at a site and its departure, as providers relay them without the site's name.
      ['京东快递已收取件，以守护之名，奔赴每一份信任！如有疑问请随时拨打', 'accepted'], ['京东快递已收取件', 'accepted'],
      ['您的快件已到达，准备装车', 'in_transit'], ['您的快件已到达', 'in_transit'], ['您的快件已到达【示例营业部】，准备装车', 'in_transit'], ['您的快件已到达【示例服务站】，准备装车', 'in_transit'],
      ['您的快件已到达【示例服务站】，联系电话：，请凭取件码及时取件。', 'ready_for_pickup'], ['您的快件已到达【示例驿站】', 'ready_for_pickup'],
      ['您的快件已离开的路上', 'in_transit'], ['您的快件已离开，正在发往下一站的路上', 'in_transit'], ['您的快件已离开【示例分拣中心】，正在发往【示例营业部】', 'in_transit'],
      // YTO's, with the arrival it expects after a long way, and the parcel collected from the point that kept it.
      ['您的快件已经到达【示例转运中心】', 'in_transit'], ['您的快件已经到达【示例转运中心】【物流问题请致电（专属热线:95554）更快解决】', 'in_transit'], ['您的快件已经到达【示例驿站】', 'ready_for_pickup'], ['您的快件离开【示例转运中心】，已发往【样例转运中心】', 'in_transit'],
      ['您的快件离开【示例转运中心】，已发往【样例转运中心】。预计【01月02日】到达【样例市】，因运输距离较远', 'in_transit'],
      ['您的快件已领取，收件人在[代收点](示例驿站)取件', 'delivered'], ['您的快件已被领取', 'delivered'],
      // The same for fresh food, the site's phones after the arrival, masked or not.
      ['您的生鲜快件已到达，电话：*********** 联系电话：***********。', 'in_transit'], ['您的快件已到达【示例营业部】，联系电话：00000000000', 'in_transit'],
      ['您的生鲜快件已离开【示例分拣中心】，正在发往下一站', 'in_transit'],
      // JD Express starting a long haul, with the distance to its next site or without it, and under way on it.
      ['开始长途运输，距离下一站1234KM。', 'in_transit'], ['开始长途运输，距离下一站56公里', 'in_transit'], ['开始长途运输', 'in_transit'],
      ['正在长途运输中，当前位于1234KM。', 'in_transit'], ['正在长途运输中', 'in_transit'],
      // Its delivery round and delivery, for fresh goods and cold-chain medicines too, the courier's contact after it.
      ['您的快件正在派送中，请您准备签收（快递员示例，联系电话：***********）', 'out_for_delivery'], ['您的快件正在派送中', 'out_for_delivery'],
      ['【示例】您的生鲜快件正在派送中，请当面签收，签收后第一时间开箱验视并放入冰箱储存。', 'out_for_delivery'],
      ['您的医药冷链快件正在派送中，请务必当面签收，并第一时间按照药品存储温度妥善保存。（快递员：示例，联系电话：***********）', 'out_for_delivery'],
      ['您的医药冷链快件已送达，请按照药品存储温度妥善保存，快递件：示例，联系电话：***********', 'delivered'],
      // YTO's sentence of a pickup station that brings the parcel to the door itself.
      ['您好，快件已到达[菜鸟驿站](示例店)，站点已安排人员送货上门，快件正在派送中，请耐心等待，如有疑问请联系站点：***********', 'out_for_delivery'],
      // A Chinese domestic courier's centres, round and delivery, with its note on whom to call after them.
      ['快件在示例转运中心,开始发往样例转运中心（物流问题无需找商家，请联系官方电话（***********）为您解决）', 'in_transit'],
      ['已到达示例转运中心（物流问题无需找商家，请联系官方电话（***********）为您解决）', 'in_transit'],
      ['已到达示例营业部 电话号码：***********', 'in_transit'], ['已到达【示例驿站】', 'ready_for_pickup'],
      ['送货途中,送货人员:示例,电话号码:***********', 'out_for_delivery'],
      // Its collection by the shop that takes the parcel in, and a scan at a shop with only the note after the place.
      ['示例市店开始承运（物流问题无需找商家，揽件人：示例，电话：***********为您解决）', 'accepted'], ['示例店开始承运', 'accepted'],
      ['快件在示例分二店（物流问题无需找商家，请联系网点（***********）为您解决）', 'in_transit'], ['快件在示例转运中心', 'in_transit'],
      ['包裹已由派件员示例：示例（非商家，有事请联系），派件员电话:***********，客户签收。签收网点电话：***********。', 'delivered'],
      // The plainest forms of its collection, round, arrival, departure and the way between.
      ['已揽收', 'accepted'], ['快件已揽收', 'accepted'], ['【示例市】已揽收', 'accepted'], ['揽收成功', 'accepted'],
      ['您的快件在【示例市】已揽收，揽收人: 示例（***********）', 'accepted'], ['快递员已揽件', 'accepted'], ['快递员示例已揽件', 'accepted'], ['示例营业部 已揽收', 'accepted'],
      ['派送中', 'out_for_delivery'], ['正在派送', 'out_for_delivery'], ['包裹正在派件', 'out_for_delivery'], ['【示例市】正在为您派件', 'out_for_delivery'], ['示例营业部 的派件员正在为您派件', 'out_for_delivery'], ['快递员示例正在派送', 'out_for_delivery'],
      ['【示例市】示例区东部公司 快递员 正在为您派送', 'out_for_delivery'], ['示例区东部公司 快递员 正在为您派送', 'out_for_delivery'],
      ['示例直递快递员正在为您派送，物流问题无需找商家或平台', 'out_for_delivery'], ['【示例市】示例小哥正在为您派件', 'out_for_delivery'],
      ['【示例省示例市】的示例（***********）正在为您派件（95161和18521号段的上海号码为圆通快递员专属号码，请放心接听。如遇物流问题，请联系快递员为您解决', 'out_for_delivery'],
      ['示例速运 快件门店已经揽收', 'accepted'], ['示例仓 快件仓库已经揽收', 'accepted'], ['到达PT收货点', 'accepted'],
      ['您已下单成功，由【示例服务站】为您服务，营业部电话： ***********', 'registered'],
      ['您的包裹【示例路99号国际集运仓】已验收成功，将由集运仓换单发往目的地。如遇物流问题，请联系快递员', 'in_transit'],
      ['您的包裹【示例中转仓】已验收成功，将由中转仓换单发往目的地。如遇物流问题，请联系快递员', 'in_transit'],
      ['您的包裹已送达【示例中转仓】，将由中转仓换单发往目的地，如有疑问请电联网点【示例网点】', 'in_transit'], ['您的包裹已送达中转仓，将由中转仓换单发往目的地', 'in_transit'],
      ['【示例转运中心】派送中', 'out_for_delivery'], ['派送中，请保持电话畅通', 'out_for_delivery'], ['正在派送途中', 'out_for_delivery'],
      ['包裹已到达示例仓库', 'in_transit'], ['包裹已到达【示例驿站】', 'ready_for_pickup'],
      ['快件已从示例发出', 'in_transit'], ['快件已从【示例转运中心】发出，准备发往【样例】', 'in_transit'], ['快件已从示例驿站取出', 'delivered'],
      ['运输中', 'in_transit'], ['包裹运输途中', 'in_transit'],
      // Chunghwa Post's line taking the item on its way, the bag closed for dispatch and the export, in traditional characters.
      ['承運商已承攬，運輸途中', 'in_transit'], ['封發', 'in_transit'], ['出口', 'in_transit'],
      // SF Express's and China Post's way between two sites, as forwarders relay the domestic leg.
      ['快件离开 【示例转运中心】，已在发往 【样例店】 的路上', 'in_transit'], ['快件离开【示例市快件处理中心】，正在发往下一站', 'in_transit'],
      ['快件已在【示例市国际快件营业部】完成分拣，准备发出', 'in_transit'], ['您的快件正途经【示例市】', 'in_transit'],
      ['快件开始长途运输，两站距离1234KM', 'in_transit'], ['快件正在安全运输中，两站距离1234KM', 'in_transit'],
      ['车辆正在长途运输中，车辆临近【示例市】，距离下一站约【123】KM', 'in_transit'],
      ['我们正在为您的快件分配最合适的快递员，请您稍等', 'in_transit'], ['顺丰速运 已收取快件，您的期待，我们定竭诚守护，不负所托', 'accepted'],
      ['您的快件已派送至本人', 'delivered'],
      // Yunda's scans with the city before them.
      ['【示例市】示例区东部公司 已揽收', 'accepted'], ['【示例市】已到达 示例分拨交付中心', 'in_transit'],
      ['【示例市】已离开 示例分拨交付中心 发往 示例区东部公司', 'in_transit'], ['【示例市】从 示例分拨交付中心 转运到 样例创海分拨', 'in_transit'],
      ['【示例市】已到达 示例驿站', 'ready_for_pickup'],
      // A road freight line's depots and round, and a forwarder's flight.
      ['已进行到货扫描', 'in_transit'], ['已进行卸车扫描，上一站是【示例分拨中心】', 'in_transit'], ['装车完成，下一站【示例分拨中心】', 'in_transit'],
      ['车辆到达【示例分拨中心】', 'in_transit'], ['货物在【示例分拨中心】扫描，正发往【样例】', 'in_transit'], ['为您派件', 'out_for_delivery'],
      ['已离港', 'in_transit'], ['航班抵达中国【示例市】', 'in_transit'], ['快递派送完毕已签收（배송완료）', 'delivered'],
      // An ocean container back empty at the line's depot, the cargo out of it.
      ['Empty container returned', 'delivered'], ['Empty Container Returned from Customer', 'delivered'],
      ['Empty Container Returned to Carrier at Destination', 'delivered'], ['Container empty returned', 'delivered'],
      ['Пошиљка примљена у пошти', 'accepted'], ['Пошиљка отпремљена из поште', 'in_transit'],
      ['Пошиљка отпремљена у иностранство - ИЗВОЗ', 'in_transit'], ['Parcel in terminal handling', 'in_transit'],
      ['Parcel in warehouse handling', 'in_transit'], ['Start Customs Clearence', 'customs'],
      ['Shipment Delayed:Waiting shipping instructions', 'exception'],
      // Australia Post's lodgement and its landing in a country, as providers relay them without a carrier.
      ['Item lodged', 'accepted'], ['Landed in Sample Country', 'in_transit'], ['Landed in', 'in_transit'],
      // Its sender's lodgement, and its approval of the shipping information.
      ['Lodged by Sender', 'accepted'], ['Shipping information approved by Australia Post', 'registered'],
      // Its record of the post abroad accepting an item bound for Australia.
      ['Received item from Sender (Outbound)', 'accepted'],
      // Its network receiving the item.
      ['Received by Australia Post', 'accepted'],
      // A destination post's receipt after the import clearance, and its round that could not reach the recipient, the
      // second in the source's spelling.
      ['Received at Destination Post', 'in_transit'], ['Received at destination post office', 'in_transit'],
      ['Recipent uncontactable', 'failed_attempt'], ['Recipient uncontactable', 'failed_attempt'],
      ['Recipient could not be contacted', 'failed_attempt'],
      // A last mile's case for a failed round, by its reason; the refusal, the wrong address and the damage keep theirs.
      ['Case Fail,Unable to find recipient', 'failed_attempt'], ['Case Fail,Unable to access building', 'failed_attempt'],
      ['Case Fail,Unable to contact the customer', 'failed_attempt'], ['Case Fail,Address not found', 'failed_attempt'],
      ['Case Fail,The recipient was not present during delivery', 'failed_attempt'], ['Case Fail,Recipient refused', 'exception'],
      // A hub identifying a parcel as bulky, at the second it receives it.
      ['INFORMATION. PARCEL IDENTIFIED AS BULKY GOOD (ESI)', 'in_transit'], ['Information. Parcel identified as bulky good', 'in_transit'],
      ['Tracking number changed, Carrier note: Package relabeled', 'in_transit'],
      // A US line's origin and destination processing, with its place or without; DPD UK's drop-off and screening; a
      // German depot.
      ['Origin Processing', 'in_transit'], ['Origin Processing, EXAMPLE CITY, CA, US', 'in_transit'],
      ['Destination Processing', 'in_transit'], ['Destination Processing, EXAMPLE CITY, OR, US', 'in_transit'],
      // A line's hub sending the parcel on to its last mile, the last mile's number in brackets, the row repeated.
      ['Package left operation hub', 'in_transit'],
      ['Package left operation hub (Lastmile tracking number EXAMPLE1 )(Package left operation hub (Lastmile tracking number EXAMPLE1 ))', 'in_transit'],
      ['Your parcel has been dropped off at a DPD Pickup Shop', 'accepted'],
      ['We have x-rayed your parcel as part of our normal security procedures', 'in_transit'], ['Paket im Paketzustellzentrum', 'in_transit'],
      ['The goods leave the operation center', 'in_transit'], ['Goods leaving the operation center', 'in_transit'],
      ['Goods leave the operations center', 'in_transit'],
      ['Parcel was handed over to Pickup parcel shop', 'ready_for_pickup'], ['Takeover by Pickup parcel shop', 'ready_for_pickup'],
      ['Takeover by pickup parcel shop_shop', 'ready_for_pickup'], ['Parcel handed over to DPD at the Pickup parcel shop', 'accepted'],
      // DPD Slovakia's English scans as a provider relays them: left at the parcel shop, then collected there.
      ['Delivery to parcelshop', 'ready_for_pickup'], ['Pickup from parcelshop by consignee', 'delivered'],
      ['Has been put into storage', 'accepted'], ['Has left the warehouse', 'in_transit'],
      ['Package left the warehouse', 'in_transit'], ['Parcel has been shipped out of the warehouse.', 'in_transit'],
      // Royal Mail's mail centre receipts as providers relay them.
      ['Inward MC - Handheld Acceptance', 'in_transit'], ['Outward MC - Mechanised Acceptance', 'in_transit'],
      // PasarEX's import steps in Spanish as a provider relays them: the order on record, the cargo received for
      // import and the warehouse after customs.
      ['Orden de pedido recibida', 'registered'], ['Orden de pedido recibida - paquete no generado', 'registered'],
      ['Carga consolidada para importación recibida', 'in_transit'], ['Ingresó a bodega', 'in_transit'],
      // A forwarder's warehouse scans before the flight, relayed by providers.
      ['Warehouse scanning bagging', 'in_transit'], ['Master Airway Bill Number Received', 'in_transit'],
      ['Master air waybill assigned', 'in_transit'], ['MAWB Received', 'in_transit'], ['Unbagging', 'in_transit'],
      ['Parcel has been packed and is ready for outbound shipping', 'in_transit'],
      ['Inbound scan【ABC】', 'in_transit'], ['Inbound scan [ABC]', 'in_transit'], ['Item inbound scanning', 'in_transit'],
    ] as const) expect(classifyWording(wording, 'pending'), wording).toEqual({ stage, source: 'wording:language' });
    // PasarEX's customs warehouse is customs, not the warehouse after it.
    expect(wordingStage('Ingresó a bodega aduanera', 'pending')).toBe('customs');
    // An arrival at a pickup point is not read as one on the way.
    expect(wordingStage('抵达【示例驿站】', 'pending')).not.toBe('in_transit');
    // A collection still to come, cancelled or failed is no collection, and a delivery centre is no round.
    for (const wording of ['待揽收', '揽收失败', '取消揽收', '已揽收失败']) expect(wordingStage(wording, 'pending'), wording).not.toBe('accepted');
    for (const wording of ['派送中心', '到达【示例派送中心】', '派送中止', '正在派送 Processing at UPS Facility']) expect(wordingStage(wording, 'pending'), wording).not.toBe('out_for_delivery');
    // A delivery window is not a sender's notice.
    expect(wordingStage('Expected from tomorrow', 'pending')).toBe('pending');
    expect(wordingStage('Expected from 9am to 11am', 'pending')).toBe('pending');
    // Another carrier's delivery forecast for the day stays one.
    expect(wordingStage('Your parcel will be delivered today', 'pending')).toBe('pending');
    // Goods a recipient, a pickup point or a destination received are no acceptance.
    for (const wording of ['The recipient has received the goods', 'The pickup point has received the goods, Example Town, CN.', 'Destination warehouse has received the goods']) {
      expect(wordingStage(wording, 'pending'), wording).not.toBe('accepted');
    }
    // A parcel's own air waybill still marks registration.
    expect(wordingStage('Air waybill created', 'pending')).toBe('registered');
    // A notice sent to the recipient is no pre-advice, and an item received elsewhere keeps its reading.
    expect(wordingStage('Shipping information sent to the recipient', 'pending')).not.toBe('registered');
    expect(wordingStage('Item received at delivery office', 'pending')).toBe('accepted');
    expect(wordingStage('Item received by customs', 'pending')).toBe('customs');
    // A parcel sent to a returns centre is not moving on to its recipient.
    expect(wordingStage('Package has been sent to the return center', 'pending')).not.toBe('in_transit');
  });

  it("reads China Post's and other Chinese carriers' final scans as providers relay them", () => {
    for (const [wording, stage] of [
      ['已妥投', 'delivered'], ['邮件已妥投', 'delivered'], ['【示例国】已妥投', 'delivered'], ['妥投', 'delivered'],
      ['【示例市】 您的邮件已妥投，签收人：本人收，如有疑问请电联投递员', 'delivered'], ['邮件已在【示例】妥投', 'delivered'],
      ['您的快件已妥收【本人签收，示例人】', 'delivered'], ['已签收', 'delivered'], ['已簽收', 'delivered'], ['您的快件已签收', 'delivered'],
      ['已签收（本人）', 'delivered'], ['本人签收', 'delivered'], ['他人代收', 'delivered'], ['已由门卫代收', 'delivered'],
      ['成功签收', 'delivered'], ['已送达', 'delivered'], ['投递成功', 'delivered'], ['【示例市】您的快件已投递', 'delivered'],
      ['您的快件已投递，收件人:本人，如有疑问请电联快递员', 'delivered'], ['【代收点】您的快件已投递，收件人凭取件码在【示例驿站】领取', 'ready_for_pickup'],
      ['包裹已取走，取件码已失效', 'delivered'], ['快件已到示例快递柜，取件码1234', 'ready_for_pickup'], ['包裹已放在示例驿站，提货码：1-2-3', 'ready_for_pickup'],
      ['已投递至【示例智能快件箱】，请凭取件码取件', 'ready_for_pickup'], ['您的快件已存放至【示例驿站】，请您及时取件', 'ready_for_pickup'],
      ['已由【示例驿站】代收', 'ready_for_pickup'], ['已到达【示例自提点】', 'ready_for_pickup'], ['已放入丰巢柜', 'ready_for_pickup'],
      ['邮件已到达【示例营业部】，请您前往领取', 'ready_for_pickup'], ['等待客户网点取件', 'ready_for_pickup'], ['到达待取', 'ready_for_pickup'],
      // China Post's delivery to a pickup point, naming its delivery office (揽投部) for questions.
      ['您的快件已派送至【示例店】，自提点，请您凭取件码领取快件，如有疑问请电联快递员，揽投部（电话000-00000000），投诉电话。', 'ready_for_pickup'],
      ['已退回', 'returned'], ['已退回寄件人', 'returned'], ['退回寄件人', 'returned'], ['退回妥投', 'returned'], ['退件签收', 'returned'],
      ['【示例】签收人是寄件人', 'returned'], ['您的邮件已代签收，成功退回至寄件人', 'returned'], ['您的邮件已代签收【原收寄局收】，成功退回至寄件人，如有疑问请电联快递员', 'returned'], ['已签收，退回寄件人', 'returned'],
      ['快件已签收，退回至寄件人', 'returned'], ['派送失败，退回寄件人', 'failed_attempt'],
      // A return after the sign-off takes the targets, verbs, prefixes and separators of the rules beside it.
      ['您的邮件已代签收【原收寄局收】，成功退回至寄件人，如有疑问请电联快递员', 'returned'], ['您的邮件已代签收【前台】，如有疑问请电联快递员', 'delivered'],
      ['您的邮件已代签收，成功退回至商家', 'returned'], ['已签收，退回卖家', 'returned'], ['已签收，退回寄件网点', 'returned'],
      ['已在【示例网点】签收，退回寄件人', 'returned'], ['已由本人签收，退回寄件人', 'returned'], ['您的邮件已代签收，成功退回至寄件人处', 'returned'],
      ['已签收；返还寄件人', 'returned'], ['已簽收。退回賣家', 'returned'], ['退回原寄局', 'returned'],
      // Stopped at the sender's request, on its way back and not there yet.
      ['您的快件已拦截成功，正在退回寄件人', 'exception'],
      // A new round agreed with the recipient, before it goes out.
      ['已与收件人约定新的派送时间（2030-01-05 20:00），待再次派送，快递员电话：***********', 'in_transit'],
      ['快递员未成功联系上您，最新的派送时间是【2030-01-05 20:00】。如需更改时间，请及时联系快递员：示例', 'in_transit'],
      // The round found the address closed for a holiday.
      ['收件人地址休假停止办公，预计下次派送时间：2030-01-07 17:00，快递员：示例', 'failed_attempt'],
      // A return only offered after the sign-off leaves the delivery.
      ['已签收，如需退回请联系商家', 'delivered'],
      // A Traditional Chinese pickup notice after the delivery to the point.
      ['已送達，請於7日內取件', 'ready_for_pickup'], ['包裹已送達，請及時取件', 'ready_for_pickup'], ['包裹已送達，請至門市取貨', 'ready_for_pickup'],
      ['收件人详细地址待确认，待10月18日与收件人再次联系，服务热线11183。', 'failed_attempt'],
      ['未妥投', 'failed_attempt'], ['未妥投，原因：收件人不在', 'failed_attempt'], ['投递失败', 'failed_attempt'],
      ['已试投/投递失败（/已通知客户）', 'failed_attempt'],
      ['快件派送未成功，待再次派送，或揽投部【电话:000-00000000】，服务热线11183。', 'failed_attempt'], ['包裹投递不成功', 'failed_attempt'],
      // As J&T China's, Deppon's and Jumppoint's own maps read them: a collection point holding the parcel, one
      // signing for it as the recipient's signer, and a pickup point sending back a parcel nobody collected.
      ['已代收', 'ready_for_pickup'], ['包裹已代收', 'ready_for_pickup'], ['代收点签收', 'delivered'], ['代收點簽收', 'delivered'],
      // China Post's courier leaving the parcel with a consolidation warehouse, which signs for it, and with a station.
      ['您的快件已代收【示例仓储中心】，如有疑问请电联快递员【示例】，服务热线11183。', 'delivered'],
      ['您的快件已代收【示例集运仓】', 'delivered'], ['您的快件已代收【示例驿站】', 'ready_for_pickup'],
      // Someone at the address signing for it.
      ['您的快件已代收【前台】，如有疑问请电联快递员【示例】，服务热线11183。', 'delivered'], ['您的快件已代收【门卫】', 'delivered'],
      // A courier's round ending with the parcel kept at a station or locker, and the recipient collecting it with the code.
      ['快件已由示例快递员送达菜鸟驿站暂存，取件地址：示例路1号，请及时取件。', 'ready_for_pickup'],
      ['快件已暂存至示例驿站，取件地址：示例路1号', 'ready_for_pickup'], ['快件已暫存至【示例驛站】', 'ready_for_pickup'],
      // A point keeping the parcel for the recipient, which 17TRACK files under the delivery's code.
      ['您的包裹已等候多时，暂由【代收点】为您代为保管，记得早点来【示例驿站】取它回家吧!', 'ready_for_pickup'],
      ['包裹将继续由【示例驿站】为您代为保管', 'ready_for_pickup'], ['快件已由【示例驛站】暫為保管', 'ready_for_pickup'],
      ['您的快件已签收，签收人凭取件码签收', 'delivered'], ['您的快件已被签收，签收人凭取件码签收。如有疑问请联系示例驿站', 'delivered'],
      ['快件已从示例驿站取出', 'delivered'], ['您的包裹已从【示例驿站】取出，感谢使用', 'delivered'],
      ['【示例驿站】您的快件已出库', 'delivered'], ['快件已从示例快递柜取出', 'delivered'], ['包裹已從示例驛站取出', 'delivered'],
      ['派送失敗:由自提點退件', 'exception'], ['派送失败：由自提点退件', 'exception'],
      // Receipt confirmed on the order, as a provider relays JD's.
      ['已确认收货', 'delivered'], ['您的订单已确认收货，感谢您的购物', 'delivered'], ['系统已自动确认收货', 'delivered'], ['已確認收貨', 'delivered'],
    ] as const) expect(classifyWording(wording, 'pending'), wording).toEqual({ stage, source: 'wording:language' });
    expect(classifyWording('如果包裹已取走', 'pending').stage).not.toBe('delivered');
    expect(classifyWording('取件码已失效', 'pending').stage).not.toBe('ready_for_pickup');
    // A depot keeping the parcel for its round is no pickup point.
    expect(classifyWording('快件由网点代为保管，等待派送', 'pending').stage).not.toBe('ready_for_pickup');
    // A courier's collection from the sender is no pickup point, whatever code it names.
    expect(classifyWording('快递员已揽件，取件码1234', 'pending').stage).not.toBe('ready_for_pickup');
    // A courier taking the parcel out of a station for a round or a return, and a warehouse sending it out.
    for (const wording of ['快递员已从示例驿站取出快件，正在派送', '小件员从示例驿站取出', '快件已从示例驿站出库，退回寄件人', '订单已出库，开始国际运输', '快件已出库', '正在派送至菜鸟驿站'])
      expect(classifyWording(wording, 'pending').stage, wording).not.toBe('delivered');
    // A centre sending the item back, a return under way, a note about after the signature, an abnormal
    // signature, a parcel waiting for a courier, a courier's pickup from the sender and cash on delivery
    // are no final scan.
    for (const wording of ['【示例市处理中心】退回', '【示例市处理中心】退回，备注：安检退回', '退回中']) expect(classifyWording(wording, 'pending').stage, wording).toBe('exception');
    for (const wording of ['签收后第一时间开箱', 'PDA异常签收扫描',
      '待签收', '待取件', '已出库待取件', '待确认收货', '未确认收货', '请确认收货', '京东快件已取件', '已下单，待取件', '代收货款', '如需退回请联系派件员',
      '範例中心國際快捷股, 到達出口互換局, 後續處理方式:退回', '签收人：示例', '开始长途运输前请确认地址', 'Landed in 3 days?',
      // Nor is an arrival at the hub in brackets.
      '包裹已送達【示例】物流中心，進行理貨轉運中', '快件已送达【示例分拨中心】', '您的快件已送达【示例转运中心】，准备发往下一站']) {
      expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'pending', source: 'none' });
    }
  });

  it("reads the Chinese wordings J&T China's, Deppon's and Jumppoint's maps stage as those maps do", () => {
    for (const [map, wording] of [[jAndTCn, '已代收'], [deppon, '代收点签收'], [jumppoint, '派送失敗:由自提點退件']] as const) {
      const row = map.entries.find(entry => entry.wording === wording);
      expect(row?.stage, wording).toBeDefined();
      expect(trackingLanguageStage(wording), wording).toBe(row?.stage);
    }
  });

  it('reads a waybill or label generated as registration, unless the scan reports more', () => {
    for (const wording of ['Waybill generated', 'WAYBILL GENERATED', 'Waybill generated for 4PX0000000000001CN',
      'Waybill created', 'Waybill has been created', 'E-waybill generated', 'Air waybill created', 'AWB created at origin',
      'Waybill number generated', 'Shipping label generated', 'Label created for EXAMPLESHOP',
      'Waybill created. Shipment has not been received from the retailer',
      'The shipping label has now been created and the package is ready for collection or mailing',
      'Added to the system. The shipping label has now been created and the package is ready for collection or mailing',
      'Pre-Shipment', 'Pre-Shipment, USPS Awaiting Item', 'Pre-Shipment Info Sent to USPS', 'Pre-Shipment Info Sent to USPS, USPS Awaiting Item',
      'Pre-Shipment Info Sent To Costa Rica']) {
      expect(classifyWording(wording, 'pending'), wording).toEqual({ stage: 'registered', source: 'wording:language' });
    }
    expect(classifyWording('Pre-Shipment inspection failed', 'pending').stage).not.toBe('registered');
    for (const [wording, stage] of [
      ['Waybill generated, departed facility', 'in_transit'],
      ['Waybill generated for 4PX0000000000001CN, arrived at sorting center', 'in_transit'],
      ['Label created, parcel handed to DPD', 'accepted'],
      ['Waybill created. Returned to sender', 'returned'],
      ['Waybill allocated to linehaul', 'in_transit'],
      ['Waybill delivered', 'delivered'],
    ] as const) expect(wordingStage(wording, 'pending'), wording).toBe(stage);
    // Paperwork not generated or cancelled is no registration.
    for (const wording of ['Waybill not generated', 'Waybill cancelled', 'Label creation failed']) {
      expect(trackingLanguageStage(wording), wording).not.toBe('registered');
    }
  });

  it('reads a parcel égaré as lost, but not a promise to deliver it', () => {
    for (const wording of ['Colis égaré', 'Votre colis est égaré', 'Colis égarés', 'Envoi égaré, enquête ouverte']) {
      expect(trackingLanguageStage(wording), wording).toBe('exception');
    }
    for (const wording of ['Te lo entregaremos muy pronto.', 'Te entregaremos tu envío lo antes posible.', 'Para entregarem a encomenda']) {
      expect(trackingLanguageStage(wording), wording).not.toBe('exception');
    }
  });

  it("reads Sagawa's, Next Level's and Poczta Polska's whole labels as lines and universal providers relay them", () => {
    for (const [wording, stage] of [
      ['Received in HUB', 'in_transit'],
      ['In Courier. The parcel is expected to be delivered during the day.', 'out_for_delivery'],
      ['Notice - package to pick up at the office', 'failed_attempt'],
      ['輸送中', 'in_transit'], ['配達中', 'out_for_delivery'], ['ご不在', 'failed_attempt'], ['持戻り', 'failed_attempt'],
      ['保管中', 'in_transit'], ['再配達受付', 'in_transit'], ['配達完了', 'delivered'],
    ] as const) expect(trackingLanguageStage(wording), wording).toBe(stage);
  });

  it("reads Russian Post's operation and attribute as universal providers relay them", () => {
    for (const [wording, stage] of [
      ['Обработка, Прибыло в сортировочный центр', 'in_transit'], ['Обработка, Покинуло сортировочный центр', 'in_transit'],
      ['Международная обработка, Передано перевозчику', 'in_transit'], ['Обработка, Поступило приписано.', 'in_transit'],
      ['Импорт международной почты', 'in_transit'], ['Экспорт международной почты, Неизвестный атрибут', 'in_transit'],
      ['International mail import: Example', 'in_transit'],
      ['Обработка, Прибыло в место вручения', 'ready_for_pickup'], ['Обработка, Передано почтальону', 'out_for_delivery'],
    ] as const) expect(trackingLanguageStage(wording), wording).toBe(stage);
    // A processing attribute Russian Post's list doesn't give stays unread.
    expect(trackingLanguageStage('Обработка, Неизвестный атрибут')).toBeUndefined();
  });

  it("reads Russian Post's labels as Ship24 relays them without the operation", () => {
    for (const [wording, stage] of [
      ['Сортировка', 'in_transit'], ['Покинуло место приёма', 'in_transit'], ['Покинуло сортировочный центр', 'in_transit'],
      ['Прибыло в место вручения', 'ready_for_pickup'], ['Упрощенный предоплаченный', 'accepted'], ['Присвоен трек-номер', 'registered'],
      ['Подготовлено к отправке из России', 'in_transit'], ['Прошло регистрацию в Китае', 'in_transit'],
      ['Начата обработка в Нидерландах', 'in_transit'], ['Начата обработка во Франции', 'in_transit'],
    ] as const) expect(trackingLanguageStage(wording), wording).toBe(stage);
    for (const wording of ['Регистрация адресной почты', 'Неизвестный атрибут', 'Подготовлено к отправке', 'Начата обработка']) {
      expect(trackingLanguageStage(wording), wording).toBeUndefined();
    }
  });

  it("reads Kazpost's labels as Ship24 relays them without their codes", () => {
    for (const [wording, stage] of [
      ['Ожидает получателя в пункте выдачи', 'ready_for_pickup'], ['Ожидает адресата в пункте выдачи', 'ready_for_pickup'],
      ['Pending the issuance of a destination', 'ready_for_pickup'], ['Sent from the collection center', 'in_transit'],
    ] as const) expect(trackingLanguageStage(wording), wording).toBe(stage);
  });

  it("reads China Post's hand-over to the carrier as Track123 relays it", () => {
    expect(trackingLanguageStage('送交承运商')).toBe('in_transit');
  });

  it('falls back without a rule id when nothing matches', () => {
    expect(classifyWording('Estado interno 99', 'pending')).toEqual({ stage: 'pending', source: 'none' });
    expect(wordingStage('Estado interno 99')).toBe('in_transit');
  });
});

it('classifies the loss a sender reports, and keeps its notice of a parcel on the way', () => {
  expect(wordingStage('The sender has notified us that the parcel has been lost')).toBe('exception');
  expect(wordingStage('The sender has notified us that a parcel is on its way to our terminal. '
    + 'When we have received the parcel, the tracking will be updated.')).toBe('registered');
});

it.each(['Задержано до завершения таможенного оформления', 'Export customs clearance started; customs clearance failed'])(
  'keeps a blocked clearance in customs for %s', wording => {
    expect(wordingStage(wording)).toBe('customs');
  },
);

it.each(['Pickup from parcelshop by courier', 'Pickup from parcelshop', 'Pickup from parcelshop by consignee not possible',
  'Delivery to parcelshop failed', 'Delivery to parcelshop requested'])(
  'leaves %s to other rules: no collection by the recipient, nor a parcel left at the shop', wording => {
    expect(trackingLanguageStage(wording)).not.toBe('delivered');
    expect(trackingLanguageStage(wording)).not.toBe('ready_for_pickup');
  },
);

it.each(['Sono in corso delle verifiche, la spedizione al momento non può essere consegnata', 'La spedizione non è stata consegnata',
  'Il pacco non è ancora stato consegnato', 'Spedizione non consegnata'])(
  'reads an Italian delivery negated across its auxiliaries as a failed delivery, not the delivery, for %s', wording => {
    expect(wordingStage(wording)).toBe('failed_attempt');
  },
);

it('reads a pickup that will soon be available as the parcel still on its way', () => {
  expect(wordingStage('The item has been forwarded to the post office. It will soon be available for pickup')).toBe('in_transit');
});

it.each([
  // GLS, PPL, YunExpress, Nova Global, Pošta bez hranic and GLS Italy leaving the parcel where the recipient collects it.
  ['The parcel has been delivered into the Parcellocker.', 'ready_for_pickup'], ['Delivered to the locker', 'ready_for_pickup'],
  ['DELIVERED_TO_LOCKER', 'ready_for_pickup'], ['DELIVERED_AT_ACCESSPOINT', 'ready_for_pickup'],
  ['We have delivered the shipment to the pick-up point', 'ready_for_pickup'],
  ['Parcel was delivered by courier to pickup point.', 'ready_for_pickup'], ['Spedizione consegnata al parcel shop', 'ready_for_pickup'],
  ['Spedizione consegnata al parcel box', 'ready_for_pickup'], ['Spedizione consegnata al parcel box e ritirata dal destinatario', 'delivered'],
  ['Envío entregado en el ParcelBox', 'ready_for_pickup'], ['A encomenda foi entregue numa Parcel Box.', 'ready_for_pickup'],
  ['Volume entregue ao destinatário em ParcelShop.', 'delivered'],
  ['Das Paket wurde im GLS PaketShop zugestellt (siehe PaketShop-Anzeige).', 'ready_for_pickup'],
  ['ENTREGADO EN PUNTO CONCERTADO', 'ready_for_pickup'], ['Entregue em ponto de conveniência', 'ready_for_pickup'],
  // A delivery that did not happen, or has not yet.
  ['Parcel has not been delivered and has returned to the delivery center', 'failed_attempt'], ["Your parcel hasn't been delivered", 'failed_attempt'],
  ['Your parcel has not yet been delivered', undefined], ['Sorry that the parcel has not been delivered yet', undefined],
  ["Ci scusiamo per il disagio. La spedizione sara' consegnata al piu' presto", undefined], ['In attesa di essere consegnata', undefined],
  ['Ihre Sendung wird voraussichtlich am 12.12. zugestellt', undefined], ['Once delivered, you can rate the courier', undefined],
  ['Label created. The shipment has not yet been delivered to GLS by the sender', 'registered'],
  ['Los datos del paquete se ingresaron en el sistema informático de GLS; el paquete aún no fue entregado a GLS', 'registered'],
  ['El paquete todavía no ha sido entregado a GLS.', 'registered'],
  ['Os dados da encomenda foram registados no sistema informático da GLS; A encomenda não foi ainda entregue à GLS.', 'registered'],
  ['I dati del pacco sono stati inseriti nel sistema informatico GLS; il pacco non è stato ancora consegnato a GLS.', 'registered'],
  ['A encomenda ainda não foi entregue ao destinatário', 'failed_attempt'], ['El paquete no ha sido entregado a DHL Packstation', 'failed_attempt'],
  // USPS's labels, as its list of scan events explains them.
  ['Arrived at Mail Recovery Center', 'exception'], ['Out for Redelivery', 'out_for_delivery'], ['Received by U.S. Postal Service from U.S. Customs', 'in_transit'],
  // The sender's data given to the carrier, before the parcel is.
  ['Paketinfo an DPD übergeben', 'registered'], ['Sendungsdaten wurden an DHL übermittelt', 'registered'], ['Paket an DPD übergeben', 'accepted'],
  // A message about the delivery, not the delivery.
  ['Wir informierten Sie per E-Mail dass Ihr Paket zugestellt wird zwischen 10:00 und 11:00', undefined],
  ["We couldn't send a notification with your delivery details", undefined], ["We couldn't deliver your parcel", 'failed_attempt'],
  // One made to the sender, or to who carries the parcel on.
  ['Finished: Delivered to return address', 'returned'], ['Delivered (to the sender)', 'returned'], ['Delivered, To Original Sender', 'returned'], ['ENTREGADO A REMITENTE', 'returned'],
  ['Delivered to service provider', 'in_transit'],
] as const)('does not read %s as the delivery to the recipient', (wording, stage) => {
  expect(trackingLanguageStage(wording)).toBe(stage);
  if (!stage) expect(classifyWording(wording).source).toBe('none');
});

it.each(['Delivered, Parcel Locker', 'Delivered to your community mailbox, parcel locker or apt./condo mailbox', 'The parcel has been delivered to the mailbox',
  'Consegnato al destinatario', 'La spedizione è stata consegnata', 'Die Sendung wurde an einem Ablageort zugestellt.', 'Entregado al destinatario',
  'Die Sendung wurde am 12.12. zugestellt', 'The parcel has been collected by the recipient from the ParcelLocker'])('still reads %s as the delivery', (wording) => {
  expect(wordingStage(wording)).toBe('delivered');
});

it.each(['Pickup failed', 'Pickup Attempt Failed', 'Pickup attempt was unsuccessful', 'Pick-up attempt failed.', 'PICKUP_FAILED', 'Failed collection',
  'Collection attempted - customer not available', 'Shipment pickup attempt failed: address closed', 'Pickup Failure:Closed Business Hours'])(
  'leaves the parcel with its sender on %s, a collection that failed, not a delivery', (wording) => {
    expect(wordingStage(wording)).toBe('registered');
  },
);

it.each(['Failed Pickup at the Collection Point', 'Pickup failed: order cancelled'])('reads no failed collection from the sender in %s', (wording) => {
  expect(wordingStage(wording)).not.toBe('registered');
});

it.each([
  // DHL's and Hermes's own words in Germany for a parcel put off, misrouted or still to be loaded.
  'Die Sendung wurde leider fehlgeleitet. Gegebenenfalls verzögert sich dadurch die Zustellung.', 'Die Sendung wird für die Verladung ins Zustellfahrzeug vorbereitet.',
  'Die Sendung wurde zurückgestellt. Die Zustellung erfolgt vrs. am nächsten Werktag.', 'Einstellung in Packstation nicht möglich. Erneute Zustellung am nächsten Werktag.',
  'Die Zustellung Ihrer Sendung ist zum angekündigten Zustelltermin geplant.', 'Delay in delivery due to bad weather', 'Shipment not in delivery', 'Spedizione non in consegna',
  'Shipment Scheduled Out For Delivery', 'Arrived in delivery branch', 'Your package has been handed over to the courier supplier'])(
  'starts no delivery round on %s', (wording) => {
    expect(wordingStage(wording)).toBe('in_transit');
  },
);

it.each(['In delivery', 'Shipment in delivery', 'Spedizione in consegna', 'Out for delivery', 'Die Sendung befindet sich in der Zustellung', 'Your parcel has been handed over to the courier'])(
  'still reads %s as the round', (wording) => {
    expect(wordingStage(wording)).toBe('out_for_delivery');
  },
);

it.each([
  // A return delivered or on its way to the sender, and one that failed.
  ['RTO Delivered', 'returned'], ['Return delivered at the sender', 'returned'], ['In consegna al mittente', 'exception'],
  ['Parcel is being returned', 'exception'], ['Package has been confirmed to be returned', 'exception'], ['Die Sendung wird an den Absender zurückgesandt.', 'exception'], ['Item has been returned and is enroute to the sender', 'exception'],
  ['Failed to return to seller', 'exception'],
  // Part of a shipment delivered: the rest is on its way.
  ['Partially delivered', 'in_transit'], ['Partially Delivered - Final', 'delivered'],
  // Canada Post's last call at the post office, and an Italian pickup point.
  ['Final Notice; Item will be returned to sender if not collected within 10 days', 'ready_for_pickup'], ['Consegnata al PUDO', 'ready_for_pickup'],
  // A forwarder's hand-over to the carrier that delivers; USPS's own receipt of a sender's parcel stays accepted.
  ['Your shipment has been accepted by delivery carrier', 'in_transit'], ['Accepted at USPS Destination Sort Facility', 'in_transit'],
  ['Accepted at USPS Facility', 'accepted'],
  // USPS's delivery to a mail agent, not a hand-over to a forwarder's agent.
  ['Delivered to Agent, Left with Individual', 'delivered'], ['Delivered to agent', 'in_transit'],
  // The vehicle loaded for the round, or for it later.
  ['Loaded for delivery', 'out_for_delivery'], ['Loaded for delivery from Cape Town facility', 'out_for_delivery'],
  ['With courier for delivery', 'out_for_delivery'], ['Preloaded for delivery', undefined],
  ['Will be loaded into delivery vehicle', 'in_transit'], ['The shipment has been loaded onto the delivery vehicle', 'out_for_delivery'],
] as const)('reads %s as the carriers that word it so map it', (wording, stage) => {
  expect(trackingLanguageStage(wording)).toBe(stage);
});

it.each([
  // A return handed to a hub or a carrier is not back with its sender, nor is one that did not reach the return address.
  ['RTO delivered to hub', 'in_transit'], ['Return delivered to courier', 'in_transit'], ['Return delivered to post office', 'in_transit'],
  ['Return delivered to the original sender', 'returned'], ['RTO Delivered on 12 Dec', 'returned'],
  ['Not delivered to return address', 'exception'], ['Could not be delivered to the return address', 'exception'], ['Being delivered to return address', 'exception'],
  // A parcel handed to an Italian carrier is not with its recipient; one at that carrier's Fermopoint waits there.
  ['Delivered to BRT', 'in_transit'], ['Shipment delivered to SDA', 'in_transit'], ['Consegnata a BRT', 'in_transit'], ['Spedizione consegnata a Poste Italiane', 'in_transit'],
  ['Consegnata a BRT-Fermopoint', 'ready_for_pickup'], ['Spedizione consegnata a Example Rossi', 'delivered'], ['Shipment delivered to Example Brtek', 'delivered'],
  // A parcel the sender still has to hand over, or one to ask about if it does not come.
  ['The shipment has not been delivered to DHL yet', 'in_transit'], ['The parcel has not been delivered to the carrier by the sender', 'in_transit'],
  ['Out for delivery. If your parcel has not been delivered by 8pm, please contact us', 'out_for_delivery'],
  ["Delivered. If your parcel hasn't been delivered, contact us", 'delivered'], ['The parcel has not been delivered to the recipient', 'failed_attempt'],
  // Why a delivery has not come yet counts.
  ['The parcel has not yet been delivered because the recipient was not at home', 'failed_attempt'],
  ['The parcel has not yet been delivered, it is damaged', 'exception'], ['The parcel has not yet been delivered due to customs hold', 'customs'],
  // A collection the recipient missed, not the sender's.
  ['Pickup failed: customer did not collect', 'failed_attempt'], ['Failed collection from pickup point', 'failed_attempt'],
  ['Failed pickup at post office', 'failed_attempt'], ['Pickup failed - not collected from pickup point', 'exception'],
  ['Collection failed attempt: Collection not collected (Postponed - Sender Not Available)', 'registered'],
  // What became of the rest of a shipment delivered in part.
  ['Partially delivered, remaining pieces refused', 'exception'], ['Partially delivered. Remaining parcels returned to sender', 'returned'],
  ['Partially delivered. Remaining pieces delivered', 'delivered'], ['Partially delivered: 2 of 3 pieces', 'in_transit'],
  ['Partial Delivered', 'in_transit'], ['CONSEGNATA PARZIALMENTE', 'in_transit'], ['Teilweise zugestellt', 'in_transit'], ['Parcialmente entregue', 'in_transit'],
  // Words of carriers' own lists that speak of a delivery and are none.
  ['Prazo de retirada pelo destinatário encerrado', 'exception'], ['Detained shipments inbound after delivered failure', 'failed_attempt'],
  ['Zweite Benachrichtigung zugestellt', 'ready_for_pickup'], ['Retour - Sendung konnte nicht zugestellt werden', 'exception'],
  ['Canceled before Dispatched', 'exception'], ['Return received at handling facility', 'exception'],
  ['Item delivered to an outlet for pickup.', 'ready_for_pickup'], ['The item has been delivered to the Åland Islands terminal.', 'in_transit'],
  ['Delivered partially', 'in_transit'], ['Encomenda entregue nas instalações', 'in_transit'], ['Entregado al chofer', 'in_transit'],
  ['The parcel has been delivered to the GLS parcel station.', 'ready_for_pickup'], ['The parcel has been delivered to the parcel box.', 'ready_for_pickup'],
  ['The parcel has been delivered at a post office.', 'ready_for_pickup'], ['The shipment has been delivered from a parcel box.', 'delivered'],
  ['The parcel is stored in the final parcel center to be picked up by the consignee.', 'ready_for_pickup'],
  ['The notice of arrival was not delivered to the recipient because the recipient’s information is incomplete. The item can be picked up using the item ID or from a parcel locker using the locker code.', 'ready_for_pickup'],
  ['It was not possible to deliver the notice of arrival to the recipient. There was insufficient recipient data. The item can be picked up with the item ID.', 'ready_for_pickup'],
  ['The item could not be delivered to the recipient or returned to the sender.', 'exception'],
  ['The item has been damaged and cannot be delivered', 'exception'], ['Paquete declarado con anomalía (dañado, perdido, ausente, roto)', 'exception'],
  ['Inquiry complete - Consignment not delivered', 'exception'], ['Re-Delivered', 'delivered'],
  // Correios's inspections and refusals.
  ['A saída do objeto do Brasil não foi autorizada pelos órgãos fiscalizadores', 'exception'], ['Objeto encaminhado para apreensão', 'exception'],
  ['Objeto encaminhado para fiscalização - Anvisa', 'customs'], ['Objeto com declaração aduaneira ausente ou incorreta', 'exception'],
  // Collected from the point the scan names.
  ['Delivered to locker, collected', 'delivered'], ['Das Paket wurde im DHL Paketshop zugestellt und abgeholt', 'delivered'],
  ['Consegnata al locker e ritirata', 'delivered'], ['Entregado en PUDO y recogido por el cliente', 'delivered'],
  ['Delivered to locker, not yet collected', 'ready_for_pickup'], ['Delivered to pickup point, to be collected by 12 May', 'ready_for_pickup'],
  // A delivery that follows its forecast, and the round whatever else the scan says of it.
  ['Voraussichtliche Lieferung: 12.12.2026. Die Sendung wurde zugestellt.', 'delivered'], ['Voraussichtliche Ankunft 14:30. Paket zugestellt', 'delivered'],
  ['Voraussichtliche Lieferung am 12.12. Die Sendung wurde zugestellt.', 'delivered'], ['Die Sendung wird am 12.12. an den Absender zugestellt', 'returned'],
  ['Die Sendung befindet sich in der Zustellung. Voraussichtliche Zustellung geplant 14:00-16:00 Uhr', 'out_for_delivery'],
  ['Die Sendung ist in der Zustellung, es kommt zu Verzögerungen', 'out_for_delivery'],
  ['Die Sendung wurde für die Zustellung vorbereitet und befindet sich in der Zustellung', 'out_for_delivery'],
] as const)('reads %s by what it reports', (wording, stage) => {
  expect(classifyWording(wording).stage).toBe(stage);
});

it.each([
  // A delivery a point still has to confirm, an inquiry's outcome, what the recipient ordered, a service or a fee.
  'Declared delivered, to be confirmed', 'Entregado (sin firma), a confirmar', 'Declarado entregue pelo Ponto Pack, a ser confirmado',
  'Déclaré livré par le Point relais, à confirmer', 'Inquiry complete - Consignment delivered', 'Order triggered by recipient: Second attempted delivery',
  'Same day delivery is not possible for the indicated zip code.', 'The pre-payment fee is refunded because the item was not delivered',
  'The shipment does not require customs clearance',
  '(Estimate) Gate In to Outbound Terminal', '(Estimate) Vessel Arrival', '(Estimated) Delivered',
  // A second round still to come.
  'Your package will be redelivered', 'The package will be re-delivered on the next business day', 'The address will be corrected. The package will be corrected and re-delivered.',
])('reads nothing in %s', (wording) => {
  expect(classifyWording(wording).source).toBe('none');
});

it.each([
  // Freight steps that unrelated forwarders' maps agree on, whole or with English after them, in simplified or traditional characters.
  ['已下单', 'registered'], ['货物揽收成功', 'accepted'], ['开单入库', 'accepted'],
  ['航班起飞', 'in_transit'], ['航班已飞', 'in_transit'], ['干线航班起飞', 'in_transit'], ['航班落地', 'in_transit'], ['航班已抵達', 'in_transit'],
  ['已装柜 F223-Container loading', 'in_transit'], ['已裝櫃', 'in_transit'], ['已开船 Vessel Departured,OBD: 2026-02-28', 'in_transit'], ['已到港。', 'in_transit'],
  ['待提柜 Prepare to pick up container', 'in_transit'], ['已出仓 Out of the warehouse', 'in_transit'], ['已出库', 'in_transit'], ['转运中', 'in_transit'],
  ['已清关', 'in_transit'], ['出口放行 Customs release ETD:2026-02-17', 'in_transit'], ['报关已放行', 'in_transit'],
  ['清关延误', 'customs'], ['查验中', 'customs'], ['等待清关', 'customs'], ['派件', 'out_for_delivery'], ['派送完成', 'delivered'],
  ['派送异常', 'exception'], ['包裹丢失', 'exception'], ['已取消', 'exception'], ['国外退件', 'exception'], ['国内退件', 'exception'], ['退返客户', 'returned'],
  // DHL Express's partner, as a forwarder relays it.
  ['Forwarded to a third party agent[Sampletown-AU]', 'in_transit'],
] as const)('reads the freight scan %s', (wording, stage) => {
  expect(wordingStage(wording, 'pending')).toBe(stage);
});

it.each([
  // A forecast, a delay or a container rolled to a later vessel moves nothing, and lines read these differently.
  '预计明天开船', '推迟开船 ETD delay to 2026/02/19', '船司甩柜 Change of Vessel To SAMPLE', '待审核', '已预报', '已入仓', '已提货', '已取消预约', '已出库待取件',
])('leaves the freight wording %s unread', (wording) => {
  expect(classifyWording(wording, 'pending').source).toBe('none');
});

it.each([
  // JD's collection arranged, moved or put off, while the parcel is with its sender, then made; with JD's own names and phones.
  ['您的快件将由快递员示例上门取件，联系电话：10000000000或0100-0000000', 'registered'], ['您的生鲜快件将由快递员示例上门取件，联系电话：10000000000', 'registered'], ['您的快件已转由快递员示例上门取件或010-00000000', 'registered'],
  ['寄件人已修改寄件信息，预计取件时间是：2030-01-24 21:00:00 - 2030-01-24 23:00:00', 'registered'],
  ['正在为您寻找更合适的快递员，如有疑问请联系【示例集配站】，营业部电话：10000000000', 'registered'],
  ['寄件人正在准备货物，预计下次取件时间：2030-01-22 23:00-2030-01-23 00:00，快递员电话：10000000000', 'registered'],
  ['您的快件因【客户改约】操作再取，预计下次取件时间：2030-01-22 23:00', 'registered'],
  ['京东快递 已收取快件', 'accepted'], ['京东快递已取件，感谢您的信任', 'accepted'], ['叮咚！京东快递已取件，感谢您的信任', 'accepted'], ['您的快件已由揽收完成', 'accepted'], ['您的生鲜快件已揽收完成', 'accepted'],
  ['您的快件已由示例揽收完成。', 'accepted'], ['您的生鲜快件已由【示例服务站】揽收完成', 'accepted'],
  // The parcel left at a point for the carrier, not for a recipient.
  ['Pacco depositato al punto di ritiro Il pacco è stato consegnato al Locker o Punto di partenza e presto il nostro corriere verrà a ritirarlo.', 'accepted'],
  ['Our Celeritas PUDO informs your return order is ready to be picked up and sent to the return center.', 'accepted'],
  // The round.
  ['Entrega em curso', 'out_for_delivery'], ['Entrega en curso', 'out_for_delivery'], ['The parcel is now on its way to the delivery address.', 'out_for_delivery'],
  ['Parcel dispatched to be delivered', 'out_for_delivery'], ['The shipment has been loaded to the van', 'out_for_delivery'],
  ['The package was handed to Sample Courier.. It is currently on the way for delivery (If you have any problems, you can contact me first)', 'out_for_delivery'],
  // Customs releasing the parcel, and the clearance begun.
  ['Release by Customs', 'in_transit'], ['CLEARANCE AUTHORIZED BY CUSTOMS', 'in_transit'], ['Customs clearance to release', 'in_transit'],
  ['Customs is preparing to release', 'customs'], ['目的地清关开始', 'customs'], ['快件到达中国海关', 'customs'], ['清关开始', 'customs'],
  ['航班已到达，实际航班号XX000，实际起飞时间2030-03-05，实际到达时间2030-03-06', 'in_transit'], ['快件途径示例市', 'in_transit'],
  // A failure with a slash between its words, which is no delivery.
  ['Die Sendung kann nicht im Zielland / Zielgebiet zugestellt werden', 'exception'], ['Die Sendung konnte nicht im Zielland / Zielgebiet zugestellt werden', 'exception'], ['The shipment cannot be delivered in the destination country /region .Please find more information here', 'exception'],
] as const)('reads the relayed scan %s', (wording, stage) => {
  expect(classifyWording(wording).stage).toBe(stage);
});

it.each([
  // FedEx's messages and exception details, as Appendix Q of its Web Services developer guide lists them, relayed without a code.
  ['Returning package to shipper', 'exception'],
  ['Unable to deliver shipment – Returning package to shipper – Please contact shipper/merchant for details', 'exception'],
  ['Delivered to interline carrier', 'in_transit'], ['Delivered to local partner for final delivery', 'in_transit'], ['Delivered to broker', 'in_transit'],
  ['Hold at Location request accepted', 'in_transit'], ['Unable to hold at FedEx facility for recipient pickup', 'exception'],
  ['Held at local facility for recipient pickup', 'ready_for_pickup'], ['Shipment cancelled by sender', 'exception'],
  ['Package loaded into trailer by shipper, awaiting pickup', 'registered'],
] as const)("reads FedEx's scan %s", (wording, stage) => {
  expect(classifyWording(wording).stage).toBe(stage);
});

it('reads no delivery from one Amazon only presumes', () => {
  expect(classifyWording('Wahrscheinlich 14. November zugestellt', 'pending').stage).not.toBe('delivered');
});

it('reads a long line of opening hours at once', () => {
  const hours = `Voraussichtlich ab 12.12. abholbereit, ${'Mo 08.00-12.00, Di 08.00. '.repeat(40)}`;
  const start = performance.now();
  classifyWording(hours);
  expect(performance.now() - start).toBeLessThan(500);
});
