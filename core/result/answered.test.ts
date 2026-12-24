import { describe, expect, it } from 'vitest';
import { finishAdapterAnswer } from '../adapter/run.js';

const at = (hour: number) => `2026-12-10T${String(hour).padStart(2, '0')}:00:00+01:00`;
const wrong = { time: at(12), description: 'Direccion incorrecta - faltan datos', stage: 'failed_attempt', stage_source: 'carrier_map' };
const round = { time: at(9), description: 'Tu envio esta en reparto', stage: 'out_for_delivery', stage_source: 'carrier_map' };
const said = (description: string, hour = 18, more = {}) => ({ time: at(hour), description, ...more });
const answer = (events: unknown[], more = {}) => finishAdapterAnswer('sending', { status: 'exception', current_stage: 'failed_attempt',
  last_status_text: wrong.description, events, ...more });
const stages = (events: unknown[], more = {}) => answer(events, more).events?.map(({ stage }) => stage);

describe('a missed delivery answered since', () => {
  it.each(['Direccion corregida por el destinatario', 'Dirección de destino actualizada', 'Delivery Address is corrected', 'Address Updated',
    'Your shipment address has been updated successfully , we wil arrange delivery according to new address', "Consignee's address updated by customer service",
    'Solucionada por usuario', 'Facilitada solución por el cliente -- deriva'])('%s: the parcel is on its way again', (description) => {
    expect(answer([said(description), wrong, round])).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: description,
      events: [{ stage: 'in_transit' }, { stage: 'failed_attempt' }, { stage: 'out_for_delivery' }] });
  });

  it('reads a notice that kept the stage of the miss, and those after the correction', () => {
    const kept = { stage: 'failed_attempt', stage_source: 'none' };
    expect(stages([said('Indicacion web - entrega en vecino', 19, kept), said('Direccion corregida por el destinatario', 18, kept), wrong]))
      .toEqual(['in_transit', 'in_transit', 'failed_attempt']);
    // One between the miss and the correction stays with the miss.
    expect(stages([said('Direccion corregida por el destinatario', 18, kept), said('Indicacion web - entrega en vecino', 13, kept), wrong]))
      .toEqual(['in_transit', 'failed_attempt', 'failed_attempt']);
  });

  it('keeps a later problem, and a later scan, as the headline', () => {
    const again = { ...wrong, time: at(20) };
    expect(answer([again, said('Delivery Address is corrected'), wrong])).toMatchObject({ current_stage: 'failed_attempt', last_status_text: wrong.description });
    expect(answer([{ ...round, time: at(20) }, said('Delivery Address is corrected'), wrong], { status: 'out_for_delivery', current_stage: 'out_for_delivery' }))
      .toMatchObject({ current_stage: 'out_for_delivery', events: [{}, { stage: 'in_transit' }, {}] });
  });

  it('leaves the other notices, a miss of the same instant, a move before it and a return under way', () => {
    expect(answer([said('Customer contacted'), wrong])).toMatchObject({ current_stage: 'failed_attempt' });
    expect(answer([said('The email address for this parcel was updated'), wrong])).toMatchObject({ current_stage: 'failed_attempt' });
    expect(answer([said('Delivery Address is corrected', 12), wrong])).toMatchObject({ current_stage: 'failed_attempt' });
    expect(stages([said('Delivery Address is corrected'), round], { status: 'out_for_delivery', current_stage: 'out_for_delivery' })).toEqual([undefined, 'out_for_delivery']);
    expect(answer([said('Address updated'), { ...wrong, description: 'Returning to sender', stage: 'exception' }], { current_stage: 'exception' }))
      .toMatchObject({ current_stage: 'exception' });
  });
});
