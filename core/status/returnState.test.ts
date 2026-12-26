import { describe, expect, it } from 'vitest';
import { normalizeCarrierResult, type CarrierEvent } from '../result/index.js';
import { finishAdapterAnswer } from '../adapter/run.js';
import { resolveResult } from '../result/resolve.js';
import { onReturnLeg, readAnnouncedReturn, readReturnLeg } from './returnLeg.js';
import { returnState, withReturnStates, wordedReturnState } from './returnState.js';

/** The states of scans given oldest first, as an answer tells them. */
const states = (...oldestFirst: CarrierEvent[]) =>
  withReturnStates({ status: 'exception', events: [...oldestFirst].reverse() }).events!.map((event) => event.return_state).reverse();

describe('a wording that says the parcel goes back', () => {
  it.each([
    'Your parcel is being returned to the sender.', 'RETURN TO SHIPPER', 'Returned to sender', 'Return process started', 'RTO Initiated',
    'The consignment was sent back - the consignment was not picked up by the addressee in the set pickup period.',
    'Votre colis est retourné à l\'expéditeur', 'Choix client : retour à l\'expéditeur', 'Die Sendung wird an den Absender zurückgesandt.',
    'Rücksendung eingeleitet', 'In restituzione al mittente', 'En proceso de devolución', 'Objeto devolvido ao remetente',
    'De zending gaat retour afzender', 'Zwrot do nadawcy', 'Vrácená (odepřeno přijetí)', 'Повертається відправнику', 'Връща се към подател',
    'Pošiljka vraćena pošiljaocu', 'Göndericiye iade', 'Đang chuyển hoàn', '退回寄件人', '返送中',
    // The same said in the way each language says it.
    'The shipment could not be delivered and is being returned to the sender', 'Returned to sender after 3 failed attempts',
    'Item has been returned and is enroute to the Sender', 'Unclaimed - sent back', 'Release to be returned',
    'The parcel is returned to the sender. If you have questions, contact us.',
    'Colis en retour vers son expéditeur', 'Rücksendung an den Absender', 'Die Sendung konnte nicht zugestellt werden und wird zurückgeschickt.',
    'In fase di restituzione al mittente', 'No ha sido posible la entrega: se devolverá al remitente', 'Objeto devolvido ao remetente após 3 tentativas',
    'Het pakket gaat terug naar de verzender', 'Przesyłka wraca do nadawcy', 'Zásilka se vrací odesílateli', 'Paketet skickas tillbaka till avsändaren',
    'Επιστροφή στον αποστολέα', 'Gönderi İade Sürecinde', '未能妥投，正在退回寄件人', '退回中', '派送失敗:由自提點退件', '国外退件', '国内退件', '差出人に返送',
    // Started, on its way or entered in a return flow, in the words of single carriers.
    'Package has entered the return flow', 'Shipment in return cycle', 'Returning order', 'In Route to Return', 'Return ready to collect', 'Domestic return',
    'Package has been confirmed to be returned', 'Retour en cours', 'IN RESTITUZIONE', 'Rientro al mittente', 'Devolução iniciada',
    'O pacote retornará para o remetente', 'Envío en despacho al remitente', 'Devolución en Bodega', 'Przesyłka jest zwracana do wysyłającego',
    'Retur către expeditor', 'Pošiljka se vraća pošiljaocu', 'A csomag vissza lett küldve a feladónak.', 'İade edilmek üzere yolda',
    'Đang trả hàng', 'Paket telah terdaftar untuk dikembalikan', '返回商戶', '発送元へ返送開始',
    'Objeto saiu para entrega ao remetente', 'Подготовлено для возврата', 'Отправлен на возврат', 'Очікує відправника',
    'Siunta neįteikta. Grąžinama siuntėjui', 'Inviata a Mittente',
    // La Poste's sentence with its apostrophes lost, as other carriers copy it.
    'Votre envoi na pas été retiré par son destinataire dans les délais impartis. Il va être retourné à lexpéditeur.',
    'Return received at the warehouse',
    // JD's and DHL's parcels that their senders call back.
    '应寄件人的要求，快件将退回', 'Es erfolgt eine Rücksendung auf Wunsch des Absenders.',
    // Mondial Relay's sentence with its apostrophe escaped.
    'Colis en cours de retour vers l\\\'expéditeur',
  ])('%s', (wording) => {
    expect(wordedReturnState(wording)).toBe('under_way');
    expect(returnState({ stage: 'exception', description: wording })).toBe('under_way');
  });

  it.each([
    // A refusal, a missed delivery, a hold, a return asked for or announced under a condition.
    'Refused by the recipient', 'Return requested by the sender', 'We\'ve received a request from the sender to return the package.',
    'If it is not collected, the parcel will be returned to the sender', 'Your parcel may be returned to the sender', 'Not yet returned to sender',
    'Won\'t be returned to sender', 'Return to sender failed', '3 days to collect before it is returned to the sender',
    'Collect it until 5 June, after which it is returned to the sender', 'You have 12 hours to collect it. Then it will be returned to the Sender.',
    'After 7 days it will be returned to the sender', 'Shipment unclaimed - to be returned to sender', 'Awaiting return to sender', 'No return to sender',
    'We\'ve been asked to return this parcel back to the sender.', 'S\'il n\'est pas retiré, le colis sera retourné à l\'expéditeur',
    'Wenn Sie die Sendung nicht abholen, wird sie an den Absender zurückgesandt.', 'Nach Ablauf der Lagerfrist erfolgt eine Rücksendung an den Absender.', 'Se non ritirato, sarà restituito al mittente',
    'Si no se recoge, será devuelto al remitente', 'Caso não seja retirado, será devolvido ao remetente', 'Indien niet afgehaald gaat het retour afzender',
    'Jeśli nie odbierzesz paczki, zostanie zwrócona do nadawcy', 'Pokud si zásilku nevyzvednete, bude vrácena', 'Om du inte hämtar den går den i retur till avsändaren',
    'Если не забрать, будет возвращено отправителю', '如未取件，将退回寄件人',
    // Papers, money or messages for the sender.
    'An e-mail has been sent to the sender', 'COD amount returned to sender', 'Eine Information geht an den Absender',
    // Back in the carrier's own hands.
    'Returned to depot', 'Parcel returned to the sorting facility', 'Colis retourné en agence', '退回仓库', 'In route to origin facility',
    'Return', 'DEVOLUÇÃO RECEBIDA NO CD', '退回，备注:安检退回',
    // China Post's centre or exchange office sending an item back before it is dispatched again.
    '【示例国际邮件互换局】退回', '【示例市处理中心】退回，备注:安检退回',
    // AliExpress's parcel back at the last mile's own site, for another round.
    'Returned due to reasons such as (misplaced to the wrong site, damaged, undeliverable, etc.)',
    // Said of a return that is over, or of the customer's.
    '発送元へ返送済み', 'Khách hàng trả',
  ])('not %s', (wording) => {
    expect(returnState({ stage: 'exception', description: wording })).toBeUndefined();
  });

  it('says a return is called off', () => {
    expect(returnState({ stage: 'in_transit', description: 'Shipment return has been cancelled' })).toBe('called_off');
    for (const description of ['撤销退件', 'Recall Return To Shipper', 'Return to sender aborted', 'Retour à l\'expéditeur annulé', 'Rücksendung storniert', 'Devolución cancelada']) {
      expect(returnState({ stage: 'exception', description }), description).toBe('called_off');
    }
  });
});

describe('returnState', () => {
  it('says nothing once the sender, or the recipient, has the parcel', () => {
    for (const stage of ['returned', 'delivered']) {
      expect(returnState({ stage, description: 'Returned to sender', return_state: 'under_way', provider_leg: 'return' })).toBeUndefined();
    }
  });

  it('asks a scan that is no problem yet for the sender by name', () => {
    expect(returnState({ stage: 'in_transit', description: 'On its way back to the sender' })).toBe('under_way');
    expect(returnState({ stage: 'in_transit', description: 'Return in transit' })).toBeUndefined();
    expect(returnState({ stage: 'registered', description: 'Return to sender' })).toBeUndefined();
  });

  it('takes the adapter\'s word, the leg it followed and 17TRACK\'s code', () => {
    expect(returnState({ stage: 'exception', description: 'Transported to the warehouse', return_state: 'under_way' })).toBe('under_way');
    expect(returnState({ stage: 'exception', description: 'Arrived at the hub', provider_leg: 'return' })).toBe('under_way');
    expect(returnState({ stage: 'in_transit', description: 'Arrived at the hub', provider_leg: 'return' })).toBeUndefined();
    expect(returnState({ stage: 'in_transit', description: 'Arrived at the hub', provider_code: 'Exception_Returning' })).toBe('under_way');
    // Waiting at a station for the sender, under the code of a return at its end.
    expect(returnState({ stage: 'exception', description: '您的快件已到达[示例驿站]，请您及时取件', provider_code: 'Exception_Returned' })).toBe('under_way');
    expect(returnState({ stage: 'returned', description: '已退回', provider_code: 'Exception_Returned' })).toBeUndefined();
  });
});

describe('withReturnStates', () => {
  it('marks the way back from its first scan and leaves the refusal before it alone', () => {
    expect(states(
      { description: 'Out for delivery', stage: 'out_for_delivery' },
      { description: 'Refused by the recipient', stage: 'exception' },
      { description: 'The parcel is being returned to the sender', stage: 'exception', provider_leg: 'return' },
      { description: 'Arrived at the hub', stage: 'exception', provider_leg: 'return' },
      { description: 'Nobody home', stage: 'failed_attempt', provider_leg: 'return' },
      { description: 'Handed over', stage: 'returned', provider_leg: 'return' },
    )).toEqual([undefined, undefined, 'under_way', 'under_way', 'under_way', undefined]);
  });

  it('leaves a customer\'s own return to a shop, whose leg moves like any trip, without a state', () => {
    expect(states(
      { description: 'Dropped off', stage: 'accepted', provider_leg: 'return' },
      { description: 'In transit', stage: 'in_transit', provider_leg: 'return' },
      { description: 'Address incomplete', stage: 'exception', provider_leg: 'return' },
    )).toEqual([undefined, undefined, undefined]);
  });

  it('goes on through the movements of the way back of a parcel first on its way to the recipient', () => {
    const out: CarrierEvent = { description: 'Out for delivery', stage: 'out_for_delivery' };
    const leg: CarrierEvent[] = [
      { description: 'Requested by the sender to return', stage: 'exception', provider_leg: 'return' },
      { description: 'Sorted', stage: 'in_transit', provider_leg: 'return' },
      { description: 'Ready to collect', stage: 'ready_for_pickup', provider_leg: 'return' },
      { description: 'Notice sent', stage: 'ready_for_pickup', stage_source: 'none' },
    ];
    expect(states(out, ...leg)).toEqual([undefined, undefined, 'under_way', 'under_way', 'under_way']);
    // The recipient had it, so this is their own return.
    expect(states(out, { description: 'Delivered', stage: 'delivered' }, ...leg)).toEqual(Array.from({ length: 6 }, () => undefined));
  });

  it('reads a round or a wait at a pickup point on the way back as an exception, and the parcel with it', () => {
    const out: CarrierEvent = { description: 'Ready to collect', stage: 'ready_for_pickup' };
    const start: CarrierEvent = { description: 'Return to sender', stage: 'exception', provider_leg: 'return' };
    for (const stage of ['ready_for_pickup', 'out_for_delivery'] as const) {
      const last: CarrierEvent = { description: 'With the driver or the shop', stage, provider_leg: 'return' };
      const read = withReturnStates({ status: 'out_for_delivery', current_stage: stage, events: [last, start, out] });
      expect(read).toMatchObject({ status: 'exception', current_stage: 'exception' });
      expect(read.events).toEqual([{ ...last, stage: 'exception', return_state: 'under_way' }, { ...start, return_state: 'under_way' }, out]);
    }
    expect(withReturnStates({ status: 'out_for_delivery', current_stage: 'out_for_delivery',
      events: [{ description: 'Out for delivery to the sender', stage: 'out_for_delivery' }] })).toMatchObject({ current_stage: 'exception', events: [{ stage: 'exception' }] });
    // The carrier's status alone says the return: the wait before it was the recipient's.
    expect(withReturnStates({ status: 'exception', current_stage: 'exception', last_status_text: 'Being returned to the sender', events: [out] }).events)
      .toEqual([{ ...out, return_state: 'under_way' }]);
  });

  it('ends a return whose parcel the carrier destroys', () => {
    expect(states(
      { description: 'Return to sender', stage: 'exception' },
      { description: 'Parcel destroyed', stage: 'exception' },
    )).toEqual(['under_way', 'called_off']);
    expect(states({ description: 'Parcel destroyed', stage: 'exception' })).toEqual([undefined]);
    // iMile's return centre giving the parcel up.
    expect(states(
      { description: '【Example Town】Order delivery failed, returning to sender.', stage: 'exception' },
      { description: '【Example RC】Return parcel already been abandoned .', stage: 'exception', provider_leg: 'return' },
    )).toEqual(['under_way', 'called_off']);
  });

  it('ends a return whose parcel is lost or searched for on the way, however often the carrier says so', () => {
    const back: CarrierEvent = { description: 'The receiver refused the delivery and it will be returned to the sender.', stage: 'exception' };
    for (const description of ['Parcel lost', 'Paquete perdido', 'Przesyłka została zagubiona', 'The shipment has been lost.', 'LOST IN TRANSIT',
      'The malfunction resulted in the Parcel lost of the order', "We've begun an investigation to locate the package.", 'A claim has been issued for your package.', '包裹丢失']) {
      const lost: CarrierEvent = { description, stage: 'exception', provider_leg: 'return' };
      expect(states(back, lost, lost), description).toEqual(['under_way', 'called_off', 'called_off']);
      expect(states({ ...lost, provider_leg: undefined }), description).toEqual([undefined]);
    }
    // Found, it goes on its way back.
    const found: CarrierEvent = { description: 'Arrived at the hub', stage: 'exception', provider_leg: 'return' };
    expect(states(back, { description: 'Parcel lost', stage: 'exception' }, found)).toEqual(['under_way', 'called_off', 'under_way']);
    expect(states(back, { ...found, description: 'Forwarded to lost and found' })).toEqual(['under_way', 'under_way']);
  });

  it("puts what the carrier's own status says of the return on the newest scan, or on an answer without scans", () => {
    const moved = { description: 'Arrived at the depot', stage: 'in_transit' as const };
    const sorted = { description: 'Sorted', stage: 'in_transit' as const };
    const back = { status: 'exception' as const, current_stage: 'exception', expected_delivery: '2026-03-05' };
    const coded = withReturnStates({ ...back, last_status_text: 'Order in progress', return_state: 'under_way', events: [moved, sorted] });
    expect(coded.events).toEqual([{ ...moved, return_state: 'under_way' }, sorted]);
    expect(coded).not.toHaveProperty('return_state');
    expect(coded.expected_delivery).toBeNull();
    expect(withReturnStates({ ...back, last_status_text: 'Being returned to the sender', events: [moved] }).events![0]!.return_state).toBe('under_way');
    expect(withReturnStates({ ...back, last_status_text: 'Being returned to the sender' })).toMatchObject({ return_state: 'under_way', expected_delivery: null });
    // Not on a scan that ends the return, nor while the parcel is not a problem.
    expect(withReturnStates({ ...back, return_state: 'under_way', events: [{ description: 'Back', stage: 'returned' }] }).events![0]).not.toHaveProperty('return_state');
    expect(withReturnStates({ ...back, current_stage: 'in_transit', return_state: 'under_way', events: [moved] }).events![0]).toEqual(moved);
    expect(withReturnStates({ ...back, last_status_text: 'Refused by the recipient' })).not.toHaveProperty('return_state');
  });

  it('ends the estimate made for the recipient, and keeps it while the parcel still goes to them', () => {
    const estimate = { status: 'exception' as const, expected_delivery: '2026-03-05', expected_delivery_from: '2026-03-04' };
    const refused = { description: 'Refused by the recipient', stage: 'exception' as const };
    const back = withReturnStates({ ...estimate, events: [{ description: 'Being returned to the sender', stage: 'exception' }, refused] });
    expect(back.expected_delivery).toBeNull();
    expect(back).not.toHaveProperty('expected_delivery_from');
    expect(withReturnStates({ ...estimate, events: [refused] })).toMatchObject(estimate);
  });

  it('is read into an adapter\'s answer, and a value it does not know is dropped', () => {
    const answer = { status: 'exception', events: [{ time: '2026-01-02T10:00:00Z', description: 'Return to sender', stage: 'exception' }] };
    expect(finishAdapterAnswer('ups', answer).events![0]!.return_state).toBe('under_way');
    expect(normalizeCarrierResult({ status: 'exception', events: [{ description: 'Held', stage: 'exception', return_state: 'soon' }] }).events![0]).not.toHaveProperty('return_state');
  });
});

describe('a scan the adapter leaves without a stage', () => {
  const resolved = (description: string, answer = {}) => resolveResult(resolveResult(finishAdapterAnswer('example',
    { status: 'unknown', expected_delivery: '2026-01-05', events: [{ time: '2026-01-02T10:00:00Z', description }], ...answer })));

  it.each(['Out for delivery to sender', 'RTO Out for Delivery', 'Objeto saiu para entrega ao remetente', 'Colis en cours de retour vers l\'expéditeur',
    'Return Out for Delivery', 'Your return shipment is out for delivery', 'Devolución disponible en punto de entrega', 'Return ready to collect',
  ])('%s: is staged by its words and read for the way back with them', (wording) => {
    expect(resolved(wording)).toMatchObject({ expected_delivery: null, events: [{ stage: 'exception', return_state: 'under_way', stage_inferred: true }] });
  });

  it('takes the answer\'s own round with it, and leaves the recipient\'s round and wait alone', () => {
    expect(resolved('Out for delivery to sender', { status: 'out_for_delivery', last_status_text: 'Out for delivery to sender' }))
      .toMatchObject({ status: 'exception', current_stage: 'exception' });
    for (const [wording, stage] of [['Out for delivery', 'out_for_delivery'], ['Ready for pickup', 'ready_for_pickup']] as const) {
      const answer = resolved(wording);
      expect(answer.events[0]).toMatchObject({ stage });
      expect(answer.events[0]).not.toHaveProperty('return_state');
      expect(answer.expected_delivery).toBe('2026-01-05');
    }
  });
});

describe('the scans of a return leg', () => {
  it('say a movement or a missed round on it is the return under way', () => {
    expect(onReturnLeg('in_transit')).toEqual({ stage: 'exception', return_state: 'under_way' });
    expect(onReturnLeg('failed_attempt')).toEqual({ stage: 'failed_attempt', return_state: 'under_way' });
    expect(onReturnLeg('exception')).toEqual({ stage: 'exception' });
    expect(onReturnLeg('delivered')).toEqual({ stage: 'returned' });
  });

  it('are marked by the shared readers', () => {
    const leg = (): Array<{ stage: string; description: string; location: string }> => [
      { stage: 'delivered', description: 'Delivered', location: 'C' }, { stage: 'in_transit', description: 'Sorted', location: 'B' },
      { stage: 'exception', description: 'Refused', location: 'A' },
    ];
    const read = leg();
    readReturnLeg(read, (scan) => scan.description === 'Refused');
    const announced = leg();
    readAnnouncedReturn(announced, { starts: (scan) => scan.description === 'Refused' });
    for (const scans of [read, announced]) {
      expect(scans).toMatchObject([{ stage: 'returned' }, { stage: 'exception', return_state: 'under_way' }, { stage: 'exception' }]);
    }
  });
});
