import { expect, it } from 'vitest';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { keepsStage, stageForText, statusMap } from './status.js';

it('keeps a negation across a German ordinal date', () => {
  expect(stageForText('Die Sendung wurde nicht am 4. November zugestellt.')).toBe('failed_attempt');
});

it('keeps a conditional return pending collection', () => {
  expect(stageForText('Wenn die Sendung nicht abgeholt wird, wird sie an den Absender zurückgesandt.')).toBe('ready_for_pickup');
});

it('reads a pickup forecast for the next business day as a forecast, and the outlet\'s own notice as ready for pickup', () => {
  expect(stageForText('Ready for pickup next business day', 'failed_attempt')).toBe('failed_attempt');
  expect(stageForText('Ready for pickup next business day', '')).toBe('');
  expect(stageForText('Vsl. am nächsten Werktag in Filiale abholbereit', 'failed_attempt')).toBe('failed_attempt');
  expect(stageForText('The shipment is available for pick-up from the retail outlet as of now.')).toBe('ready_for_pickup');
  expect(stageForText('Ready for pickup')).toBe('ready_for_pickup');
});

it('reads a parcel soon ready at the outlet as on its way there, not ready for pickup', () => {
  expect(stageForText('In Kürze in Filiale abholbereit')).toBe('in_transit');
  expect(stageForText('Available for pickup shortly')).toBe('in_transit');
  expect(stageForText('Sendung liegt in der Filiale zur Abholung bereit')).toBe('ready_for_pickup');
});

it("reads the recipient's redirect to a retail outlet as a wish and a forwarding to their latest address as on the way", () => {
  const redirect = 'The recipient has selected a retail outlet as the new delivery address.';
  expect(keepsStage(redirect)).toBe(true);
  expect(statusMap.stage(null, normalizeStatusWording(redirect))).toBeUndefined();
  expect(statusMap.gapNote?.(null, normalizeStatusWording(redirect))).toMatch(/a wish and not a movement/);
  expect(stageForText("The shipment is forwarded to the recipient's latest address.", '')).toBe('in_transit');
});
