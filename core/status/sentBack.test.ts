import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CARRIERS } from '../catalog/index.js';
import { returnTripOf } from '../catalog/statusMaps.js';
import { neverTellsArrival, sentBack, WITHOUT_ARRIVAL } from './sentBack.js';

const listed = [...WITHOUT_ARRIVAL];

/** What a carrier's status table calls `returned`: the codes without words are left out. */
function returnedWordings(carrier: string): string[] {
  const file = new URL(`../../carriers/${carrier}/statuses.json`, import.meta.url);
  if (!existsSync(file)) return [];
  const { entries } = JSON.parse(readFileSync(file, 'utf8')) as { entries: { wording?: string; stage?: string }[] };
  return entries.flatMap(({ wording, stage }) => stage === 'returned' && wording ? [wording] : []);
}

describe('a carrier that never says when the sender has the parcel', () => {
  it('is in the catalog, and none reads the start of a return as an exception that an arrival ends', () => {
    expect(listed.filter((id) => !Object.hasOwn(CARRIERS, id))).toEqual([]);
    expect(listed.filter((id) => returnTripOf(id)?.stage === 'exception')).toEqual([]);
  });

  it('sends the parcel back by every wording its own table calls returned', () => {
    const read = listed.flatMap((carrier) => returnedWordings(carrier).map((description) => ({ carrier, description })));
    expect(read.length).toBeGreaterThan(100);
    expect(read.filter(({ carrier, description }) => !sentBack(carrier, { stage: 'returned', description }))).toEqual([]);
    expect(sentBack('dpd-pl', { stage: 'returned' })).toBe(true);
  });

  it('sends it back from the scan that only its words call a return, and on the way', () => {
    expect(sentBack('dpd-pl', { stage: 'exception', description: 'Return to the sender' })).toBe(true);
    expect(sentBack('gofo-it', { stage: 'in_transit', description: 'Left the hub', return_state: 'under_way' })).toBe(true);
    expect(sentBack('dpd-pl', { stage: 'exception', description: 'Refused by the recipient' })).toBe(false);
    expect(sentBack('dpd-pl', { stage: 'exception', description: 'Return to sender cancelled' })).toBe(false);
    expect(sentBack('dpd-pl', { stage: 'in_transit', description: 'Left the hub' })).toBe(false);
  });

  it.each([
    'Delivered', 'Item delivered', 'Delivered to sender', 'Delivered, to original sender', 'DELIVERED RETURNED TO SENDER',
    'Package return, Received by shipper', 'Returned parcel has been received by shipper', 'The returned parcel has arrived back to the sender.',
    'The item was successfully returned to the sender.', 'Return delivered', 'Returned signed', 'Collected by the sender',
    'Votre colis est livré.', 'Colis remis à l\'expéditeur', 'Die Sendung wurde zugestellt.', 'Die Rücksendung wurde dem Absender Muster übergeben.',
    'Die Rücksendung der Lieferung ist abgeschlossen', 'Consegnato al mittente', 'Entregado al remitente', 'Devolução concluída',
    'Doręczona nadawcy', 'Вручено отправителю', '退件已签收', '寄件人已签收',
  ])('has it back with the sender by the words "%s"', (description) => {
    expect(sentBack('colis-prive', { stage: 'returned', description })).toBe(false);
  });

  it.each([
    'Returned to sender', 'Not delivered, returned to sender', 'Could not be delivered: returned to the sender', 'To be delivered to the sender',
    'Undelivered - return to shipper', 'Return received at the depot', 'Zwrot do nadawcy', 'Rücksendung an den Absender', '退回寄件人',
  ])('does not by the words "%s"', (description) => {
    expect(sentBack('colis-prive', { stage: 'returned', description })).toBe(true);
  });

  it('reads the delivery that ends a provider\'s copy of a return', () => {
    expect(sentBack('steadfast', { stage: 'returned', description: 'Returned to the sender', provider_leg: 'return' })).toBe(false);
  });

  it('is no carrier that tells both ends', () => {
    expect(neverTellsArrival('dhl')).toBe(false);
    expect(sentBack('dhl', { stage: 'exception', return_state: 'under_way' })).toBe(false);
    expect(sentBack('dhl', { stage: 'returned', description: 'Returned to sender' })).toBe(false);
    expect(sentBack('unknown', { stage: 'returned', description: 'Returned to sender' })).toBe(false);
  });
});
